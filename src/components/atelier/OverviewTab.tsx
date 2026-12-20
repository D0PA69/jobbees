import { Download, Printer } from 'lucide-react';
import { useJobbees } from '../../context/JobbeesContext';
import { ApplicationStage, AtelierTab } from '../../types/jobbees';

const STAGES_ORDER: ApplicationStage[] = [
  'Saved',
  'Preparing',
  'Delegated',
  'Applied',
  'Assessment',
  'Interview',
  'Offer',
];

export function OverviewTab({ onNavigateTab }: { onNavigateTab: (tab: AtelierTab) => void }) {
  const {
    profile,
    jobs,
    consultations,
    reminders,
    markReminderDone,
    exportAccountJson,
  } = useJobbees();

  if (!profile) {
    return (
      <div className="folio-panel">
        <p style={{ color: 'var(--text-on-light-muted)' }}>
          Loading your server-verified Career Atelier dossier...
        </p>
      </div>
    );
  }

  const confirmedFacts = profile.extractedFacts.filter((f) => f.verified).length;
  const totalFacts = profile.extractedFacts.length;
  const delegatedCount = jobs.filter((j) => j.delegatedToSpecialist).length;
  const appliedOrBeyond = jobs.filter((j) =>
    ['Applied', 'Assessment', 'Interview', 'Offer'].includes(j.status)
  ).length;
  const interviewCount = jobs.filter((j) => j.status === 'Interview').length;
  const scorableJobs = jobs.filter(
    (j) =>
      typeof j.fitScore === 'number' &&
      !j.matchStale &&
      j.matchVersion !== 'legacy-unverified'
  );
  const avgFit =
    scorableJobs.length > 0
      ? Math.round(
          scorableJobs.reduce((acc, j) => acc + Number(j.fitScore || 0), 0) / scorableJobs.length
        )
      : null;

  const stageCounts = STAGES_ORDER.map((stage) => ({
    stage,
    count: jobs.filter((j) => j.status === stage).length,
  }));
  const evidenceJobs = jobs.filter((j) => j.submissionEvidence);
  const maxCount = Math.max(1, ...stageCounts.map((s) => s.count));

  return (
    <div style={{ display: 'grid', gap: '2.25rem' }}>
      {/* 08 · Customer Dashboard KPI Strip */}
      <div>
        <div className="kpi-hairline-strip">
          <div className="kpi-cell">
            <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
              Profile Verification
            </div>
            <div className="kpi-value">
              {confirmedFacts} / {totalFacts}
            </div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
              Confirmed career facts signed off
            </div>
          </div>

          <div className="kpi-cell">
            <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
              Delegated &amp; Active
            </div>
            <div className="kpi-value">{delegatedCount} Roles</div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
              {appliedOrBeyond} submitted with evidence
            </div>
          </div>

          <div className="kpi-cell">
            <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
              Mean Role Alignment
            </div>
            <div className="kpi-value">{avgFit !== null ? `${avgFit}%` : 'N/A'}</div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
              {avgFit !== null
                ? 'Verified requirement alignment (not hiring prediction)'
                : 'Awaiting scorable jobs & verified resume evidence'}
            </div>
          </div>

          <div className="kpi-cell">
            <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
              Active Interviews
            </div>
            <div className="kpi-value">{interviewCount}</div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
              {consultations.length} human consultation booked
            </div>
          </div>
        </div>
      </div>

      <div className="studio-split">
        {/* 20 · Advanced Analytics */}
        <section className="folio-panel" aria-labelledby="analytics-heading">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              flexWrap: 'wrap',
              gap: '0.5rem 1rem',
              marginBlockEnd: '1.25rem',
            }}
          >
            <div>
              <h2 id="analytics-heading" className="display-sub">
                Pipeline Stage Distribution
              </h2>
            </div>
            <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
              {jobs.length} tracked
            </span>
          </div>

          <figure style={{ margin: 0 }}>
            <svg
              viewBox="0 0 520 200"
              role="img"
              aria-label="Bar chart showing number of applications across workflow stages"
              style={{ width: '100%', height: 'auto', marginBlockEnd: '1rem' }}
            >
              {stageCounts.map((item, idx) => {
                const barWidth = 54;
                const x = 14 + idx * 72;
                const barHeight = Math.max(8, (item.count / maxCount) * 124);
                const y = 148 - barHeight;
                return (
                  <g key={item.stage}>
                    <rect
                      x={x}
                      y={y}
                      width={barWidth}
                      height={barHeight}
                      fill={item.stage === 'Interview' || item.stage === 'Offer' ? '#C6A77B' : '#17120F'}
                    />
                    <text
                      x={x + barWidth / 2}
                      y={y - 8}
                      textAnchor="middle"
                      fontSize="12"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#17120F"
                    >
                      {item.count}
                    </text>
                    <text
                      x={x + barWidth / 2}
                      y={174}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontFamily="Inter, sans-serif"
                      fill="#17120F"
                    >
                      {item.stage}
                    </text>
                  </g>
                );
              })}
              <line x1="8" y1="148" x2="512" y2="148" stroke="#17120F" strokeOpacity="0.25" />
            </svg>
            <figcaption style={{ fontSize: '0.82rem', color: 'var(--text-on-light-muted)' }}>
              Diagnostic funnel telemetry observes process execution and tailoring discipline—it does
              not forecast employer hiring probability.
            </figcaption>
          </figure>

          {/* Accessible Data Table Equivalent */}
          <details style={{ marginBlockStart: '1rem' }}>
            <summary style={{ cursor: 'pointer', fontSize: '0.84rem', fontWeight: 500 }}>
              View accessible stage data table
            </summary>
            <div tabIndex={0} role="region" aria-label="Pipeline stage data table" className="table-wrapper" style={{ marginBlockStart: '0.75rem' }}>
              <table className="editorial-table">
                <thead>
                  <tr>
                    <th scope="col">Pipeline Stage</th>
                    <th scope="col">Opportunities</th>
                  </tr>
                </thead>
                <tbody>
                  {stageCounts.map((item) => (
                    <tr key={item.stage}>
                      <th scope="row">{item.stage}</th>
                      <td data-label="Opportunities">{item.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>

        {/* 14 · Notifications and Reminders */}
        <section className="folio-panel-sand" aria-labelledby="reminders-heading">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBlockEnd: '1.25rem',
            }}
          >
            <div>
              <h2 id="reminders-heading" className="display-sub">
                Next Calibrated Actions
              </h2>
            </div>
          </div>

          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.9rem' }}>
            {reminders.map((rem) => (
              <li
                key={rem.id}
                style={{
                  padding: '0.9rem 1rem',
                  backgroundColor: 'var(--ivory)',
                  border: '1px solid var(--hairline-light)',
                  opacity: rem.done ? 0.6 : 1,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                    marginBlockEnd: '0.35rem',
                  }}
                >
                  <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                    {rem.category} · {rem.dueLabel}
                  </span>
                  <button
                    type="button"
                    className="btn-editorial-outline btn-compact"
                    style={{ minBlockSize: '34px', fontSize: '0.74rem' }}
                    onClick={() => {
                      void markReminderDone(rem.id);
                    }}
                  >
                    {rem.done ? 'Reopen' : 'Mark Complete'}
                  </button>
                </div>
                <div style={{ fontWeight: 500 }}>{rem.title}</div>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)', marginTop: '0.2rem' }}>
                  {rem.detail}
                </p>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* 18 · Customer Progress Reports */}
      <section className="folio-panel" aria-labelledby="progress-report-heading">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '1rem',
            paddingBlockEnd: '1.25rem',
            marginBlockEnd: '1.25rem',
            borderBlockEnd: '1px solid var(--hairline-light)',
          }}
        >
          <div>
            <h2 id="progress-report-heading" className="display-sub">
              Weekly Executive Digest — {profile.fullName}
            </h2>
          </div>

          <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-editorial-outline btn-compact"
              onClick={() => window.print()}
            >
              <Printer size={14} aria-hidden="true" />
              <span>Print Digest</span>
            </button>
            <button
              type="button"
              className="btn-editorial btn-compact"
              onClick={() => {
                void exportAccountJson();
              }}
            >
              <Download size={14} aria-hidden="true" />
              <span>Export Archive JSON</span>
            </button>
          </div>
        </div>

        <div className="ledger-list">
          <div className="ledger-row">
            <strong>Target Cohort &amp; Locations</strong>
            <span>
              {profile.targetRoles.join(' · ') || 'No target roles configured yet'} across{' '}
              {profile.preferredLocations.join(', ') || 'No preferred locations set'}
            </span>
          </div>
          <div className="ledger-row">
            <strong>Verified Submissions Logged</strong>
            <span>
              {evidenceJobs.length} roles carry timestamped portal receipts
              {evidenceJobs.length > 0
                ? ` (${evidenceJobs
                    .map((j) => `${j.company} ${j.submissionEvidence?.portalReference ?? ''}`.trim())
                    .join(', ')})`
                : ''}
              .
            </span>
          </div>
          <div className="ledger-row">
            <strong>Immediate Next Step</strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
              <span>
                Upload and verify your resume in Profile &amp; Resume, then review alignment evidence on target roles.
              </span>
              <button
                type="button"
                className="btn-editorial-outline btn-compact"
                onClick={() => onNavigateTab('opportunities')}
              >
                Review Dossiers
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
