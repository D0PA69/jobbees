import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Send, ShieldAlert } from 'lucide-react';
import {
  DELEGATION_CONSENT_STATEMENT,
  DELEGATION_CONSENT_VERSION,
} from '../../../shared/consent';
import { useJobbees } from '../../context/JobbeesContext';
import {
  ApplicationStage,
  ConsentEventRecord,
  SpecialistSubmissionRecord,
} from '../../types/jobbees';
import { ApiError } from '../../utils/apiClient';
import { executeClientDelegationAttempt } from '../../utils/delegationClient';

const STAGES: ApplicationStage[] = [
  'Saved',
  'Preparing',
  'Delegated',
  'Applied',
  'Assessment',
  'Interview',
  'Offer',
  'Closed',
];

export function OpportunitiesTab({
  onSwitchToSpecialist,
}: {
  onSwitchToSpecialist?: () => void;
}) {
  const {
    jobs,
    addJobFromDescription,
    recalculateJobMatch,
    updateJobRequirements,
    updateJobDescription,
    updateJobStage,
    approveJobVersion,
    saveCoverLetterDraft,
    delegateJobToSpecialist,
    withdrawDelegationConsent,
    grantDelegationConsent,
    fetchJobConsentHistory,
    fetchJobSubmissions,
    reviewJobSubmission,
  } = useJobbees();

  const [selectedJobId, setSelectedJobId] = useState<string>(jobs[0]?.id || '');
  const [stageFilter, setStageFilter] = useState<'ALL' | ApplicationStage>('ALL');

  // Add Job Form state
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [location, setLocation] = useState('Bengaluru / Remote');
  const [sourceUrl, setSourceUrl] = useState('');
  const [description, setDescription] = useState('');

  // Cover letter draft editor state synced when selecting a job
  const selectedJob = jobs.find((j) => j.id === selectedJobId) || jobs[0];
  const [draftCover, setDraftCover] = useState(
    selectedJob?.versions[0]?.coverLetter || ''
  );
  const [versionNote, setVersionNote] = useState('');

  // Independent Specialist Delegation Consent state (ALWAYS unchecked by default)
  const [delegationConsentChecked, setDelegationConsentChecked] = useState(false);
  const [delegating, setDelegating] = useState(false);
  const [consentActionLoading, setConsentActionLoading] = useState(false);
  const [delegationError, setDelegationError] = useState<string | null>(null);
  const [delegationSuccessMsg, setDelegationSuccessMsg] = useState<string | null>(null);
  const [consentEvents, setConsentEvents] = useState<ConsentEventRecord[]>([]);
  const [jobSubmissions, setJobSubmissions] = useState<SpecialistSubmissionRecord[]>([]);
  const [subReviewNote, setSubReviewNote] = useState('');
  const [subReviewBusy, setSubReviewBusy] = useState(false);
  const [subReviewError, setSubReviewError] = useState<string | null>(null);
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [matchEditError, setMatchEditError] = useState<string | null>(null);
  const [editingReqs, setEditingReqs] = useState(false);
  const [reqSkillsInput, setReqSkillsInput] = useState('');
  const [prefSkillsInput, setPrefSkillsInput] = useState('');
  const [reqMinYearsInput, setReqMinYearsInput] = useState('');
  const [editingJd, setEditingJd] = useState(false);
  const [jdEditInput, setJdEditInput] = useState('');
  const delegatingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(crypto.randomUUID());

  const refreshConsentHistory = useCallback(
    async (jobId: string) => {
      try {
        const events = await fetchJobConsentHistory(jobId);
        setConsentEvents(events);
      } catch {
        setConsentEvents([]);
      }
      try {
        const subRes = await fetchJobSubmissions(jobId);
        setJobSubmissions(subRes.submissions);
      } catch {
        setJobSubmissions([]);
      }
    },
    [fetchJobConsentHistory, fetchJobSubmissions]
  );

  useEffect(() => {
    if (!selectedJob?.id) {
      setConsentEvents([]);
      return;
    }
    setDelegationConsentChecked(false);
    setDelegationError(null);
    setDelegationSuccessMsg(null);
    setEditingReqs(false);
    setEditingJd(false);
    setMatchEditError(null);
    setReqSkillsInput(
      selectedJob.matchReport?.requirements.requiredSkills.map((s) => s.name).join(', ') || ''
    );
    setPrefSkillsInput(
      selectedJob.matchReport?.requirements.preferredSkills.map((s) => s.name).join(', ') || ''
    );
    setReqMinYearsInput(
      selectedJob.matchReport?.requirements.experience.minYears !== null &&
        selectedJob.matchReport?.requirements.experience.minYears !== undefined
        ? String(selectedJob.matchReport.requirements.experience.minYears)
        : ''
    );
    setJdEditInput(selectedJob.description || '');
    idempotencyKeyRef.current = crypto.randomUUID();
    void refreshConsentHistory(selectedJob.id);
  }, [selectedJob?.id, refreshConsentHistory]);

  useEffect(() => {
    if (jobs.length === 0) {
      setSelectedJobId('');
      setDraftCover('');
      return;
    }
    const current = jobs.find((j) => j.id === selectedJobId) ?? jobs[0];
    if (current.id !== selectedJobId) {
      setSelectedJobId(current.id);
    }
    setDraftCover(current.versions[0]?.coverLetter || '');
  }, [jobs, selectedJobId]);

  const selectJob = (id: string) => {
    setSelectedJobId(id);
    const job = jobs.find((j) => j.id === id);
    if (job) {
      setDraftCover(job.versions[0]?.coverLetter || '');
      setVersionNote('');
      setDelegationConsentChecked(false);
      setDelegationError(null);
      setDelegationSuccessMsg(null);
      setEditingReqs(false);
      setEditingJd(false);
      setMatchEditError(null);
      setReqSkillsInput(
        job.matchReport?.requirements.requiredSkills.map((s) => s.name).join(', ') || ''
      );
      setPrefSkillsInput(
        job.matchReport?.requirements.preferredSkills.map((s) => s.name).join(', ') || ''
      );
      setReqMinYearsInput(
        job.matchReport?.requirements.experience.minYears !== null &&
          job.matchReport?.requirements.experience.minYears !== undefined
          ? String(job.matchReport.requirements.experience.minYears)
          : ''
      );
      setJdEditInput(job.description || '');
      idempotencyKeyRef.current = crypto.randomUUID();
    }
  };

  const handleRecalculateMatch = async () => {
    if (!selectedJob || matchingBusy) return;
    setMatchEditError(null);
    setMatchingBusy(true);
    try {
      await recalculateJobMatch(selectedJob.id);
    } catch (err) {
      setMatchEditError(err instanceof ApiError ? err.message : 'Unable to recalculate match.');
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleSaveRequirements = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedJob || matchingBusy) return;
    setMatchEditError(null);

    const parsedReq = reqSkillsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedPref = prefSkillsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const trimmedYears = reqMinYearsInput.trim();
    const minYearsExperience = trimmedYears === '' ? null : Number(trimmedYears);

    if (
      minYearsExperience !== null &&
      (!Number.isFinite(minYearsExperience) || minYearsExperience < 0 || minYearsExperience > 40)
    ) {
      setMatchEditError('Minimum years of experience must be empty or between 0 and 40.');
      return;
    }

    setMatchingBusy(true);
    try {
      await updateJobRequirements(selectedJob.id, {
        requiredSkills: parsedReq,
        preferredSkills: parsedPref,
        minYearsExperience,
      });
      setEditingReqs(false);
    } catch (err) {
      setMatchEditError(err instanceof ApiError ? err.message : 'Unable to update requirements.');
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleSaveDescriptionEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedJob || matchingBusy) return;
    setMatchEditError(null);
    if (!jdEditInput.trim()) {
      setMatchEditError('Job description cannot be empty.');
      return;
    }

    setMatchingBusy(true);
    try {
      await updateJobDescription(selectedJob.id, { description: jdEditInput.trim() });
      setEditingJd(false);
    } catch (err) {
      setMatchEditError(err instanceof ApiError ? err.message : 'Unable to update job description.');
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleDelegateSubmit = async () => {
    if (!selectedJob || delegatingRef.current || delegating) return;
    setDelegationError(null);
    setDelegationSuccessMsg(null);

    delegatingRef.current = true;
    setDelegating(true);
    try {
      const outcome = await executeClientDelegationAttempt({
        jobId: selectedJob.id,
        approvedByCustomer: selectedJob.approvedByCustomer,
        jobApprovalStatus: selectedJob.jobApprovalStatus,
        specialistDelegationConsent: selectedJob.specialistDelegationConsent,
        delegationConsentChecked,
        idempotencyKey: idempotencyKeyRef.current,
        submitDelegate: delegateJobToSpecialist,
      });

      if (!outcome.ok) {
        setDelegationError(outcome.errorMessage);
        if (outcome.apiCalled) {
          await refreshConsentHistory(selectedJob.id);
        }
        return;
      }

      setDelegationConsentChecked(false);
      idempotencyKeyRef.current = crypto.randomUUID();
      setDelegationSuccessMsg(outcome.successMessage);
      await refreshConsentHistory(selectedJob.id);
    } finally {
      delegatingRef.current = false;
      setDelegating(false);
    }
  };

  const handleWithdrawConsent = async () => {
    if (!selectedJob || consentActionLoading) return;
    setDelegationError(null);
    setDelegationSuccessMsg(null);
    setConsentActionLoading(true);
    try {
      await withdrawDelegationConsent(
        selectedJob.id,
        'Customer paused human specialist delegation via Atelier workspace.'
      );
      setDelegationConsentChecked(false);
      await refreshConsentHistory(selectedJob.id);
    } catch (err) {
      setDelegationError(err instanceof ApiError ? err.message : 'Unable to withdraw consent.');
    } finally {
      setConsentActionLoading(false);
    }
  };

  const handleRestoreConsentEligibility = async () => {
    if (!selectedJob || consentActionLoading) return;
    setDelegationError(null);
    setDelegationSuccessMsg(null);
    setConsentActionLoading(true);
    try {
      await grantDelegationConsent(selectedJob.id);
      setDelegationConsentChecked(false);
      await refreshConsentHistory(selectedJob.id);
    } catch (err) {
      setDelegationError(err instanceof ApiError ? err.message : 'Unable to re-authorize consent.');
    } finally {
      setConsentActionLoading(false);
    }
  };

  const handleAnalyzeNewJob = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    const newId = await addJobFromDescription({
      title,
      company,
      location,
      sourceUrl,
      description,
    });
    if (newId) setSelectedJobId(newId);
    setTitle('');
    setCompany('');
    setSourceUrl('');
    setDescription('');
  };

  const loadSampleJd = () => {
    setTitle('Staff Platform Engineer — Payments Ledger');
    setCompany('Stripe APAC');
    setLocation('Singapore / Remote');
    setSourceUrl('https://stripe.com/jobs/staff-platform-apac');
    setDescription(
      'Own distributed Go and PostgreSQL ledger pipelines, Kafka event streaming, Kubernetes reliability, Terraform automation, and cross-team architecture RFCs for high-availability settlement rails.'
    );
  };

  const filteredJobs =
    stageFilter === 'ALL'
      ? jobs
      : jobs.filter((j) => j.status === stageFilter);

  return (
    <div style={{ display: 'grid', gap: '2.5rem' }}>
      {/* 06 · Opportunity Engine: Import & Explainable Job Matching */}
      <div className="studio-split">
        <section className="folio-panel" aria-labelledby="add-job-heading">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem',
              marginBlockEnd: '1.15rem',
            }}
          >
            <div>
              <h2 id="add-job-heading" className="display-sub">
                Analyze Role Fit From JD or URL
              </h2>
            </div>
            <button
              type="button"
              className="btn-editorial-outline btn-compact"
              onClick={loadSampleJd}
            >
              Load Sample Stripe JD
            </button>
          </div>

          <form onSubmit={handleAnalyzeNewJob} noValidate>
            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="jd-company" className="field-label">
                  Company <span aria-hidden="true">*</span>
                </label>
                <input
                  id="jd-company"
                  type="text"
                  className="field-control"
                  required
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  data-error="jd-company-err"
                  placeholder="e.g. Stripe"
                />
                <div id="jd-company-err" className="error-msg">
                  Error: Enter employer name.
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="jd-title" className="field-label">
                  Role Title <span aria-hidden="true">*</span>
                </label>
                <input
                  id="jd-title"
                  type="text"
                  className="field-control"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  data-error="jd-title-err"
                  placeholder="e.g. Staff Backend Engineer"
                />
                <div id="jd-title-err" className="error-msg">
                  Error: Enter target role title.
                </div>
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="jd-loc" className="field-label">
                  Location / Arrangement
                </label>
                <input
                  id="jd-loc"
                  type="text"
                  className="field-control"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="jd-url" className="field-label">
                  Permitted Job URL
                </label>
                <input
                  id="jd-url"
                  type="url"
                  className="field-control"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://company.com/careers/role"
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="jd-desc" className="field-label">
                Job Description Text <span aria-hidden="true">*</span>
              </label>
              <textarea
                id="jd-desc"
                className="field-control"
                required
                minLength={25}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                data-error="jd-desc-err"
                placeholder="Paste role requirements so we can compare strictly against your confirmed career vault..."
              />
              <div id="jd-desc-err" className="error-msg">
                Error: Paste at least 25 characters from the job description.
              </div>
            </div>

            <button type="submit" className="btn-editorial">
              Run Explainable Job-Fit &amp; Draft Packet
            </button>
          </form>
        </section>

        {/* 13 & 07 · Role-Specific Tailoring + Cover Letter Draft + Delegate */}
        {selectedJob && (
          <section className="folio-panel-sand" aria-labelledby="tailor-heading">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: '1rem',
                marginBlockEnd: '1rem',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <h2 id="tailor-heading" className="display-sub">
                  {selectedJob.company} — {selectedJob.title}
                </h2>
              </div>
              {selectedJob.fitScore === null || selectedJob.fitBand === 'Insufficient Evidence' ? (
                <span className="status-tag status-tag--warn">
                  Insufficient Evidence · No Score
                </span>
              ) : selectedJob.matchVersion === 'legacy-unverified' || selectedJob.matchStale ? (
                <span className="status-tag status-tag--warn">
                  {selectedJob.matchVersion === 'legacy-unverified'
                    ? `Legacy Unverified (${selectedJob.fitScore}%)`
                    : `Stale (${selectedJob.fitScore}%)`}{' '}
                  · Recalculate
                </span>
              ) : (
                <span className="status-tag status-tag--accent">
                  {selectedJob.fitScore}% · {selectedJob.fitBand}
                </span>
              )}
            </div>

            {/* Explainable Match Breakdown */}
            <div
              style={{
                padding: '1.1rem',
                backgroundColor: 'var(--ivory)',
                border: '1px solid var(--hairline-light)',
                marginBlockEnd: '1.25rem',
                display: 'grid',
                gap: '0.9rem',
              }}
            >
              {(selectedJob.matchStale || selectedJob.matchVersion === 'legacy-unverified') && (
                <div
                  role="status"
                  style={{
                    padding: '0.75rem 0.9rem',
                    border: '1px solid var(--status-warn)',
                    backgroundColor: 'var(--ivory)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.6rem',
                  }}
                >
                  <span style={{ fontSize: '0.84rem', color: 'var(--status-warn)' }}>
                    {selectedJob.matchVersion === 'legacy-unverified'
                      ? 'Historical score produced under unverified legacy logic. Recalculate against verified resume records before relying on this result.'
                      : 'Resume, profile, or requirements changed since last evaluation. Recalculate to refresh match evidence.'}
                  </span>
                  <button
                    type="button"
                    className="btn-editorial"
                    style={{ minBlockSize: '36px', paddingInline: '0.9rem' }}
                    disabled={matchingBusy}
                    onClick={() => void handleRecalculateMatch()}
                  >
                    {matchingBusy ? 'Recalculating…' : 'Recalculate Match'}
                  </button>
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.5rem',
                  borderBottom: '1px solid var(--hairline-light)',
                  paddingBottom: '0.6rem',
                }}
              >
                <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                  Methodology: {selectedJob.matchVersion || 'unversioned'}
                  {selectedJob.matchConfigVersion ? ` · ${selectedJob.matchConfigVersion}` : ''}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ minBlockSize: '34px', fontSize: '0.78rem' }}
                    disabled={matchingBusy}
                    onClick={() => void handleRecalculateMatch()}
                  >
                    {matchingBusy ? 'Recalculating…' : 'Recalculate'}
                  </button>
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ minBlockSize: '34px', fontSize: '0.78rem' }}
                    onClick={() => {
                      if (!editingReqs && selectedJob) {
                        setReqSkillsInput(
                          selectedJob.matchReport?.requirements.requiredSkills
                            .map((s) => s.name)
                            .join(', ') || ''
                        );
                        setPrefSkillsInput(
                          selectedJob.matchReport?.requirements.preferredSkills
                            .map((s) => s.name)
                            .join(', ') || ''
                        );
                        setReqMinYearsInput(
                          selectedJob.matchReport?.requirements.experience.minYears !== null &&
                            selectedJob.matchReport?.requirements.experience.minYears !== undefined
                            ? String(selectedJob.matchReport.requirements.experience.minYears)
                            : ''
                        );
                      }
                      setEditingReqs((v) => !v);
                      setEditingJd(false);
                      setMatchEditError(null);
                    }}
                  >
                    {editingReqs ? 'Close Requirements' : 'Correct Requirements'}
                  </button>
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ minBlockSize: '34px', fontSize: '0.78rem' }}
                    onClick={() => {
                      if (!editingJd && selectedJob) {
                        setJdEditInput(selectedJob.description || '');
                      }
                      setEditingJd((v) => !v);
                      setEditingReqs(false);
                      setMatchEditError(null);
                    }}
                  >
                    {editingJd ? 'Close JD Editor' : 'Edit JD'}
                  </button>
                </div>
              </div>

              {matchEditError && (
                <div style={{ fontSize: '0.84rem', color: 'var(--status-warn)' }}>{matchEditError}</div>
              )}

              {editingJd && (
                <form
                  onSubmit={handleSaveDescriptionEdit}
                  style={{
                    display: 'grid',
                    gap: '0.65rem',
                    padding: '0.85rem',
                    border: '1px solid var(--hairline-light)',
                  }}
                >
                  <label htmlFor="edit-jd-text" className="field-label">
                    Edit Job Description (re-extracts requirements &amp; resets packet approval)
                  </label>
                  <textarea
                    id="edit-jd-text"
                    rows={4}
                    className="field-control"
                    value={jdEditInput}
                    onChange={(e) => setJdEditInput(e.target.value)}
                  />
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <button type="submit" className="btn-editorial" disabled={matchingBusy}>
                      Save &amp; Recalculate Match
                    </button>
                    <button type="button" className="btn-outline" onClick={() => setEditingJd(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {editingReqs && (
                <form
                  onSubmit={handleSaveRequirements}
                  style={{
                    display: 'grid',
                    gap: '0.65rem',
                    padding: '0.85rem',
                    border: '1px solid var(--hairline-light)',
                  }}
                >
                  <div className="field-group">
                    <label htmlFor="req-skills-edit" className="field-label">
                      Required Skills (comma-separated, normalized against taxonomy)
                    </label>
                    <input
                      id="req-skills-edit"
                      type="text"
                      className="field-control"
                      value={reqSkillsInput}
                      onChange={(e) => setReqSkillsInput(e.target.value)}
                      placeholder="TypeScript, PostgreSQL, AWS"
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="pref-skills-edit" className="field-label">
                      Preferred / Bonus Skills (comma-separated)
                    </label>
                    <input
                      id="pref-skills-edit"
                      type="text"
                      className="field-control"
                      value={prefSkillsInput}
                      onChange={(e) => setPrefSkillsInput(e.target.value)}
                      placeholder="Kubernetes, GraphQL"
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="req-years-edit" className="field-label">
                      Minimum Years Experience (optional)
                    </label>
                    <input
                      id="req-years-edit"
                      type="number"
                      min={0}
                      max={40}
                      className="field-control"
                      value={reqMinYearsInput}
                      onChange={(e) => setReqMinYearsInput(e.target.value)}
                      placeholder="e.g. 5"
                    />
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <button type="submit" className="btn-editorial" disabled={matchingBusy}>
                      Apply &amp; Recalculate
                    </button>
                    <button type="button" className="btn-outline" onClick={() => setEditingReqs(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div>
                <p style={{ fontSize: '0.88rem', fontWeight: 500, marginBlockEnd: '0.25rem' }}>
                  {selectedJob.matchReport?.summaryMessage || selectedJob.uncertaintyNotes}
                </p>
                <p style={{ fontSize: '0.79rem', color: 'var(--text-on-light-muted)' }}>
                  {selectedJob.matchReport?.nonPredictionNotice ||
                    'Alignment reflects documented resume-to-requirement overlap, not hiring probability.'}
                </p>
              </div>

              {selectedJob.matchReport && (
                <>
                  {/* Extracted Structured Requirements */}
                  <div
                    style={{
                      display: 'grid',
                      gap: '0.45rem',
                      padding: '0.75rem',
                      backgroundColor: 'var(--sand)',
                      fontSize: '0.83rem',
                    }}
                  >
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                      Extracted Job Requirements
                    </div>
                    <div>
                      <strong>Required Skills:</strong>{' '}
                      {selectedJob.matchReport.requirements.requiredSkills.length > 0
                        ? selectedJob.matchReport.requirements.requiredSkills
                            .map((r) => (r.minYearsRequired ? `${r.name} (${r.minYearsRequired}y)` : r.name))
                            .join(' · ')
                        : 'None identified'}
                    </div>
                    <div>
                      <strong>Preferred Skills:</strong>{' '}
                      {selectedJob.matchReport.requirements.preferredSkills.length > 0
                        ? selectedJob.matchReport.requirements.preferredSkills
                            .map((r) => r.name)
                            .join(' · ')
                        : 'None identified'}
                    </div>
                    <div>
                      <strong>Experience &amp; Education:</strong>{' '}
                      {selectedJob.matchReport.requirements.experience.minYears !== null
                        ? `${selectedJob.matchReport.requirements.experience.minYears}+ years stated`
                        : 'Duration not stated'}
                      {selectedJob.matchReport.requirements.educationAndCertifications.length > 0
                        ? ` · ${selectedJob.matchReport.requirements.educationAndCertifications
                            .map((e) => e.label)
                            .join(', ')}`
                        : ''}
                    </div>
                  </div>

                  {/* Dimension Breakdown */}
                  {selectedJob.matchReport.dimensions.length > 0 && (
                    <div style={{ display: 'grid', gap: '0.4rem' }}>
                      <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                        Weighted Dimension Breakdown
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: '0.5rem' }}>
                        {selectedJob.matchReport.dimensions.map((dim) => (
                          <div
                            key={dim.dimension}
                            style={{
                              padding: '0.55rem 0.7rem',
                              border: '1px solid var(--hairline-light)',
                              fontSize: '0.8rem',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.45rem', fontWeight: 500 }}>
                              <span>{dim.label} ({Math.round(dim.configuredWeight * 100)}%)</span>
                              <span>
                                {dim.applicable && dim.earnedScore !== null
                                  ? `${Math.round(dim.earnedScore * 100)}%`
                                  : 'N/A'}
                              </span>
                            </div>
                            <div style={{ color: 'var(--text-on-light-muted)', marginTop: '0.2rem' }}>
                              {dim.explanation}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Traceable Matched Evidence */}
                  <div>
                    <div className="mono-index" style={{ color: 'var(--status-ok)', marginBlockEnd: '0.35rem' }}>
                      Matched Resume Evidence (Source Traceable)
                    </div>
                    {selectedJob.matchReport.matchedEvidence.length > 0 ? (
                      <ul style={{ margin: 0, paddingInlineStart: '1.1rem', display: 'grid', gap: '0.45rem', fontSize: '0.84rem' }}>
                        {selectedJob.matchReport.matchedEvidence.map((ev) => (
                          <li key={`${ev.requirementId}-${ev.sourceSection}`}>
                            <strong>{ev.requirementLabel}</strong>{' '}
                            <span
                              className={`status-tag ${ev.status === 'supported' ? 'status-tag--ok' : 'status-tag--warn'}`}
                              style={{ fontSize: '0.7rem' }}
                            >
                              {ev.status === 'supported' ? 'Supported' : 'Partial Evidence'}
                            </span>{' '}
                            <span className="mono-index" style={{ fontSize: '0.72rem', color: 'var(--text-on-light-muted)' }}>
                              [{ev.verificationState === 'customer_verified' ? 'Customer Verified' : 'Directly Extracted'}
                              {ev.sourceSection ? ` · ${ev.sourceSection}` : ''}
                              {ev.sourcePage ? ` · Page ${ev.sourcePage}` : ''}]
                            </span>
                            <div style={{ color: 'var(--text-on-light-muted)', marginTop: '0.15rem' }}>
                              {ev.explanation}
                              {ev.sourceExcerpt ? ` Source: "${ev.sourceExcerpt}"` : ''}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-on-light-muted)' }}>
                        No supported evidence matched yet.
                      </div>
                    )}
                  </div>

                  {/* Missing / Unverified Qualification Gaps */}
                  {selectedJob.matchReport.gaps.length > 0 && (
                    <div>
                      <div className="mono-index" style={{ color: 'var(--status-warn)', marginBlockEnd: '0.35rem' }}>
                        Requirements Not Evidenced / Unverified
                      </div>
                      <ul style={{ margin: 0, paddingInlineStart: '1.1rem', display: 'grid', gap: '0.3rem', fontSize: '0.84rem' }}>
                        {selectedJob.matchReport.gaps.map((g) => (
                          <li key={g.id}>{g.message}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Honest Recommendations */}
                  {selectedJob.matchReport.recommendations.length > 0 && (
                    <div>
                      <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.35rem' }}>
                        Evidence-Grounded Recommendations
                      </div>
                      <ul style={{ margin: 0, paddingInlineStart: '1.1rem', display: 'grid', gap: '0.25rem', fontSize: '0.82rem', color: 'var(--text-on-light-muted)' }}>
                        {selectedJob.matchReport.recommendations.map((rec) => (
                          <li key={rec}>{rec}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}

              {!selectedJob.matchReport && (
                <>
                  <div>
                    <span className="mono-index" style={{ color: 'var(--status-warn)' }}>
                      Legacy / Unverified Evidence Summary (Recalculation Recommended):
                    </span>{' '}
                    <span style={{ fontSize: '0.88rem' }}>
                      {selectedJob.matchedSkills.length > 0
                        ? selectedJob.matchedSkills.join(' · ')
                        : 'No structured evidence available yet.'}
                    </span>
                  </div>
                  {selectedJob.missingEvidence.length > 0 && (
                    <div>
                      <span className="mono-index" style={{ color: 'var(--status-warn)' }}>
                        Unverified / Missing:
                      </span>{' '}
                      <span style={{ fontSize: '0.88rem' }}>
                        {selectedJob.missingEvidence.join(' · ')}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Tailored Verified Bullets */}
            <div style={{ marginBlockEnd: '1.25rem' }}>
              <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.45rem' }}>
                Role-Prioritized Resume Bullets ({selectedJob.activeResumeVersion})
              </div>
              <ul style={{ margin: 0, paddingInlineStart: '1.2rem', display: 'grid', gap: '0.4rem', fontSize: '0.88rem' }}>
                {selectedJob.versions[0]?.tailoredBullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>

            {/* Cover Letter Draft + Versioning */}
            <div className="field-group">
              <label htmlFor="cover-draft-area" className="field-label">
                Cover Letter Draft (Version History: {selectedJob.versions.length} saved)
              </label>
              <textarea
                id="cover-draft-area"
                className="field-control"
                style={{ minBlockSize: '9.5rem' }}
                value={draftCover}
                onChange={(e) => setDraftCover(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="ver-note" className="field-label">
                Revision Note (optional)
              </label>
              <input
                id="ver-note"
                type="text"
                className="field-control"
                value={versionNote}
                onChange={(e) => setVersionNote(e.target.value)}
                placeholder="e.g. Adjusted opening paragraph to highlight Kafka scale"
              />
            </div>

            {/* Step 2A: Independent Customer Packet Approval */}
            <div
              style={{
                display: 'grid',
                gap: '0.75rem',
                paddingBlockEnd: '1rem',
                marginBlockEnd: '1.25rem',
                borderBlockEnd: '1px solid var(--hairline-light-strong)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.75rem',
                }}
              >
                <label style={{ display: 'flex', gap: '0.55rem', alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    id={`approve-packet-${selectedJob.id}`}
                    type="checkbox"
                    checked={selectedJob.approvedByCustomer}
                    onChange={(e) => {
                      setDelegationError(null);
                      void approveJobVersion(selectedJob.id, e.target.checked).then(() =>
                        refreshConsentHistory(selectedJob.id)
                      );
                    }}
                    style={{ width: '18px', height: '18px', accentColor: '#17120F' }}
                  />
                  <span style={{ fontSize: '0.88rem', fontWeight: 500 }}>
                    I confirm all tailored claims are truthful &amp; approve this packet
                  </span>
                </label>

                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className={`status-tag ${selectedJob.approvedByCustomer ? 'status-tag--ok' : 'status-tag--warn'}`}>
                    Packet: {selectedJob.jobApprovalStatus === 'approved' ? 'Approved' : 'Pending Review'}
                  </span>
                  <button
                    type="button"
                    className="btn-editorial-outline btn-compact"
                    onClick={() => {
                      setDelegationError(null);
                      void saveCoverLetterDraft(selectedJob.id, draftCover, versionNote).then(() =>
                        refreshConsentHistory(selectedJob.id)
                      );
                    }}
                  >
                    Save New Draft Version
                  </button>
                </div>
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-on-light-muted)', margin: 0 }}>
                Saving a revised cover note creates a new unapproved draft requiring fresh accuracy confirmation. Approving this packet does not authorize human specialist delegation on its own.
              </p>
            </div>

            {/* Step 2B -> Step 3: Explicit Human Specialist Delegation Consent & Action */}
            <div
              style={{
                padding: '1.1rem',
                backgroundColor: 'var(--ivory)',
                border: '1px solid var(--hairline-light-strong)',
                display: 'grid',
                gap: '0.85rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                  Human Specialist Delegation Authorization · Consent v{DELEGATION_CONSENT_VERSION}
                </span>
                <span
                  className={`status-tag ${
                    selectedJob.specialistDelegationConsent === 'withdrawn'
                      ? 'status-tag--warn'
                      : selectedJob.delegatedToSpecialist
                      ? 'status-tag--ok'
                      : 'status-tag--accent'
                  }`}
                >
                  {selectedJob.specialistDelegationStatus === 'admin_override'
                    ? 'Admin Override'
                    : selectedJob.specialistDelegationStatus === 'legacy_unverified'
                    ? 'Legacy Unverified'
                    : selectedJob.specialistDelegationConsent === 'withdrawn'
                    ? 'Consent Withdrawn'
                    : selectedJob.delegatedToSpecialist
                    ? 'Delegated'
                    : 'Not Delegated'}
                </span>
              </div>

              {delegationError && (
                <div
                  role="alert"
                  style={{
                    padding: '0.75rem 0.9rem',
                    border: '1px solid var(--status-err)',
                    color: 'var(--status-err)',
                    fontSize: '0.86rem',
                    display: 'flex',
                    gap: '0.5rem',
                    alignItems: 'flex-start',
                  }}
                >
                  <ShieldAlert size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>{delegationError}</span>
                </div>
              )}

              {delegationSuccessMsg && selectedJob.delegatedToSpecialist && (
                <div
                  role="status"
                  style={{
                    padding: '0.75rem 0.9rem',
                    border: '1px solid var(--status-ok)',
                    color: 'var(--status-ok)',
                    fontSize: '0.86rem',
                  }}
                >
                  {delegationSuccessMsg}
                </div>
              )}

              {selectedJob.delegatedToSpecialist ? (
                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                    <span className="status-tag status-tag--ok">
                      <Check size={13} aria-hidden="true" />
                      <span>
                        {selectedJob.specialistDelegationStatus === 'admin_override'
                          ? 'Assigned via Administrator Override'
                          : selectedJob.specialistDelegationStatus === 'legacy_unverified'
                          ? 'Legacy Delegation Record (Unverified Consent)'
                          : 'Delegated to Specialist Desk'}
                      </span>
                    </span>
                    {onSwitchToSpecialist && (
                      <button
                        type="button"
                        className="btn-editorial-outline btn-compact"
                        onClick={onSwitchToSpecialist}
                      >
                        <span>Inspect on Specialist Desk</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    )}
                    {selectedJob.status !== 'Applied' &&
                      selectedJob.specialistDelegationConsent !== 'withdrawn' && (
                        <button
                          type="button"
                          className="btn-editorial-outline btn-compact"
                          disabled={consentActionLoading}
                          onClick={() => {
                            void handleWithdrawConsent();
                          }}
                        >
                          Withdraw Delegation Consent
                        </button>
                      )}
                  </div>
                </div>
              ) : selectedJob.specialistDelegationConsent === 'withdrawn' ? (
                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)', margin: 0 }}>
                    You withdrew human specialist delegation consent on{' '}
                    {selectedJob.consentWithdrawnAt?.slice(0, 10) || 'this record'}. New delegation attempts are blocked until you explicitly re-authorize delegation eligibility.
                  </p>
                  <div>
                    <button
                      type="button"
                      className="btn-editorial-outline btn-compact"
                      disabled={consentActionLoading}
                      onClick={() => {
                        void handleRestoreConsentEligibility();
                      }}
                    >
                      {consentActionLoading ? 'Updating...' : 'Re-authorize Delegation Eligibility'}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: '0.85rem' }}>
                  <label style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', cursor: 'pointer' }}>
                    <input
                      id={`consent-delegate-${selectedJob.id}`}
                      type="checkbox"
                      checked={delegationConsentChecked}
                      onChange={(e) => {
                        setDelegationConsentChecked(e.target.checked);
                        if (delegationError) setDelegationError(null);
                      }}
                      style={{ width: '18px', height: '18px', marginTop: '2px', accentColor: '#17120F' }}
                    />
                    <span style={{ fontSize: '0.85rem', lineHeight: 1.45 }}>
                      {DELEGATION_CONSENT_STATEMENT}
                    </span>
                  </label>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn-editorial"
                      disabled={delegating}
                      aria-busy={delegating}
                      onClick={() => {
                        void handleDelegateSubmit();
                      }}
                    >
                      <Send size={15} aria-hidden="true" />
                      <span>
                        {delegating
                          ? 'Submitting Verified Delegation...'
                          : 'Delegate Application to Human Specialist'}
                      </span>
                    </button>

                    <button
                      type="button"
                      className="btn-editorial-outline btn-compact"
                      disabled={consentActionLoading || delegating}
                      onClick={() => {
                        void handleWithdrawConsent();
                      }}
                    >
                      Withdraw Consent
                    </button>
                  </div>
                </div>
              )}

              {consentEvents.length > 0 && (
                <details style={{ marginTop: '0.35rem', fontSize: '0.8rem' }}>
                  <summary style={{ cursor: 'pointer', color: 'var(--bronze-ink)', fontWeight: 500 }}>
                    Approval &amp; Consent Audit Trail ({consentEvents.length})
                  </summary>
                  <ul
                    style={{
                      listStyle: 'none',
                      padding: '0.65rem 0 0',
                      margin: 0,
                      display: 'grid',
                      gap: '0.45rem',
                    }}
                  >
                    {consentEvents.slice(0, 6).map((ev) => (
                      <li
                        key={ev.id}
                        style={{
                          padding: '0.45rem 0.65rem',
                          border: '1px solid var(--hairline-light)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>
                          <strong>{ev.eventType}</strong> ({ev.consentStatus})
                        </span>
                        <span style={{ color: 'var(--text-on-light-muted)' }}>
                          {ev.createdAt.slice(0, 19).replace('T', ' ')} UTC
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {jobSubmissions.length > 0 && (
                <div
                  style={{
                    marginTop: '0.5rem',
                    padding: '0.9rem',
                    border: '1px solid var(--hairline-light-strong)',
                    backgroundColor: 'var(--ivory)',
                    display: 'grid',
                    gap: '0.6rem',
                  }}
                >
                  <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                    Specialist Submissions &amp; Delivery History ({jobSubmissions.length})
                  </div>
                  {subReviewError && (
                    <div style={{ color: 'var(--status-err)', fontSize: '0.84rem' }}>
                      {subReviewError}
                    </div>
                  )}
                  {jobSubmissions.map((sub) => (
                    <div
                      key={sub.id}
                      style={{
                        padding: '0.65rem 0.8rem',
                        border: '1px solid var(--hairline-light)',
                        fontSize: '0.84rem',
                        display: 'grid',
                        gap: '0.25rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <strong>
                          Revision #{sub.revisionNumber} · Portal Ref: {sub.portalReference}
                        </strong>
                        <span className="status-tag status-tag--accent">{sub.status}</span>
                      </div>
                      <div style={{ color: 'var(--text-on-light-muted)' }}>
                        {sub.specialistName} · {sub.submittedContent} · {sub.createdAt.slice(0, 16)}
                      </div>
                      {sub.attachmentName && (
                        <div style={{ color: 'var(--bronze-ink)' }}>
                          Attachment: {sub.attachmentName} (SHA-256: {sub.attachmentSha256?.slice(0, 16)}…)
                        </div>
                      )}
                      {sub.reviewNotes && (
                        <div style={{ fontSize: '0.8rem' }}>
                          Review note: {sub.reviewNotes}
                        </div>
                      )}
                    </div>
                  ))}
                  {jobSubmissions[0]?.status === 'Submitted' && (
                    <div style={{ display: 'grid', gap: '0.5rem' }}>
                      <input
                        type="text"
                        aria-label="Delivery review or revision feedback"
                        className="field-control"
                        placeholder="Optional delivery confirmation or required revision notes…"
                        value={subReviewNote}
                        onChange={(e) => setSubReviewNote(e.target.value)}
                      />
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-editorial btn-compact"
                          disabled={subReviewBusy}
                          onClick={async () => {
                            setSubReviewError(null);
                            setSubReviewBusy(true);
                            try {
                              await reviewJobSubmission(selectedJob.id, 'approve', subReviewNote);
                              setSubReviewNote('');
                              await refreshConsentHistory(selectedJob.id);
                            } catch (err) {
                              setSubReviewError(
                                err instanceof ApiError ? err.message : 'Unable to approve delivery.'
                              );
                            } finally {
                              setSubReviewBusy(false);
                            }
                          }}
                        >
                          Approve Delivery
                        </button>
                        <button
                          type="button"
                          className="btn-outline btn-compact"
                          disabled={subReviewBusy}
                          onClick={async () => {
                            setSubReviewError(null);
                            setSubReviewBusy(true);
                            try {
                              await reviewJobSubmission(
                                selectedJob.id,
                                'request_revision',
                                subReviewNote
                              );
                              setSubReviewNote('');
                              await refreshConsentHistory(selectedJob.id);
                            } catch (err) {
                              setSubReviewError(
                                err instanceof ApiError
                                  ? err.message
                                  : 'Unable to request revision.'
                              );
                            } finally {
                              setSubReviewBusy(false);
                            }
                          }}
                        >
                          Request Revision
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      {/* 05 · Job Application Tracker (Responsive Container-Query Table) */}
      <section aria-labelledby="tracker-table-heading">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '1rem',
            marginBlockEnd: '1rem',
          }}
        >
          <div>
            <h2 id="tracker-table-heading" className="display-sub">
              Active Pipeline ({filteredJobs.length})
            </h2>
          </div>

          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={stageFilter === 'ALL' ? 'btn-editorial btn-compact' : 'btn-editorial-outline btn-compact'}
              onClick={() => setStageFilter('ALL')}
            >
              All ({jobs.length})
            </button>
            {(['Preparing', 'Delegated', 'Applied', 'Interview'] as ApplicationStage[]).map((st) => (
              <button
                key={st}
                type="button"
                className={stageFilter === st ? 'btn-editorial btn-compact' : 'btn-editorial-outline btn-compact'}
                onClick={() => setStageFilter(st)}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="tracker-table-heading"
          className="table-wrapper"
        >
          <table className="editorial-table">
            <thead>
              <tr>
                <th scope="col">Role &amp; Employer</th>
                <th scope="col">Fit</th>
                <th scope="col">Stage</th>
                <th scope="col">Document Version</th>
                <th scope="col">Submission Evidence / Next Step</th>
                <th scope="col">Inspect</th>
              </tr>
            </thead>
            <tbody>
              {filteredJobs.map((job) => (
                <tr key={job.id}>
                  <th scope="row">
                    <div>{job.company}</div>
                    <div style={{ fontWeight: 400, fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>
                      {job.title}
                    </div>
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginTop: '0.2rem' }}>
                      {job.location}
                    </div>
                  </th>
                  <td data-label="Fit">
                    {job.fitScore === null || job.fitBand === 'Insufficient Evidence' ? (
                      <span className="status-tag status-tag--warn">No Score</span>
                    ) : job.matchStale || job.matchVersion === 'legacy-unverified' ? (
                      <span className="status-tag status-tag--warn">
                        {job.fitScore}% · Stale
                      </span>
                    ) : (
                      <span className="status-tag status-tag--accent">{job.fitScore}%</span>
                    )}
                  </td>
                  <td data-label="Stage">
                    <label htmlFor={`stage-${job.id}`} className="visually-hidden">
                      Application stage for {job.company}
                    </label>
                    <select
                      id={`stage-${job.id}`}
                      className="field-control"
                      style={{ minBlockSize: '40px', padding: '0.35rem 0.65rem', fontSize: '0.86rem' }}
                      value={job.status}
                      onChange={(e) => updateJobStage(job.id, e.target.value as ApplicationStage)}
                    >
                      {STAGES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td data-label="Version">
                    <div style={{ fontSize: '0.86rem' }}>{job.activeResumeVersion}</div>
                    <span className={`status-tag ${job.approvedByCustomer ? 'status-tag--ok' : 'status-tag--warn'}`}>
                      {job.approvedByCustomer ? 'Approved' : 'Needs Review'}
                    </span>
                  </td>
                  <td data-label="Evidence">
                    {job.submissionEvidence ? (
                      <div style={{ fontSize: '0.84rem' }}>
                        <strong style={{ color: 'var(--status-ok)' }}>
                          Ref: {job.submissionEvidence.portalReference}
                        </strong>
                        <div style={{ color: 'var(--text-on-light-muted)' }}>
                          {job.submissionEvidence.submittedAt} · {job.submissionEvidence.specialistName}
                        </div>
                      </div>
                    ) : (
                      <span style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
                        {job.nextAction}
                      </span>
                    )}
                  </td>
                  <td data-label="Inspect">
                    <button
                      type="button"
                      className={
                        selectedJob?.id === job.id
                          ? 'btn-editorial btn-compact'
                          : 'btn-editorial-outline btn-compact'
                      }
                      onClick={() => selectJob(job.id)}
                    >
                      {selectedJob?.id === job.id ? 'Editing' : 'Tailor & Review'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
