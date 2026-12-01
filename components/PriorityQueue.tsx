'use client';

/**
 * The ranked sector queue.
 *
 * Each entry shows the composite score together with the four factor
 * contributions that produced it. Showing the breakdown is the point: an
 * incident commander has to be able to disagree with the ranking on informed
 * grounds, which they cannot do if the score arrives as a bare number.
 */

import type { PriorityItem } from '@/lib/types';
import { RISK_WEIGHTS } from '@/lib/agents/priority';

const URGENCY_COLOUR: Record<PriorityItem['urgency'], string> = {
  critical: 'var(--critical)',
  high: 'var(--high)',
  moderate: 'var(--moderate)',
  low: 'var(--low)',
};

const FACTOR_LABELS: Record<keyof PriorityItem['factors'], string> = {
  lifeExposure: 'Life exposure',
  structuralDamage: 'Damage',
  accessDifficulty: 'Access',
  populationDensity: 'Population',
};

export interface PriorityQueueProps {
  priorities: PriorityItem[];
  selectedSectorId: string | null;
  onSelectSector: (sectorId: string) => void;
}

export function PriorityQueue({
  priorities,
  selectedSectorId,
  onSelectSector,
}: PriorityQueueProps) {
  return (
    <ol className="priority-list">
      {priorities.map((item) => {
        const selected = selectedSectorId === item.sectorId;
        return (
          <li key={item.sectorId}>
            <button
              type="button"
              className="priority-button"
              style={{ borderLeftColor: URGENCY_COLOUR[item.urgency] }}
              aria-pressed={selected}
              onClick={() => onSelectSector(item.sectorId)}
            >
              <span className="priority-head">
                <span className="priority-name">
                  <span
                    className="badge"
                    style={{ color: URGENCY_COLOUR[item.urgency] }}
                  >
                    {item.urgency}
                  </span>
                  {item.rank}. {item.sectorName}
                </span>
                <span className="priority-score">
                  <span className="visually-hidden">Risk score </span>
                  {item.riskScore}/100
                </span>
              </span>

              <p className="priority-rationale">{item.rationale}</p>

              <span className="factor-bars">
                {(Object.keys(FACTOR_LABELS) as Array<keyof PriorityItem['factors']>).map(
                  (key) => {
                    const value = item.factors[key];
                    const percent = Math.round(value * 100);
                    return (
                      <span className="factor-row" key={key}>
                        <span>{FACTOR_LABELS[key]}</span>
                        <span
                          className="factor-track"
                          role="meter"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={percent}
                          aria-label={`${FACTOR_LABELS[key]} contribution, weighted ${Math.round(
                            RISK_WEIGHTS[key] * 100,
                          )} percent of the score`}
                        >
                          <span
                            className="factor-fill"
                            style={{ width: `${percent}%` }}
                          />
                        </span>
                        <span aria-hidden="true">{percent}%</span>
                      </span>
                    );
                  },
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
