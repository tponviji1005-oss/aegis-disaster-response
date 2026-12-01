'use client';

/**
 * Map view of the mission area, drawn as inline SVG.
 *
 * Inline SVG is used rather than a tiled map library for three reasons: it adds
 * no runtime dependency and no network request, it renders identically offline
 * in a field deployment, and every marker can be a real focusable element with
 * its own accessible name. A canvas-based map would be invisible to assistive
 * technology without a parallel description.
 *
 * The data table beneath the figure is the textual equivalent of the map, so
 * nothing here is conveyed by position or colour alone.
 */

import { useMemo } from 'react';
import type {
  AssessmentResult,
  GeospatialContext,
  ObjectClass,
  PriorityItem,
} from '@/lib/types';

const VIEW_WIDTH = 760;
const VIEW_HEIGHT = 520;
const PADDING = 46;

const URGENCY_COLOUR: Record<PriorityItem['urgency'], string> = {
  critical: 'var(--critical)',
  high: 'var(--high)',
  moderate: 'var(--moderate)',
  low: 'var(--low)',
};

const CLASS_COLOUR: Record<ObjectClass, string> = {
  person: '#ff7b72',
  vehicle: '#79c0ff',
  building: '#d2a8ff',
  boat: '#56d4dd',
  road_blockage: '#ffa657',
};

const ROAD_COLOUR = {
  open: '#3fb950',
  partially_flooded: '#d29922',
  impassable: '#f85149',
} as const;

interface Bounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** Fit all mission geometry into the viewport with a margin. */
function computeBounds(context: GeospatialContext): Bounds {
  // Track extrema in one pass rather than using Math.min/max(...coords),
  // because the spread form hits the JS engine argument-count limit on large inputs.
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;

  const include = (lat: number, lon: number): void => {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  };

  for (const sector of context.sectors) {
    include(sector.latitude, sector.longitude);
  }
  for (const facility of context.facilities) {
    include(facility.latitude, facility.longitude);
  }
  for (const road of context.roads) {
    for (const [lon, lat] of road.path) {
      include(lat, lon);
    }
  }

  if (minLat === Number.POSITIVE_INFINITY) {
    return { minLat: -0.002, maxLat: 0.002, minLon: -0.002, maxLon: 0.002 };
  }

  // A single-point mission would give a zero-width range; pad it.
  const latPad = Math.max((maxLat - minLat) * 0.12, 0.002);
  const lonPad = Math.max((maxLon - minLon) * 0.12, 0.002);

  return {
    minLat: minLat - latPad,
    maxLat: maxLat + latPad,
    minLon: minLon - lonPad,
    maxLon: maxLon + lonPad,
  };
}

function makeProjection(bounds: Bounds) {
  const lonRange = bounds.maxLon - bounds.minLon || 1e-6;
  const latRange = bounds.maxLat - bounds.minLat || 1e-6;
  return (latitude: number, longitude: number): { x: number; y: number } => ({
    x: PADDING + ((longitude - bounds.minLon) / lonRange) * (VIEW_WIDTH - 2 * PADDING),
    // Screen y grows downwards, latitude grows upwards.
    y: PADDING + ((bounds.maxLat - latitude) / latRange) * (VIEW_HEIGHT - 2 * PADDING),
  });
}

export interface SectorMapProps {
  result: AssessmentResult;
  context: GeospatialContext;
  selectedSectorId: string | null;
  onSelectSector: (sectorId: string) => void;
}

export function SectorMap({
  result,
  context,
  selectedSectorId,
  onSelectSector,
}: SectorMapProps) {
  const bounds = useMemo(() => computeBounds(context), [context]);
  const project = useMemo(() => makeProjection(bounds), [bounds]);

  const urgencyBySector = useMemo(
    () => new Map(result.priorities.map((item) => [item.sectorId, item])),
    [result.priorities],
  );

  return (
    <figure className="map-figure">
      <svg
        className="map-svg"
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        role="group"
        aria-labelledby="map-title map-desc"
      >
        <title id="map-title">Mission area map</title>
        <desc id="map-desc">
          {`Sectors, road status, critical facilities and ${result.detections.length} georeferenced detections across the mission area. The same information is listed in the detection table below.`}
        </desc>

        {/* Roads, drawn first so markers sit above them. */}
        <g aria-hidden="true">
          {context.roads.map((road) => {
            const points = road.path
              .map(([lon, lat]) => {
                const { x, y } = project(lat, lon);
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(' ');
            return (
              <polyline
                key={road.id}
                points={points}
                fill="none"
                stroke={ROAD_COLOUR[road.status]}
                strokeWidth={road.status === 'impassable' ? 3 : 2.5}
                strokeDasharray={road.status === 'open' ? undefined : '7 5'}
                strokeLinecap="round"
              />
            );
          })}
        </g>

        {/* Detections. Decorative in the map: the table carries the detail. */}
        <g aria-hidden="true">
          {result.detections.map((detection) => {
            const { x, y } = project(detection.ground.latitude, detection.ground.longitude);
            return (
              <circle
                key={detection.id}
                cx={x}
                cy={y}
                r={2.8}
                fill={CLASS_COLOUR[detection.objectClass]}
                fillOpacity={0.9}
              />
            );
          })}
        </g>

        {/* Critical facilities. */}
        <g aria-hidden="true">
          {context.facilities.map((facility) => {
            const { x, y } = project(facility.latitude, facility.longitude);
            return (
              <rect
                key={facility.id}
                x={x - 4}
                y={y - 4}
                width={8}
                height={8}
                fill="#e9eef5"
                stroke="#0a0f16"
                strokeWidth={1}
              />
            );
          })}
        </g>

        {/* Sectors: the interactive layer. */}
        {context.sectors.map((sector) => {
          const { x, y } = project(sector.latitude, sector.longitude);
          const item = urgencyBySector.get(sector.id);
          const colour = item ? URGENCY_COLOUR[item.urgency] : 'var(--text-muted)';
          const selected = selectedSectorId === sector.id;

          return (
            <g
              key={sector.id}
              className="map-sector"
              data-selected={selected}
              tabIndex={0}
              role="button"
              aria-pressed={selected}
              aria-label={
                item
                  ? `${sector.name}. Priority rank ${item.rank}, ${item.urgency}, risk score ${item.riskScore} out of 100.`
                  : `${sector.name}. Not ranked.`
              }
              onClick={() => onSelectSector(sector.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelectSector(sector.id);
                }
              }}
              style={{ cursor: 'pointer' }}
            >
              <circle
                className="map-sector-ring"
                cx={x}
                cy={y}
                r={26}
                fill={colour}
                fillOpacity={selected ? 0.3 : 0.16}
                stroke={colour}
                strokeWidth={2}
              />
              {/* Rank number doubles as a non-colour cue for urgency order. */}
              <text
                x={x}
                y={y + 4}
                textAnchor="middle"
                fontSize={13}
                fontWeight={700}
                fill="#e9eef5"
              >
                {item ? item.rank : '-'}
              </text>
              <text
                x={x}
                y={y + 42}
                textAnchor="middle"
                fontSize={11}
                fill="#a9b6c6"
              >
                {sector.name}
              </text>
            </g>
          );
        })}
      </svg>

      <figcaption>
        <ul className="map-legend">
          <li>
            <span className="legend-swatch" style={{ background: 'var(--critical)' }} />
            Critical
          </li>
          <li>
            <span className="legend-swatch" style={{ background: 'var(--high)' }} />
            High
          </li>
          <li>
            <span className="legend-swatch" style={{ background: 'var(--moderate)' }} />
            Moderate
          </li>
          <li>
            <span className="legend-swatch" style={{ background: 'var(--low)' }} />
            Low
          </li>
          <li>
            <span className="legend-swatch" style={{ background: ROAD_COLOUR.open }} />
            Road open
          </li>
          <li>
            <span className="legend-swatch" style={{ background: ROAD_COLOUR.partially_flooded }} />
            Road degraded
          </li>
          <li>
            <span className="legend-swatch" style={{ background: ROAD_COLOUR.impassable }} />
            Road impassable
          </li>
          <li>
            <span className="legend-swatch" style={{ background: '#e9eef5' }} />
            Critical facility
          </li>
        </ul>
        <p className="panel-hint" style={{ marginTop: '0.6rem' }}>
          Numbers inside each sector are its priority rank, so the ordering does not
          depend on colour alone. Select a sector to filter the detection table.
        </p>
      </figcaption>
    </figure>
  );
}
