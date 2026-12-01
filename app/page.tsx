/**
 * Mission overview page.
 *
 * The assessment runs on the server at request time and only its result is sent
 * to the browser: the pipeline, the fixture and the agent logic never ship to
 * the client. That keeps the payload small and means the same code path serves
 * the UI and the public API.
 */

import { runAssessment } from '@/lib/agents/orchestrator';
import { loadSampleMission } from '@/lib/fixtures';
import { MissionDashboard } from '@/components/MissionDashboard';
import { AgentTrace } from '@/components/AgentTrace';

export default function MissionPage() {
  const input = loadSampleMission();
  const result = runAssessment(input);

  const peopleDetected = result.observations.reduce(
    (total, observation) => total + observation.peopleDetected,
    0,
  );
  const criticalSectors = result.priorities.filter(
    (item) => item.urgency === 'critical' || item.urgency === 'high',
  ).length;

  return (
    <div className="page">
      <header className="masthead">
        <p className="trace-agent">AEGIS · Agentic disaster assessment</p>
        <h1>
          {input.mission.area} — mission {result.missionId}
        </h1>
        <p>
          Multi-source UAV imagery and geospatial data processed by four cooperating
          agents: image interpretation, spatial reasoning, prioritisation and response
          planning. Every recommendation below carries the reasoning that produced it.
        </p>
      </header>

      <main id="main">
        <h2 className="visually-hidden">Mission summary</h2>
        <dl className="stat-row">
          <div className="stat">
            <dt>Detections georeferenced</dt>
            <dd>
              {result.detections.length}
              <span className="stat-note">across {result.observations.length} sectors</span>
            </dd>
          </div>
          <div className="stat">
            <dt>People detected</dt>
            <dd>
              {peopleDetected}
              <span className="stat-note">visible in the imagery</span>
            </dd>
          </div>
          <div className="stat">
            <dt>Sectors needing urgent action</dt>
            <dd>
              {criticalSectors}
              <span className="stat-note">rated critical or high</span>
            </dd>
          </div>
          <div className="stat">
            <dt>Mean positional error</dt>
            <dd>
              {result.accuracy ? `${result.accuracy.meanPositionalErrorM} m` : 'n/a'}
              <span className="stat-note">
                {result.accuracy
                  ? `${result.accuracy.samples} control points · target ${result.accuracy.targetMeanErrorM} m ${
                      result.accuracy.meetsTargetMeanError ? 'met' : 'not met'
                    }`
                  : 'no survey control available'}
              </span>
            </dd>
          </div>
        </dl>

        <MissionDashboard
          result={result}
          context={input.context}
          capturedAt={input.mission.capturedAt}
        />

        <section className="panel" aria-labelledby="trace-heading">
          <h2 id="trace-heading">Agent reasoning trace</h2>
          <AgentTrace trace={result.trace} />
        </section>
      </main>

      <footer className="footer">
        <p>
          Running on a bundled sample mission over {input.mission.area}, captured{' '}
          {input.mission.capturedAt}. Detections come from the UAV inference pipeline in{' '}
          <code>scripts/detect.py</code>; positions are computed by the georeferencing
          model in <code>lib/georef.ts</code> and scored against surveyed control points.
        </p>
      </footer>
    </div>
  );
}
