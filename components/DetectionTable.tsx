'use client';

/**
 * Tabular view of the georeferenced detection records.
 *
 * This is the accessible equivalent of the map, and it is also the exact record
 * set written to the GeoJSON and CSV exports, so what an operator reads on
 * screen is what their GIS will receive.
 */

import type { GeoreferencedDetection } from '@/lib/types';

const CLASS_LABELS: Record<GeoreferencedDetection['objectClass'], string> = {
  person: 'Person',
  vehicle: 'Vehicle',
  building: 'Building',
  boat: 'Boat',
  road_blockage: 'Road blockage',
};

export interface DetectionTableProps {
  detections: GeoreferencedDetection[];
  /** Caption describing the current filter, read by assistive technology. */
  caption: string;
  /** Rows rendered before the table is truncated. */
  limit?: number;
}

export function DetectionTable({ detections, caption, limit = 60 }: DetectionTableProps) {
  const visible = detections.slice(0, limit);

  if (detections.length === 0) {
    return <p className="panel-hint">No detections match the current selection.</p>;
  }

  return (
    <div className="table-scroll">
      <table className="data-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">ID</th>
            <th scope="col">Class</th>
            <th scope="col">Damage</th>
            <th scope="col" className="numeric">
              Confidence
            </th>
            <th scope="col" className="numeric">
              Latitude
            </th>
            <th scope="col" className="numeric">
              Longitude
            </th>
            <th scope="col" className="numeric">
              <abbr title="One-sigma horizontal position uncertainty">±&nbsp;m</abbr>
            </th>
            <th scope="col" className="numeric">
              t&nbsp;(s)
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.map((detection) => (
            <tr key={detection.id}>
              <th scope="row">{detection.id}</th>
              <td>{CLASS_LABELS[detection.objectClass]}</td>
              <td>{detection.damageGrade ?? '—'}</td>
              <td className="numeric">{detection.confidence.toFixed(2)}</td>
              <td className="numeric">{detection.ground.latitude.toFixed(6)}</td>
              <td className="numeric">{detection.ground.longitude.toFixed(6)}</td>
              <td className="numeric">{detection.ground.uncertaintyM.toFixed(1)}</td>
              <td className="numeric">{detection.timestampSec}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {detections.length > visible.length ? (
        <p className="panel-hint">
          Showing {visible.length} of {detections.length} records. Export the full set
          as GeoJSON or CSV for the complete list.
        </p>
      ) : null}
    </div>
  );
}
