import { ShieldCheck } from 'lucide-react';
import { ROLE_LABELS, ROUTES, UserRole, VALID_ROLES } from '../../../shared/rbac';
import { useJobbees } from '../../context/JobbeesContext';
import { ApiError } from '../../utils/apiClient';
import { useState } from 'react';

export function AdminConsole() {
  const {
    user,
    adminUsers,
    auditLogs,
    adminConsentEvents,
    suspiciousJobs,
    specialistTasks,
    adminSupportTickets,
    adminLoading,
    assignUserRole,
    assignSpecialistTask,
    updateSupportTicketAsStaff,
    navigateTo,
    announceStatus,
  } = useJobbees();

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const specialistCandidates = adminUsers.filter(
    (u) => u.role === 'specialist' || u.role === 'admin'
  );

  const handleRoleChange = async (targetUserId: string, nextRole: UserRole) => {
    setErrorMsg(null);
    try {
      await assignUserRole(targetUserId, nextRole);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Unable to update role.';
      setErrorMsg(msg);
      announceStatus(msg);
    }
  };

  const handleAssignTask = async (taskId: string, specialistId: string) => {
    if (!specialistId) return;
    setErrorMsg(null);
    try {
      await assignSpecialistTask(taskId, specialistId);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Unable to assign task.';
      setErrorMsg(msg);
    }
  };

  return (
    <div className="workspace-shell surface-dark">
      <div className="editorial-container">
        <div
          className="workspace-header-band"
          style={{ borderBlockEndColor: 'var(--hairline-dark-strong)' }}
        >
          <div>
            <h1 className="display-section">Access &amp; Role Administration</h1>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <span className="status-tag status-tag--accent">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Administrator: {user?.fullName}</span>
            </span>
            <button
              type="button"
              className="btn-editorial-outline btn-compact"
              onClick={() => navigateTo(ROUTES.SPECIALIST)}
            >
              Open Specialist Desk →
            </button>
          </div>
        </div>

        {errorMsg && (
          <p
            role="alert"
            style={{
              padding: '0.9rem 1rem',
              marginBlockEnd: '1.5rem',
              border: '1px solid #F39388',
              color: '#F39388',
            }}
          >
            {errorMsg}
          </p>
        )}

        {adminLoading ? (
          <p className="body-copy" style={{ color: 'var(--text-on-dark-muted)' }}>
            Loading authorized directory and audit logs...
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '2.5rem' }}>
            {/* User Role Directory */}
            <section className="folio-panel-dark" aria-labelledby="admin-users-heading">
              <h2 id="admin-users-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
                Registered Accounts &amp; Role Assignments ({adminUsers.length})
              </h2>

              <div className="ledger-list">
                {adminUsers.map((entry) => (
                  <div key={entry.id} className="ledger-row">
                    <div>
                      <div style={{ fontWeight: 500, fontSize: '1.05rem' }}>{entry.fullName}</div>
                      <div style={{ fontSize: '0.86rem', color: 'var(--text-on-dark-muted)' }}>
                        {entry.email} · {entry.region} · Plan: {entry.plan}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '1rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span className="status-tag status-tag--accent">
                        {ROLE_LABELS[entry.role]}
                      </span>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', minWidth: 0, maxWidth: '100%' }}>
                        <label htmlFor={`role-select-${entry.id}`} className="visually-hidden">
                          Assign role for {entry.fullName}
                        </label>
                        <select
                          id={`role-select-${entry.id}`}
                          className="field-control"
                          style={{ minBlockSize: '40px', padding: '0.35rem 0.75rem' }}
                          value={entry.role}
                          onChange={(e) => handleRoleChange(entry.id, e.target.value as UserRole)}
                        >
                          {VALID_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Delegated Specialist Task Assignment */}
            <section className="folio-panel-dark" aria-labelledby="admin-tasks-heading">
              <h2 id="admin-tasks-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
                Specialist Task Assignment ({specialistTasks.length})
              </h2>

              {specialistTasks.length === 0 ? (
                <p style={{ color: 'var(--text-on-dark-muted)' }}>
                  No delegated specialist tasks currently queued.
                </p>
              ) : (
                <div className="ledger-list">
                  {specialistTasks.map((task) => (
                    <div key={task.id} className="ledger-row">
                      <div>
                        <div style={{ fontWeight: 500 }}>
                          {task.company} — {task.roleTitle}
                        </div>
                        <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
                          Client: {task.clientName} · Status: {task.status} · Mode:{' '}
                          {task.authorizationMode === 'admin_override'
                            ? 'Admin Override'
                            : task.consentVerified
                            ? 'Customer Consent Verified'
                            : 'Legacy Unverified'}{' '}
                          · Assignee: {task.specialistName}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', minWidth: 0, maxWidth: '100%' }}>
                        <label htmlFor={`assign-${task.id}`} className="visually-hidden">
                          Assign specialist for {task.company}
                        </label>
                        <select
                          id={`assign-${task.id}`}
                          className="field-control"
                          style={{ minBlockSize: '40px', padding: '0.35rem 0.75rem' }}
                          value={task.assignedSpecialistId || ''}
                          onChange={(e) => handleAssignTask(task.id, e.target.value)}
                        >
                          <option value="">Unassigned Queue</option>
                          {specialistCandidates.map((cand) => (
                            <option key={cand.id} value={cand.id}>
                              {cand.fullName} ({ROLE_LABELS[cand.role]})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Consent Governance & Historical Anomaly Audit */}
            <section className="folio-panel-dark" aria-labelledby="admin-consent-heading">
              <h2 id="admin-consent-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
                Consent Governance &amp; Historical Anomalies ({suspiciousJobs.length} flagged)
              </h2>

              {suspiciousJobs.length > 0 && (
                <div style={{ display: 'grid', gap: '0.65rem', marginBlockEnd: '1.25rem' }}>
                  {suspiciousJobs.map((sj) => (
                    <div
                      key={String(sj.id)}
                      style={{
                        padding: '0.85rem 1rem',
                        border: '1px solid #F39388',
                        fontSize: '0.86rem',
                      }}
                    >
                      <strong>{String(sj.company)} — {String(sj.title)}</strong> · Delegation Status:{' '}
                      <span style={{ color: '#F39388' }}>{String(sj.specialist_delegation_status)}</span> ·
                      Consent: {String(sj.specialist_delegation_consent)}
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: 'grid', gap: '0.55rem', marginBlockEnd: '1.5rem' }}>
                {adminConsentEvents.slice(0, 12).map((ce) => (
                  <div
                    key={ce.id}
                    style={{
                      padding: '0.7rem 0.95rem',
                      border: '1px solid var(--hairline-dark)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.5rem',
                      fontSize: '0.84rem',
                    }}
                  >
                    <div>
                      <strong style={{ color: 'var(--bronze)' }}>{ce.eventType}</strong> · job {ce.jobId} ·{' '}
                      {ce.consentStatus} ({ce.result})
                    </div>
                    <span style={{ color: 'var(--text-on-dark-muted)' }}>{ce.createdAt}</span>
                  </div>
                ))}
              </div>
            </section>

            {/* Support Ticket Queue Management */}
            <section className="folio-panel-dark" aria-labelledby="admin-support-heading">
              <h2 id="admin-support-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
                Support Ticket Queue ({adminSupportTickets.length})
              </h2>

              {adminSupportTickets.length === 0 ? (
                <p style={{ color: 'var(--text-on-dark-muted)' }}>
                  No support tickets recorded yet.
                </p>
              ) : (
                <div className="ledger-list">
                  {adminSupportTickets.map((t) => (
                    <div key={t.id} className="ledger-row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                      <div>
                        <div style={{ fontWeight: 500 }}>
                          {t.ticketCode || t.id} · {t.topic}
                        </div>
                        <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
                          {(t.category || 'general').toUpperCase()} · {(t.priority || 'normal').toUpperCase()} ·{' '}
                          {t.regionLabel} · Status: {t.status}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <select
                          aria-label={`Ticket status for ${t.topic}`}
                          className="field-control"
                          style={{ minBlockSize: '36px', padding: '0.3rem 0.6rem' }}
                          value={t.status}
                          onChange={(e) =>
                            void updateSupportTicketAsStaff(t.id, {
                              status: e.target.value as typeof t.status,
                            })
                          }
                        >
                          <option value="Open">Open</option>
                          <option value="Assigned">Assigned</option>
                          <option value="In Progress">In Progress</option>
                          <option value="Waiting for Customer">Waiting for Customer</option>
                          <option value="Resolved">Resolved</option>
                          <option value="Closed">Closed</option>
                        </select>
                        <select
                          aria-label={`Assign support agent for ${t.topic}`}
                          className="field-control"
                          style={{ minBlockSize: '36px', padding: '0.3rem 0.6rem' }}
                          value={t.assignedToUserId || ''}
                          onChange={(e) =>
                            void updateSupportTicketAsStaff(t.id, {
                              assignedToUserId: e.target.value || null,
                            })
                          }
                        >
                          <option value="">Unassigned</option>
                          {specialistCandidates.map((cand) => (
                            <option key={cand.id} value={cand.id}>
                              {cand.fullName}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Security & Governance Audit Logs */}
            <section className="folio-panel-dark" aria-labelledby="admin-audit-heading">
              <h2 id="admin-audit-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
                Security &amp; RBAC Audit Log
              </h2>

              <div style={{ display: 'grid', gap: '0.65rem' }}>
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    style={{
                      padding: '0.75rem 1rem',
                      border: '1px solid var(--hairline-dark)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.5rem',
                      fontSize: '0.86rem',
                    }}
                  >
                    <div>
                      <strong style={{ color: 'var(--bronze)' }}>{log.action}</strong> ·{' '}
                      {log.targetType}
                      {log.targetId ? ` (${log.targetId})` : ''}
                    </div>
                    <span style={{ color: 'var(--text-on-dark-muted)' }}>{log.createdAt}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
