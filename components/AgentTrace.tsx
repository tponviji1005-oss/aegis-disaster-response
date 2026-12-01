/**
 * The agent reasoning trace.
 *
 * Rendered as an ordered list of stages so that the sequence is conveyed
 * structurally and not only visually. This is a server component: the trace
 * never changes after a run, so there is nothing to hydrate on the client.
 */

import type { AgentTraceEntry } from '@/lib/types';

const AGENT_LABELS: Record<AgentTraceEntry['agent'], string> = {
  vision: 'Vision agent',
  spatial: 'Spatial agent',
  priority: 'Priority agent',
  planner: 'Planner agent',
};

export function AgentTrace({ trace }: { trace: AgentTraceEntry[] }) {
  const totalMs = trace.reduce((sum, entry) => sum + entry.durationMs, 0);

  return (
    <>
      <p className="panel-hint">
        Each stage is a pure function of the stage before it, so a run can be replayed
        and audited. Total pipeline time {totalMs.toFixed(1)} ms.
      </p>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {trace.map((entry, index) => (
          <li className="trace-stage" key={`${entry.agent}-${index}`}>
            <div className="trace-head">
              <div>
                <span className="trace-agent">{AGENT_LABELS[entry.agent]}</span>
                <h3 className="trace-title">
                  {index + 1}. {entry.title}
                </h3>
              </div>
              <span className="trace-duration">{entry.durationMs.toFixed(2)} ms</span>
            </div>
            <ul className="trace-findings">
              {entry.findings.map((finding, findingIndex) => (
                <li key={findingIndex}>{finding}</li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </>
  );
}
