#!/usr/bin/env python3
"""UAV video inference: detect objects frame by frame and emit AEGIS records.

This is the edge half of the system. It runs on the aircraft or on a ground
laptop next to it, writes an annotated video for the operator, and emits a
detection JSON file in exactly the shape that ``lib/schema.ts`` validates.
The web application never runs a model: it consumes this file. Splitting the
work that way keeps inference on hardware that has a GPU and keeps the
serverless deployment small and fast.

Two execution backends are supported:

* ``ultralytics`` - convenient, used while developing.
* ``onnxruntime`` - what an embedded target actually runs. Exporting the model
  to ONNX lets the same weights run under TensorRT or the ONNX Runtime
  execution providers on a Jetson-class board without the PyTorch stack.

Usage
-----
    python scripts/detect.py --video mission.mp4 --telemetry telemetry.json \
        --out data/detections.json --annotated public/mission/annotated.mp4

    # Export the model for an embedded GPU target:
    python scripts/detect.py --export-onnx weights/yolov8n.onnx

Install
-------
    pip install -r scripts/requirements.txt
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterator, Sequence

LOGGER = logging.getLogger("aegis.detect")

# COCO class names produced by the stock YOLOv8 weights, mapped onto the object
# classes this system reasons about. Anything not listed is discarded: a
# detector hallucinating "potted plant" must not reach the response plan.
COCO_TO_AEGIS: dict[str, str] = {
    "person": "person",
    "car": "vehicle",
    "truck": "vehicle",
    "bus": "vehicle",
    "motorcycle": "vehicle",
    "boat": "boat",
}

#: Detections below this score are dropped before any downstream reasoning.
DEFAULT_CONFIDENCE_THRESHOLD = 0.35

#: Process one frame in N. UAV video is highly redundant at 30 fps, and the
#: georeferencing is per-frame, so sampling cuts compute roughly linearly with
#: almost no loss of coverage.
DEFAULT_FRAME_STRIDE = 10


@dataclass(frozen=True)
class BoundingBox:
    """Pixel bounding box, origin at the top-left of the frame."""

    x: float
    y: float
    width: float
    height: float


@dataclass(frozen=True)
class Detection:
    """One detection record, matching the ``RawDetection`` TypeScript type."""

    id: str
    frameIndex: int
    timestampSec: float
    objectClass: str
    confidence: float
    bbox: BoundingBox

    def to_json(self) -> dict:
        payload = asdict(self)
        payload["bbox"] = asdict(self.bbox)
        return payload


def iter_frames(video_path: Path, stride: int) -> Iterator[tuple[int, float, "object"]]:
    """Yield ``(frame_index, timestamp_seconds, frame)`` every ``stride`` frames.

    Frames are streamed rather than loaded as a list: a few minutes of 4K UAV
    video will not fit in the memory of an embedded board.
    """
    import cv2  # Imported lazily so --export-onnx works without OpenCV.

    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise SystemExit(f"Could not open video: {video_path}")

    fps = capture.get(cv2.CAP_PROP_FPS) or 30.0
    index = 0
    try:
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            if index % stride == 0:
                yield index, index / fps, frame
            index += 1
    finally:
        capture.release()


def load_model(weights: str):
    """Load the detector, preferring the ultralytics runtime when available."""
    try:
        from ultralytics import YOLO
    except ImportError as error:  # pragma: no cover - environment dependent
        raise SystemExit(
            "ultralytics is not installed. Run: pip install -r scripts/requirements.txt"
        ) from error
    LOGGER.info("Loading detector weights: %s", weights)
    return YOLO(weights)


def export_onnx(weights: str, destination: Path) -> None:
    """Export the detector to ONNX for an embedded GPU target.

    ONNX is the portable form: on a Jetson it is consumed by TensorRT, and on a
    CPU-only ground station by ONNX Runtime, without shipping PyTorch to either.
    """
    model = load_model(weights)
    destination.parent.mkdir(parents=True, exist_ok=True)
    exported = model.export(format="onnx", imgsz=640, simplify=True, opset=12)
    Path(exported).replace(destination)
    LOGGER.info("Exported ONNX model to %s", destination)


def annotate(frame, detections: Sequence[Detection]):
    """Draw boxes and labels onto a frame for the operator-facing video."""
    import cv2

    palette = {
        "person": (114, 123, 255),
        "vehicle": (255, 192, 121),
        "building": (255, 168, 210),
        "boat": (221, 212, 86),
        "road_blockage": (87, 166, 255),
    }
    for detection in detections:
        colour = palette.get(detection.objectClass, (255, 255, 255))
        x1, y1 = int(detection.bbox.x), int(detection.bbox.y)
        x2 = int(detection.bbox.x + detection.bbox.width)
        y2 = int(detection.bbox.y + detection.bbox.height)
        cv2.rectangle(frame, (x1, y1), (x2, y2), colour, 2)
        label = f"{detection.objectClass} {detection.confidence:.2f}"
        cv2.putText(
            frame, label, (x1, max(14, y1 - 6)),
            cv2.FONT_HERSHEY_SIMPLEX, 0.5, colour, 1, cv2.LINE_AA,
        )
    return frame


def run(args: argparse.Namespace) -> int:
    import cv2

    model = load_model(args.weights)
    detections: list[Detection] = []
    writer = None
    frames_processed = 0

    for frame_index, timestamp, frame in iter_frames(args.video, args.stride):
        results = model.predict(frame, conf=args.confidence, verbose=False)
        frame_detections: list[Detection] = []

        for result in results:
            names = result.names
            for box_index, box in enumerate(result.boxes):
                coco_name = names[int(box.cls[0])]
                aegis_class = COCO_TO_AEGIS.get(coco_name)
                if aegis_class is None:
                    continue  # Class is not meaningful for disaster response.

                x1, y1, x2, y2 = (float(v) for v in box.xyxy[0])
                frame_detections.append(
                    Detection(
                        id=f"D{frame_index:06d}-{box_index:03d}",
                        frameIndex=frame_index,
                        timestampSec=round(timestamp, 3),
                        objectClass=aegis_class,
                        confidence=round(float(box.conf[0]), 3),
                        bbox=BoundingBox(
                            x=round(x1, 1),
                            y=round(y1, 1),
                            width=round(x2 - x1, 1),
                            height=round(y2 - y1, 1),
                        ),
                    )
                )

        detections.extend(frame_detections)
        frames_processed += 1

        if args.annotated:
            annotated_frame = annotate(frame, frame_detections)
            if writer is None:
                height, width = annotated_frame.shape[:2]
                args.annotated.parent.mkdir(parents=True, exist_ok=True)
                writer = cv2.VideoWriter(
                    str(args.annotated),
                    cv2.VideoWriter_fourcc(*"mp4v"),
                    max(1, 30 // args.stride),
                    (width, height),
                )
            writer.write(annotated_frame)

    if writer is not None:
        writer.release()
        LOGGER.info("Wrote annotated video to %s", args.annotated)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps([detection.to_json() for detection in detections], indent=2) + "\n",
        encoding="utf-8",
    )
    LOGGER.info(
        "Processed %d frames, wrote %d detections to %s",
        frames_processed, len(detections), args.out,
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--video", type=Path, help="UAV video to process.")
    parser.add_argument(
        "--out", type=Path, default=Path("data/detections.json"),
        help="Where to write the detection records.",
    )
    parser.add_argument("--annotated", type=Path, help="Optional annotated video output path.")
    parser.add_argument("--weights", default="yolov8n.pt", help="Detector weights.")
    parser.add_argument(
        "--confidence", type=float, default=DEFAULT_CONFIDENCE_THRESHOLD,
        help="Minimum detection confidence.",
    )
    parser.add_argument(
        "--stride", type=int, default=DEFAULT_FRAME_STRIDE,
        help="Process one frame in N.",
    )
    parser.add_argument(
        "--export-onnx", type=Path, dest="export_onnx",
        help="Export the detector to ONNX for an embedded GPU target and exit.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = build_parser().parse_args(argv)

    if args.export_onnx:
        export_onnx(args.weights, args.export_onnx)
        return 0

    if not args.video:
        LOGGER.error("--video is required unless --export-onnx is given.")
        return 2
    if not args.video.exists():
        LOGGER.error("Video not found: %s", args.video)
        return 2
    if args.stride < 1:
        LOGGER.error("--stride must be at least 1.")
        return 2

    return run(args)


if __name__ == "__main__":
    sys.exit(main())
