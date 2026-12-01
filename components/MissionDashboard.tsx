'use client';

/**
 * Interactive shell around one assessment run.
 *
 * Holds the single piece of client state in the application: which sector the
 * operator has selected. Everything else is derived, which keeps the component
 * cheap to re-render and leaves the assessment itself on the server.
 */

import { useCallback, useMemo, useState } from 'react';
import type { AssessmentResult, GeospatialContext } from '@/lib/types';
import { toBriefing, toCsv, toGeoJson } from '@/lib/export';
import { SectorMap } from './SectorMap';
import { PriorityQueue } from './PriorityQueue';
import { DetectionTable } from './DetectionTable';
import { indexDetectionsBySector } from '@/lib/agents/vision';

export interface MissionDashboardProps {
  result: AssessmentResult;
  context: GeospatialContext;
  capturedAt: string;
}

/** Trigger a browser download of a generated text artefact. */
function download(filename: string, contents: string, mimeType: string): void {
  const blob = new Blob([contents], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Release the object URL once the download has been handed to the browser.
  URL.revokeObjectURL(url);
}

export function MissionDashboard({ result, context, capturedAt }: MissionDashboardProps) {
  const [selectedSectorId, setSelectedSectorId] = useState<string | null>(null);
  const [status, setStatus] = useState('');

  const toggleSector = useCallback((sectorId: string) => {
    setSelectedSectorId((current) => (current === sectorId ? null : sectorId));
  }, []);

  const selectedSector = useMemo(
    () => context.sectors.find((sector) => sector.id === selectedSectorId) ?? null,
    [context.sectors, selectedSectorId],
  );

  // Built once per result, so changing the selection is a Map lookup rather
  // than a haversine per detection.
  const detectionsBySector = useMemo(
    () => indexDetectionsBySector(result.detections, context.sectors),
    [result.detections, context.sectors],
  );

  const visibleDetections = useMemo(
    () => (selectedSector ? detectionsBySector.get(selectedSector.id) ?? [] : result.detections),
    [detectionsBySector, result.detections, selectedSector],
  );

  const exportGeoJson = useCallback(() => {
    download(
      `${result.missionId}-detections.geojson`,
      JSON.stringify(toGeoJson(result, capturedAt), null, 2),
      'application/geo+json',
    );
    setStatus('GeoJSON detection records downloaded.');
  }, [result, capturedAt]);

  const exportCsv = useCallback(() => {
    download(`${result.missionId}-detections.csv`, toCsv(result, capturedAt), 'text/csv');
    setStatus('CSV detection records downloaded.');
  }, [result, capturedAt]);

  const exportBriefing = useCallback(() => {
    download(`${result.missionId}-briefing.txt`, toBriefing(result), 'text/plain');
    setStatus('Incident briefing downloaded.');
  }, [result]);

  return (
    <div className="layout">
      <div>
        <section className="panel" aria-labelledby="map-heading">
          <h2 id="map-heading">Mission area</h2>
          <p className="panel-hint">
            {selectedSector
              ? `Filtered to ${selectedSector.name}. Select it again to clear the filter.`
              : 'Select a sector on the map or in the priority queue to filter the detection records.'}
          </p>
          <SectorMap
            result={result}
            context={context}
            selectedSectorId={selectedSectorId}
            onSelectSector={toggleSector}
          />
        </section>

        <section className="panel" aria-labelledby="detections-heading">
          <h2 id="detections-heading">Georeferenced detection records</h2>
          <p className="panel-hint">
            Object class, bounding box, estimated position, position uncertainty and
            timestamp. Exported verbatim to GeoJSON and CSV.
          </p>
          <DetectionTable
            detections={visibleDetections}
            caption={
              selectedSector
                ? `Detections located within ${selectedSector.name}.`
                : 'All georeferenced detections for this mission.'
            }
          />
          <div className="button-row" style={{ marginTop: '1rem' }}>
            <button type="button" className="button button--primary" onClick={exportGeoJson}>
              Download GeoJSON
            </button>
            <button type="button" className="button" onClick={exportCsv}>
              Download CSV
            </button>
            <button type="button" className="button" onClick={exportBriefing}>
              Download incident briefing
            </button>
          </div>
          {/* Announced to screen readers without moving focus. */}
          <p className="status-line" role="status" aria-live="polite">
            {status}
          </p>
        </section>
      </div>

      <div>
        <section className="panel" aria-labelledby="priority-heading">
          <h2 id="priority-heading">Priority queue</h2>
          <p className="panel-hint">
            Sectors ranked by composite risk, with the weighted factors behind each
            score shown so the ranking can be challenged.
          </p>
          <PriorityQueue
            priorities={result.priorities}
            selectedSectorId={selectedSectorId}
            onSelectSector={toggleSector}
          />
        </section>

        <section className="panel" aria-labelledby="plan-heading">
          <h2 id="plan-heading">Recommended deployments</h2>
          <p className="panel-hint">{result.plan.summary}</p>
          {result.plan.assignments.length > 0 ? (
            <ul className="trace-findings" style={{ paddingLeft: '1.1rem' }}>
              {result.plan.assignments.map((assignment) => (
                <li key={assignment.resourceId}>{assignment.rationale}</li>
              ))}
            </ul>
          ) : (
            <p className="panel-hint">No deployments were generated for this run.</p>
          )}

          {result.plan.unmetNeeds.length > 0 ? (
            <>
              <h3 className="trace-title" style={{ marginTop: '1rem' }}>
                Uncovered sectors
              </h3>
              <ul className="trace-findings" style={{ paddingLeft: '1.1rem' }}>
                {result.plan.unmetNeeds.map((need) => (
                  <li key={need.sectorId}>
                    <strong>{need.sectorName}:</strong> {need.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      </div>
    </div>
  );
}
