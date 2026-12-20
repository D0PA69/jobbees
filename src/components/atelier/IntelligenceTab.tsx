import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, RefreshCw, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useJobbees } from '../../context/JobbeesContext';
import { ApiError } from '../../utils/apiClient';
import { StructuredResumeReview } from './StructuredResumeReview';

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export function IntelligenceTab() {
  const {
    profile,
    updateProfile,
    uploadResume,
    retryResumeExtraction,
    saveStructuredResume,
    downloadResumeFile,
    deleteResume,
    toggleFactVerified,
    updateFactDetail,
    toggleMilestone,
    applyLinkedInRec,
    announceStatus,
  } = useJobbees();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editingFactId, setEditingFactId] = useState<string | null>(null);
  const [editingDetail, setEditingDetail] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [headline, setHeadline] = useState(profile?.headline ?? '');
  const [years, setYears] = useState(
    profile?.yearsExperience !== null && profile?.yearsExperience !== undefined
      ? String(profile.yearsExperience)
      : ''
  );
  const [targetRoles, setTargetRoles] = useState((profile?.targetRoles ?? []).join(', '));
  const [locations, setLocations] = useState((profile?.preferredLocations ?? []).join(', '));
  const [compFloor, setCompFloor] = useState(profile?.compensationFloor ?? '');
  const [summary, setSummary] = useState(profile?.summary ?? '');

  useEffect(() => {
    if (!profile) return;
    setHeadline(profile.headline);
    setYears(
      profile.yearsExperience !== null && profile.yearsExperience !== undefined
        ? String(profile.yearsExperience)
        : ''
    );
    setTargetRoles(profile.targetRoles.join(', '));
    setLocations(profile.preferredLocations.join(', '));
    setCompFloor(profile.compensationFloor);
    setSummary(profile.summary);
  }, [profile]);

  if (!profile) {
    return (
      <div className="folio-panel">
        <p style={{ color: 'var(--text-on-light-muted)' }}>
          Loading your server-verified Career Intelligence dossier...
        </p>
      </div>
    );
  }

  const handleProfileSave = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedYears =
      years.trim() === ''
        ? null
        : Number.isFinite(Number.parseFloat(years))
        ? Number.parseFloat(years)
        : null;
    void updateProfile({
      headline,
      yearsExperience: parsedYears,
      targetRoles: targetRoles
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      preferredLocations: locations
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      compensationFloor: compFloor,
      summary,
    });
  };

  const processFile = async (file: File) => {
    if (uploading) return;
    setUploadError(null);

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.pdf') && !lower.endsWith('.txt') && !lower.endsWith('.md')) {
      setUploadError('Unsupported file format. Please upload an authentic .pdf, .txt, or .md resume.');
      return;
    }
    if (file.size === 0) {
      setUploadError('Selected file is empty (0 bytes).');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError('File exceeds the 8 MB upload limit.');
      return;
    }

    setUploading(true);
    try {
      await uploadResume(file);
    } catch (err) {
      setUploadError(
        err instanceof ApiError
          ? err.message
          : 'Unable to parse uploaded resume. Ensure the PDF contains valid content and retry.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleRetryExtraction = async () => {
    if (uploading) return;
    setUploadError(null);
    setUploading(true);
    try {
      await retryResumeExtraction();
    } catch (err) {
      setUploadError(
        err instanceof ApiError ? err.message : 'Unable to retry extraction for stored file.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) await processFile(file);
  };

  const copyLinkedIn = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      announceStatus('Copied recommended LinkedIn copy to clipboard.');
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      announceStatus('Clipboard permission blocked; select text directly to copy.');
    }
  };

  return (
    <div style={{ display: 'grid', gap: '2.5rem' }}>
      <div className="studio-split">
        {/* 02 · Career Profile */}
        <section className="folio-panel" aria-labelledby="career-profile-heading">
          <h2 id="career-profile-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
            Confirmed Positioning &amp; Boundaries
          </h2>

          <form onSubmit={handleProfileSave}>
            <div className="field-group">
              <label htmlFor="prof-headline" className="field-label">
                Professional Headline
              </label>
              <input
                id="prof-headline"
                type="text"
                className="field-control"
                value={headline}
                placeholder="e.g. Senior Backend Engineer"
                onChange={(e) => setHeadline(e.target.value)}
              />
            </div>

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="prof-years" className="field-label">
                  Years Experience
                </label>
                <input
                  id="prof-years"
                  type="text"
                  inputMode="decimal"
                  className="field-control"
                  value={years}
                  onChange={(e) => setYears(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label htmlFor="prof-comp" className="field-label">
                  Compensation Floor
                </label>
                <input
                  id="prof-comp"
                  type="text"
                  className="field-control"
                  value={compFloor}
                  onChange={(e) => setCompFloor(e.target.value)}
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="prof-roles" className="field-label">
                Target Roles (comma separated)
              </label>
              <input
                id="prof-roles"
                type="text"
                className="field-control"
                value={targetRoles}
                onChange={(e) => setTargetRoles(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="prof-locs" className="field-label">
                Preferred Hubs &amp; Locations
              </label>
              <input
                id="prof-locs"
                type="text"
                className="field-control"
                value={locations}
                onChange={(e) => setLocations(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="prof-summary" className="field-label">
                Confirmed Summary
              </label>
              <textarea
                id="prof-summary"
                className="field-control"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>

            <button type="submit" className="btn-editorial">
              Save Career Profile
            </button>
          </form>
        </section>

        {/* 03 · Resume Upload & Vault Control */}
        <section className="folio-panel-sand" aria-labelledby="resume-upload-heading">
          <h2 id="resume-upload-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
            Resume Upload &amp; Erasure Control
          </h2>

          {profile.resumeFileName ? (
            <div
              style={{
                padding: '1.15rem',
                backgroundColor: 'var(--ivory)',
                border: '1px solid var(--hairline-light-strong)',
                marginBlockEnd: '1.25rem',
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr)',
                gap: '0.75rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', minWidth: 0 }}>
                <div style={{ minWidth: 0, maxWidth: '100%' }}>
                  <div style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{profile.resumeFileName}</div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-on-light-muted)' }}>
                    Uploaded {profile.resumeUploadedAt} · {profile.resumeSizeLabel}
                  </div>
                </div>
                <span className={`status-tag ${profile.resumeStatus === 'customer_verified' ? 'status-tag--ok' : profile.ocrRequired || profile.resumeStatus === 'failed' ? 'status-tag--warn' : 'status-tag--accent'}`}>
                  {profile.resumeStatus.replace(/_/g, ' ')}
                </span>
              </div>

              <div style={{ fontSize: '0.8rem', color: 'var(--text-on-light-muted)' }}>
                Document classification: {profile.structuredResume.diagnostics.documentType} ·{' '}
                {profile.structuredResume.diagnostics.pageCount} page(s)
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-editorial-outline btn-compact"
                  onClick={() => {
                    void downloadResumeFile();
                  }}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>Download Original</span>
                </button>
                {(profile.resumeStatus === 'failed' || profile.ocrRequired) && (
                  <button
                    type="button"
                    className="btn-editorial-outline btn-compact"
                    disabled={uploading}
                    onClick={() => {
                      void handleRetryExtraction();
                    }}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>Retry Extraction</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-editorial-outline btn-compact"
                  onClick={() => {
                    void deleteResume();
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>Delete File</span>
                </button>
              </div>
            </div>
          ) : (
            <p className="body-copy" style={{ marginBlockEnd: '1rem', fontSize: '0.92rem' }}>
              No resume currently stored in your private vault. Upload a `.pdf`, `.txt`, or `.md`
              document below for genuine server-side text extraction.
            </p>
          )}

          {uploadError && (
            <div
              role="alert"
              style={{
                padding: '0.85rem 1rem',
                border: '1px solid var(--status-err)',
                color: 'var(--status-err)',
                marginBlockEnd: '1rem',
                fontSize: '0.86rem',
                display: 'flex',
                gap: '0.5rem',
                alignItems: 'flex-start',
              }}
            >
              <ShieldAlert size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>{uploadError}</span>
            </div>
          )}

          {profile.ocrRequired && (
            <div
              role="alert"
              style={{
                padding: '0.85rem 1rem',
                border: '1px solid var(--status-warn)',
                backgroundColor: 'var(--ivory)',
                marginBlockEnd: '1rem',
                fontSize: '0.86rem',
              }}
            >
              <strong>OCR Required:</strong> This PDF appears image-only without selectable embedded text. Upload a text-based PDF exported from your word processor or enter your verified resume details manually below.
            </div>
          )}

          {profile.resumeWarnings.length > 0 && (
            <ul style={{ margin: '0 0 1rem', paddingInlineStart: '1.2rem', fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
              {profile.resumeWarnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}

          <div
            className={`dropzone-editorial ${isDragging ? 'is-dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <Upload size={22} aria-hidden="true" />
            <div style={{ fontWeight: 500 }}>
              {uploading ? 'Uploading & parsing PDF content...' : 'Drop resume file here (.pdf, .txt, .md)'}
            </div>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)', maxWidth: '42ch' }}>
              Files are validated by actual signature and stored privately. Only real document content is extracted; nothing is fabricated.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md"
              className="visually-hidden"
              id="resume-file-input"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) await processFile(file);
              }}
            />
            <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="btn-editorial btn-compact"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? 'Processing Document...' : 'Select Resume File'}
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* 04 · AI Resume Analysis (Confirmed Facts vs AI Suggestions) */}
      <section className="folio-panel" aria-labelledby="ai-analysis-heading">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            flexWrap: 'wrap',
            gap: '1rem',
            marginBlockEnd: '1.25rem',
          }}
        >
          <div>
            <h2 id="ai-analysis-heading" className="display-sub">
              Verify Extracted Career Facts
            </h2>
          </div>
          <span style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
            Unverified AI suggestions are quarantined from final tailored resumes until you confirm them.
          </span>
        </div>

        <div className="ledger-list">
          {profile.extractedFacts.length === 0 && (
            <p style={{ fontSize: '0.9rem', color: 'var(--text-on-light-muted)' }}>
              No extracted resume entries available yet. Upload a text-based PDF resume or enter verified details below.
            </p>
          )}
          {profile.extractedFacts.map((fact) => {
            const isEditing = editingFactId === fact.id;
            return (
              <div key={fact.id} className="ledger-row">
                <div>
                  <span className="mono-index" style={{ color: 'var(--bronze-ink)', display: 'block', marginBlockEnd: '0.25rem' }}>
                    {fact.category}{fact.pageNumber ? ` · Page ${fact.pageNumber}` : ''}{fact.method ? ` · ${fact.method}` : ''}
                  </span>
                  <strong style={{ display: 'block', marginBlockEnd: '0.3rem' }}>{fact.label}</strong>
                  <span className={`status-tag ${fact.verified ? 'status-tag--ok' : 'status-tag--warn'}`}>
                    {fact.source === 'confirmed' && fact.verified
                      ? 'Confirmed by You'
                      : fact.source === 'legacy-unverified'
                      ? 'Legacy Unverified — Review'
                      : fact.source === 'extracted'
                      ? 'Extracted — Review & Confirm'
                      : 'AI Suggestion — Verify'}
                  </span>
                </div>

                <div style={{ display: 'grid', gap: '0.65rem' }}>
                  {isEditing ? (
                    <>
                      <label htmlFor={`edit-${fact.id}`} className="visually-hidden">
                        Edit detail for {fact.label}
                      </label>
                      <textarea
                        id={`edit-${fact.id}`}
                        className="field-control"
                        value={editingDetail}
                        onChange={(e) => setEditingDetail(e.target.value)}
                      />
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <button
                          type="button"
                          className="btn-editorial btn-compact"
                          onClick={() => {
                            updateFactDetail(fact.id, editingDetail);
                            setEditingFactId(null);
                          }}
                        >
                          Save &amp; Confirm
                        </button>
                        <button
                          type="button"
                          className="btn-editorial-outline btn-compact"
                          onClick={() => setEditingFactId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p style={{ fontSize: '0.92rem', color: 'var(--text-on-light-muted)' }}>
                        {fact.detail}
                      </p>
                      {fact.sourceSnippet && (
                        <p style={{ fontSize: '0.78rem', color: 'var(--bronze-ink)', margin: 0 }}>
                          Source snippet: “{fact.sourceSnippet}”
                        </p>
                      )}
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-editorial-outline btn-compact"
                          onClick={() => toggleFactVerified(fact.id)}
                        >
                          <Check size={14} aria-hidden="true" />
                          <span>{fact.verified ? 'Mark Draft' : 'Confirm Accuracy'}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-editorial-outline btn-compact"
                          onClick={() => {
                            setEditingFactId(fact.id);
                            setEditingDetail(fact.detail);
                          }}
                        >
                          Edit Line
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <StructuredResumeReview
        structured={profile.structuredResume}
        resumeStatus={profile.resumeStatus}
        onSaveStructured={saveStructuredResume}
      />

      <div className="studio-split">
        {/* 12 · Skill-Gap Analysis */}
        <section className="folio-panel" aria-labelledby="skill-gap-heading">
          <h2 id="skill-gap-heading" className="display-sub" style={{ marginBlockEnd: '1.15rem' }}>
            Target Seniority Evidence Matrix
          </h2>
          <div style={{ display: 'grid', gap: '1rem' }}>
            {profile.skillGaps.map((gap) => (
              <div
                key={gap.id}
                style={{
                  padding: '1rem',
                  border: '1px solid var(--hairline-light)',
                  backgroundColor: 'var(--ivory)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    marginBlockEnd: '0.4rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <strong>{gap.skill}</strong>
                  <span
                    className={`status-tag ${
                      gap.status === 'Confirmed'
                        ? 'status-tag--ok'
                        : gap.status === 'Partial Evidence'
                        ? 'status-tag--accent'
                        : 'status-tag--warn'
                    }`}
                  >
                    {gap.status}
                  </span>
                </div>
                <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.35rem' }}>
                  For: {gap.targetRole}
                </div>
                <p style={{ fontSize: '0.88rem', color: 'var(--text-on-light-muted)' }}>
                  {gap.recommendation}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* 11 · Career Roadmap */}
        <section className="folio-panel" aria-labelledby="roadmap-heading">
          <h2 id="roadmap-heading" className="display-sub" style={{ marginBlockEnd: '1.15rem' }}>
            Phased Transition Trajectory
          </h2>
          <div style={{ display: 'grid', gap: '1rem' }}>
            {profile.roadmap.map((step) => (
              <label
                key={step.id}
                style={{
                  display: 'flex',
                  gap: '0.85rem',
                  alignItems: 'flex-start',
                  padding: '1rem',
                  border: '1px solid var(--hairline-light)',
                  backgroundColor: step.completed ? 'rgba(30, 91, 56, 0.06)' : 'var(--ivory)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={step.completed}
                  onChange={() => toggleMilestone(step.id)}
                  style={{ width: '18px', height: '18px', marginTop: '3px', accentColor: '#17120F' }}
                />
                <div>
                  <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                    {step.horizon}
                  </span>
                  <div style={{ fontWeight: 500, marginBlock: '0.2rem' }}>{step.title}</div>
                  <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>
                    {step.focus}
                  </p>
                </div>
              </label>
            ))}
          </div>
        </section>
      </div>

      {/* 10 · LinkedIn Profile Recommendations */}
      <section className="folio-panel-sand" aria-labelledby="linkedin-heading">
        <h2 id="linkedin-heading" className="display-sub" style={{ marginBlockEnd: '1.25rem' }}>
          Recruiter Discovery Calibration
        </h2>

        <div style={{ display: 'grid', gap: '1rem' }}>
          {profile.linkedinRecommendations.map((rec) => (
            <div
              key={rec.id}
              style={{
                padding: '1.25rem',
                backgroundColor: 'var(--ivory)',
                border: '1px solid var(--hairline-light)',
                display: 'grid',
                gap: '0.75rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                  Section: {rec.section}
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn-editorial-outline btn-compact"
                    onClick={() => copyLinkedIn(rec.id, rec.recommendedCopy)}
                  >
                    <Copy size={13} aria-hidden="true" />
                    <span>{copiedId === rec.id ? 'Copied' : 'Copy Copy'}</span>
                  </button>
                  <button
                    type="button"
                    className={rec.applied ? 'btn-editorial btn-compact' : 'btn-editorial-outline btn-compact'}
                    onClick={() => applyLinkedInRec(rec.id)}
                  >
                    {rec.applied ? 'Applied on LinkedIn' : 'Mark Applied'}
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '1rem' }}>
                <div>
                  <div className="mono-index" style={{ color: 'var(--text-on-light-muted)', marginBlockEnd: '0.25rem' }}>
                    Previous Draft
                  </div>
                  <p style={{ fontSize: '0.88rem', opacity: 0.72 }}>{rec.currentCopy}</p>
                </div>
                <div>
                  <div className="mono-index" style={{ color: 'var(--status-ok)', marginBlockEnd: '0.25rem' }}>
                    Recommended Upgrade
                  </div>
                  <p style={{ fontSize: '0.92rem', fontWeight: 500 }}>{rec.recommendedCopy}</p>
                </div>
              </div>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-on-light-muted)' }}>
                <strong>Rationale:</strong> {rec.rationale}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
