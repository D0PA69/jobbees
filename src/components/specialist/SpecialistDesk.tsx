import React, { useEffect, useRef, useState } from 'react';
import { Check, ShieldCheck } from 'lucide-react';
import { useJobbees } from '../../context/JobbeesContext';
import { ROUTES } from '../../../shared/rbac';
import { ApiError } from '../../utils/apiClient';

export function SpecialistDesk() {
  const {
    specialistTasks,
    specialistLoading,
    toggleSpecialistChecklist,
    completeSpecialistSubmission,
    navigateTo,
    setAtelierTab,
  } = useJobbees();

  const [selectedTaskId, setSelectedTaskId] = useState(specialistTasks[0]?.id || '');
  const [portalRef, setPortalRef] = useState('');
  const [submissionNote, setSubmissionNote] = useState('');
  const [hoursInput, setHoursInput] = useState('0.5');
  const [attachmentData, setAttachmentData] = useState<{ name: string; base64: string } | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (specialistTasks.length > 0 && !specialistTasks.some((t) => t.id === selectedTaskId)) {
      setSelectedTaskId(specialistTasks[0].id);
    }
  }, [specialistTasks, selectedTaskId]);

  useEffect(() => {
    setSubmitError(null);
    idempotencyKeyRef.current = crypto.randomUUID();
  }, [selectedTaskId, specialistTasks.length]);

  const activeTask =
    specialistTasks.find((t) => t.id === selectedTaskId) || specialistTasks[0];
  const dossier = activeTask?.scopedDossier ?? null;

  const totalHoursLogged = specialistTasks.reduce((acc, t) => acc + t.hoursLogged, 0);

  const handleAttachmentSelect = (file: File | undefined) => {
    if (!file) {
      setAttachmentData(undefined);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setAttachmentData({ name: file.name, base64 });
    };
    reader.readAsDataURL(file);
  };

  const handleLogSubmission = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!activeTask || submitting) return;
    setSubmitError(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    setSubmitting(true);
    try {
      await completeSpecialistSubmission(
        activeTask.id,
        portalRef,
        submissionNote,
        Number.parseFloat(hoursInput) || 0.5,
        attachmentData,
        idempotencyKeyRef.current
      );
      setPortalRef('');
      setSubmissionNote('');
      setAttachmentData(undefined);
      idempotencyKeyRef.current = crypto.randomUUID();
    } catch (err) {
      setSubmitError(
        err instanceof ApiError ? err.message : 'Unable to record persistent specialist submission.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmitRevision =
    activeTask &&
    activeTask.status !== 'Completed' &&
    activeTask.status !== 'Approved' &&
    activeTask.status !== 'Rejected';

  return (
    <div className="workspace-shell surface-dark">
      <div className="editorial-container">
        <div
          className="workspace-header-band"
          style={{ borderBlockEndColor: 'var(--hairline-dark-strong)' }}
        >
          <div>
            <h1 className="display-section">Specialist Fulfillment Desk</h1>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <span className="status-tag status-tag--accent">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Role-Scoped Access · Audit Logged</span>
            </span>
            <button
              type="button"
              className="btn-editorial-outline btn-compact"
              onClick={() => {
                setAtelierTab('opportunities');
                navigateTo(ROUTES.ATELIER);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            >
              Return to Client Tracker →
            </button>
          </div>
        </div>

        {/* Unit Economics & SLA Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
            borderBlockStart: '1px solid var(--hairline-dark-strong)',
            borderInlineStart: '1px solid var(--hairline-dark-strong)',
            marginBlockEnd: '2.25rem',
          }}
        >
          <div style={{ padding: '1.25rem', borderInlineEnd: '1px solid var(--hairline-dark-strong)', borderBlockEnd: '1px solid var(--hairline-dark-strong)' }}>
            <div className="mono-index" style={{ color: 'var(--bronze)' }}>
              Assigned Tasks
            </div>
            <div className="kpi-value">{specialistTasks.length}</div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
              Delegated from Client Atelier
            </div>
          </div>

          <div style={{ padding: '1.25rem', borderInlineEnd: '1px solid var(--hairline-dark-strong)', borderBlockEnd: '1px solid var(--hairline-dark-strong)' }}>
            <div className="mono-index" style={{ color: 'var(--bronze)' }}>
              Active Submissions
            </div>
            <div className="kpi-value">
              {specialistTasks.filter((t) => t.status !== 'Completed' && t.status !== 'Approved').length}
            </div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
              Target 24h–48h SLA compliance
            </div>
          </div>

          <div style={{ padding: '1.25rem', borderInlineEnd: '1px solid var(--hairline-dark-strong)', borderBlockEnd: '1px solid var(--hairline-dark-strong)' }}>
            <div className="mono-index" style={{ color: 'var(--bronze)' }}>
              Specialist Time Logged
            </div>
            <div className="kpi-value">{totalHoursLogged.toFixed(2)} hrs</div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
              Verified submission hours
            </div>
          </div>

          <div style={{ padding: '1.25rem', borderInlineEnd: '1px solid var(--hairline-dark-strong)', borderBlockEnd: '1px solid var(--hairline-dark-strong)' }}>
            <div className="mono-index" style={{ color: 'var(--bronze)' }}>
              Portal Credential Custody
            </div>
            <div className="kpi-value">0 Passwords</div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
              Direct portals + client sign-off only
            </div>
          </div>
        </div>

        {specialistLoading ? (
          <div className="folio-panel-dark">
            <p style={{ color: 'var(--text-on-dark-muted)' }}>
              Verifying role-scoped queue from server...
            </p>
          </div>
        ) : specialistTasks.length === 0 ? (
          <div className="folio-panel-dark">
            <p style={{ color: 'var(--text-on-dark-muted)' }}>
              No delegated tasks currently assigned to your Specialist queue.
            </p>
          </div>
        ) : (
        <div className="studio-split">
          {/* Task Queue */}
          <div style={{ display: 'grid', gap: '1rem' }}>
            <h2 style={{ fontSize: '1.15rem' }}>Delegated Client Queue</h2>
            {specialistTasks.map((task) => {
              const selected = activeTask?.id === task.id;
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setSelectedTaskId(task.id)}
                  style={{
                    textAlign: 'start',
                    padding: '1.25rem',
                    border: `1px solid ${selected ? 'var(--bronze)' : 'var(--hairline-dark-strong)'}`,
                    backgroundColor: selected ? 'rgba(198, 167, 123, 0.14)' : 'var(--espresso-elevated)',
                    color: 'var(--ivory)',
                    cursor: 'pointer',
                    display: 'grid',
                    gap: '0.45rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <span className="mono-index" style={{ color: 'var(--bronze)', flex: '1 1 180px', minWidth: 0 }}>
                      {task.taskType} · {task.slaWindow}
                    </span>
                    <span className="status-tag status-tag--accent" style={{ flexShrink: 0 }}>{task.status}</span>
                  </div>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem' }}>
                    {task.company} — {task.roleTitle}
                  </div>
                  <div style={{ fontSize: '0.84rem', color: 'var(--text-on-dark-muted)' }}>
                    Client: {task.clientName} · Revisions: {task.revisionCount}/{task.maxRevisions} ·
                    Logged: {task.hoursLogged}h
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Operator Execution Panel */}
          {activeTask && (
            <div className="folio-panel-dark" style={{ display: 'grid', gap: '1.5rem' }}>
              <div
                style={{
                  paddingBlockEnd: '1rem',
                  borderBlockEnd: '1px solid var(--hairline-dark)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '0.75rem 1rem',
                }}
              >
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <h2 className="display-sub">
                    {activeTask.company} — {activeTask.roleTitle}
                  </h2>
                </div>
                <span className="status-tag status-tag--accent" style={{ flexShrink: 0 }}>{activeTask.status}</span>
              </div>

              {dossier && (
                <div
                  style={{
                    padding: '1rem',
                    border: '1px solid var(--hairline-dark)',
                    backgroundColor: 'rgba(245, 240, 229, 0.04)',
                    display: 'grid',
                    gap: '0.45rem',
                    fontSize: '0.88rem',
                  }}
                >
                  <div>
                    <strong style={{ color: 'var(--bronze)' }}>Packet Approval:</strong>{' '}
                    {dossier.activeResumeVersion} (
                    {dossier.approvedByCustomer ? 'Approved by Customer' : 'Pending Customer Review'})
                  </div>
                  <div>
                    <strong style={{ color: 'var(--bronze)' }}>Delegation Authorization:</strong>{' '}
                    {activeTask.authorizationMode === 'admin_override'
                      ? 'Administrator Authorized Override'
                      : activeTask.consentVerified
                      ? 'Verified Explicit Customer Consent'
                      : 'Unverified Legacy Record — Execution Blocked'}
                  </div>
                  <div>
                    <strong style={{ color: 'var(--bronze)' }}>Matched Evidence:</strong>{' '}
                    {dossier.matchedSkills.length > 0 ? dossier.matchedSkills.join(', ') : 'None verified yet'}
                  </div>
                </div>
              )}

              {dossier?.specialistDelegationConsent === 'withdrawn' ||
              (!activeTask.consentVerified && activeTask.authorizationMode !== 'admin_override') ? (
                <div
                  role="alert"
                  style={{
                    padding: '1rem',
                    border: '1px solid #F39388',
                    color: '#F39388',
                    fontSize: '0.9rem',
                  }}
                >
                  Task actions are blocked by server policy: verified customer delegation consent is missing or has been withdrawn.
                </div>
              ) : (
                <>
                  {/* Quality Verification Checklist */}
                  <div>
                    <h3 style={{ fontSize: '1rem', marginBlockEnd: '0.75rem' }}>
                      Mandatory Quality Verification
                    </h3>
                    <div style={{ display: 'grid', gap: '0.65rem' }}>
                      {activeTask.checklist.map((chk) => (
                        <label
                          key={chk.id}
                          style={{
                            display: 'flex',
                            gap: '0.65rem',
                            alignItems: 'center',
                            cursor: 'pointer',
                            fontSize: '0.9rem',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={chk.done}
                            onChange={() => toggleSpecialistChecklist(activeTask.id, chk.id)}
                            style={{ width: '18px', height: '18px', accentColor: '#C6A77B' }}
                          />
                          <span style={{ opacity: chk.done ? 0.72 : 1 }}>{chk.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Persistent Multi-Revision Submission History */}
                  {activeTask.submissions && activeTask.submissions.length > 0 && (
                    <div
                      style={{
                        paddingTop: '1rem',
                        borderBlockStart: '1px solid var(--hairline-dark)',
                        display: 'grid',
                        gap: '0.55rem',
                      }}
                    >
                      <h3 style={{ fontSize: '1rem' }}>
                        Persistent Submission History ({activeTask.submissions.length})
                      </h3>
                      {activeTask.submissions.map((sub) => (
                        <div
                          key={sub.id}
                          style={{
                            padding: '0.8rem',
                            border: '1px solid var(--hairline-dark)',
                            backgroundColor: 'rgba(245, 240, 229, 0.03)',
                            fontSize: '0.84rem',
                            display: 'grid',
                            gap: '0.25rem',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                            <strong>
                              Revision #{sub.revisionNumber} · Ref: {sub.portalReference}
                            </strong>
                            <span className="status-tag status-tag--accent">{sub.status}</span>
                          </div>
                          <div style={{ color: 'var(--text-on-dark-muted)' }}>
                            {sub.submittedContent} · {sub.hoursLogged}h · {sub.createdAt.slice(0, 16)}
                          </div>
                          {sub.attachmentName && (
                            <div style={{ color: 'var(--bronze)' }}>
                              Attachment: {sub.attachmentName} (SHA-256: {sub.attachmentSha256?.slice(0, 16)}…)
                            </div>
                          )}
                          {sub.reviewNotes && (
                            <div style={{ color: sub.status === 'Revision Requested' ? '#F39388' : '#9BE4B8' }}>
                              Customer Review: {sub.reviewNotes}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Log Submission Evidence Form */}
                  {canSubmitRevision ? (
                    <form
                      onSubmit={handleLogSubmission}
                      noValidate
                      style={{
                        paddingTop: '1.25rem',
                        borderBlockStart: '1px solid var(--hairline-dark)',
                      }}
                    >
                      <h3 style={{ fontSize: '1rem', marginBlockEnd: '1rem' }}>
                        {activeTask.status === 'Revision Requested'
                          ? 'Submit Revised Work Packet'
                          : 'Log Submission & Attach Verifiable Receipt'}
                      </h3>

                      {submitError && (
                        <div role="alert" style={{ color: '#F39388', fontSize: '0.86rem', marginBlockEnd: '0.75rem' }}>
                          {submitError}
                        </div>
                      )}

                      <div className="form-grid-2-1">
                        <div className="field-group">
                          <label htmlFor="spec-portal-ref" className="field-label">
                            Employer Portal Confirmation ID <span aria-hidden="true">*</span>
                          </label>
                          <input
                            id="spec-portal-ref"
                            type="text"
                            className="field-control"
                            required
                            minLength={4}
                            value={portalRef}
                            onChange={(e) => setPortalRef(e.target.value)}
                            data-error="spec-ref-err"
                            placeholder="e.g. PST-2026-9042"
                          />
                          <div id="spec-ref-err" className="error-msg" style={{ color: '#F39388' }}>
                            Error: Enter the confirmation receipt reference.
                          </div>
                        </div>

                        <div className="field-group">
                          <label htmlFor="spec-hours" className="field-label">
                            Hours Logged
                          </label>
                          <input
                            id="spec-hours"
                            type="text"
                            inputMode="decimal"
                            className="field-control"
                            value={hoursInput}
                            onChange={(e) => setHoursInput(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="field-group">
                        <label htmlFor="spec-note" className="field-label">
                          Specialist Deliverable Summary &amp; Portal Notes
                        </label>
                        <textarea
                          id="spec-note"
                          className="field-control"
                          value={submissionNote}
                          onChange={(e) => setSubmissionNote(e.target.value)}
                          placeholder="Confirm tailored bullets emphasized, direct portal answers verified, and follow-up date..."
                        />
                      </div>

                      <div className="field-group">
                        <label htmlFor="spec-attachment" className="field-label">
                          Deliverable Confirmation Artifact (Optional: PDF/TXT/PNG/JPG, max 2 MB)
                        </label>
                        <input
                          id="spec-attachment"
                          type="file"
                          accept=".pdf,.txt,.png,.jpg,.jpeg"
                          onChange={(e) => handleAttachmentSelect(e.target.files?.[0])}
                          style={{ color: 'var(--ivory)', fontSize: '0.84rem' }}
                        />
                      </div>

                      <button type="submit" className="btn-editorial" disabled={submitting}>
                        <Check size={16} aria-hidden="true" />
                        <span>
                          {submitting
                            ? 'Persisting Submission…'
                            : 'Save Submission & Sync to Client'}
                        </span>
                      </button>
                    </form>
                  ) : (
                    <div
                      style={{
                        padding: '1rem',
                        border: '1px solid rgba(122, 208, 155, 0.45)',
                        color: '#9BE4B8',
                        fontSize: '0.9rem',
                      }}
                    >
                      Delivery finalized and confirmed in {activeTask.clientName}’s persistent
                      Application Tracker.
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
