import { useEffect, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import {
  ResumeCategorizedSkills,
  ResumeCertificationItem,
  ResumeEducationItem,
  ResumeEmploymentItem,
  ResumeProcessingStatus,
  ResumeProjectItem,
  StructuredResumeData,
} from '../../../shared/resume';
import { ApiError } from '../../utils/apiClient';

interface StructuredResumeReviewProps {
  structured: StructuredResumeData;
  resumeStatus: ResumeProcessingStatus;
  onSaveStructured: (
    next: StructuredResumeData,
    markVerified: boolean
  ) => Promise<unknown>;
}

const SKILL_CATEGORIES: Array<{ key: keyof ResumeCategorizedSkills; label: string }> = [
  { key: 'technical', label: 'General Technical' },
  { key: 'languages', label: 'Programming Languages' },
  { key: 'frameworks', label: 'Frameworks & Libraries' },
  { key: 'databases', label: 'Databases & Stores' },
  { key: 'tools', label: 'Tools & Observability' },
  { key: 'platforms', label: 'Cloud & Platforms' },
  { key: 'domain', label: 'Domain Competencies' },
  { key: 'soft', label: 'Explicit Soft Skills' },
];

export function StructuredResumeReview({
  structured,
  resumeStatus,
  onSaveStructured,
}: StructuredResumeReviewProps) {
  const [draft, setDraft] = useState<StructuredResumeData>(structured);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(structured);
  }, [structured]);

  const updateSkillsField = (key: keyof ResumeCategorizedSkills, csv: string) => {
    const items = csv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setDraft((prev) => ({
      ...prev,
      skills: {
        ...prev.skills,
        [key]: items,
      },
    }));
  };

  const addEmploymentRow = () => {
    const entry: ResumeEmploymentItem = {
      id: `emp-edit-${Date.now()}`,
      employer: '',
      title: '',
      startDate: '',
      endDate: '',
      description: '',
      responsibilities: [],
      achievements: [],
      technologies: [],
      verified: false,
      customerEdited: true,
      sourcePage: null,
      sourceSnippet: null,
      method: 'customer_edited',
    };
    setDraft((prev) => ({ ...prev, employment: [...prev.employment, entry] }));
  };

  const addEducationRow = () => {
    const entry: ResumeEducationItem = {
      id: `edu-edit-${Date.now()}`,
      institution: '',
      degree: '',
      fieldOfStudy: '',
      graduationYear: '',
      details: '',
      verified: false,
      customerEdited: true,
      sourcePage: null,
      sourceSnippet: null,
      method: 'customer_edited',
    };
    setDraft((prev) => ({ ...prev, education: [...prev.education, entry] }));
  };

  const addProjectRow = () => {
    const entry: ResumeProjectItem = {
      id: `proj-edit-${Date.now()}`,
      name: '',
      description: '',
      technologies: [],
      responsibilities: [],
      achievements: [],
      link: null,
      verified: false,
      customerEdited: true,
      sourcePage: null,
      sourceSnippet: null,
      method: 'customer_edited',
    };
    setDraft((prev) => ({ ...prev, projects: [...prev.projects, entry] }));
  };

  const addCertRow = () => {
    const entry: ResumeCertificationItem = {
      id: `cert-edit-${Date.now()}`,
      name: '',
      issuer: '',
      issueDate: '',
      expirationDate: null,
      verified: false,
      customerEdited: true,
      sourcePage: null,
      sourceSnippet: null,
      method: 'customer_edited',
    };
    setDraft((prev) => ({ ...prev, certifications: [...prev.certifications, entry] }));
  };

  const handleSave = async (markVerified: boolean) => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      await onSaveStructured(draft, markVerified);
      setSaveMessage(
        markVerified
          ? 'All reviewed resume fields saved and marked Customer Verified.'
          : 'Structured resume edits saved as draft.'
      );
    } catch (err) {
      setSaveError(
        err instanceof ApiError ? err.message : 'Unable to save structured resume changes.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="folio-panel" aria-labelledby="structured-review-heading">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          gap: '1rem',
          marginBlockEnd: '1.5rem',
        }}
      >
        <div>
          <h2 id="structured-review-heading" className="display-sub">
            Structured Resume Review &amp; Correction
          </h2>
          <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)', marginTop: '0.35rem' }}>
            Only explicitly extracted document content appears below. Missing fields remain blank unless you add them.
          </p>
        </div>

        <span
          className={`status-tag ${
            resumeStatus === 'customer_verified'
              ? 'status-tag--ok'
              : resumeStatus === 'ocr_required' || resumeStatus === 'failed'
              ? 'status-tag--warn'
              : 'status-tag--accent'
          }`}
        >
          Status: {resumeStatus.replace(/_/g, ' ')}
        </span>
      </div>

      {saveError && (
        <div role="alert" style={{ padding: '0.8rem', border: '1px solid var(--status-err)', color: 'var(--status-err)', marginBlockEnd: '1rem', fontSize: '0.88rem' }}>
          {saveError}
        </div>
      )}
      {saveMessage && (
        <div role="status" style={{ padding: '0.8rem', border: '1px solid var(--status-ok)', color: 'var(--status-ok)', marginBlockEnd: '1rem', fontSize: '0.88rem' }}>
          {saveMessage}
        </div>
      )}

      <div style={{ display: 'grid', gap: '1.75rem' }}>
        {/* A. Personal & Contact */}
        <div>
          <h3 style={{ fontSize: '1rem', marginBlockEnd: '0.85rem' }}>
            Personal &amp; Contact Information
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: '0.85rem' }}>
            <div>
              <label htmlFor="sr-fullname" className="field-label">Extracted Full Name</label>
              <input
                id="sr-fullname"
                type="text"
                className="field-control"
                value={draft.personal.fullName ?? ''}
                placeholder="Not identified"
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    personal: { ...prev.personal, fullName: e.target.value || null },
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="sr-email" className="field-label">Extracted Email</label>
              <input
                id="sr-email"
                type="text"
                className="field-control"
                value={draft.personal.email ?? ''}
                placeholder="Not identified"
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    personal: { ...prev.personal, email: e.target.value || null },
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="sr-phone" className="field-label">Phone</label>
              <input
                id="sr-phone"
                type="text"
                className="field-control"
                value={draft.personal.phone ?? ''}
                placeholder="Not identified"
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    personal: { ...prev.personal, phone: e.target.value || null },
                  }))
                }
              />
            </div>
            <div>
              <label htmlFor="sr-location" className="field-label">Location</label>
              <input
                id="sr-location"
                type="text"
                className="field-control"
                value={draft.personal.location ?? ''}
                placeholder="Not identified"
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    personal: { ...prev.personal, location: e.target.value || null },
                  }))
                }
              />
            </div>
          </div>
        </div>

        {/* B. Document Explicit Summary vs AI Suggestion */}
        <div>
          <label htmlFor="sr-explicit-summary" className="field-label">
            Professional Summary Written in Uploaded Document (Original / Customer-Edited)
          </label>
          <textarea
            id="sr-explicit-summary"
            className="field-control"
            value={draft.summary.explicitSummary ?? ''}
            placeholder="No explicit professional summary section was present in this document."
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                summary: { ...prev.summary, explicitSummary: e.target.value || null },
              }))
            }
          />
          {draft.summary.aiSuggestedSummary && (
            <p style={{ fontSize: '0.82rem', color: 'var(--bronze-ink)', marginTop: '0.4rem' }}>
              AI-Suggested Draft (Unverified): {draft.summary.aiSuggestedSummary}
            </p>
          )}
        </div>

        {/* C. Categorized Skills */}
        <div>
          <h3 style={{ fontSize: '1rem', marginBlockEnd: '0.75rem' }}>
            Documented Skills (comma-separated, leave blank if absent)
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '0.85rem' }}>
            {SKILL_CATEGORIES.map(({ key, label }) => (
              <div key={key}>
                <label htmlFor={`sr-skill-${key}`} className="field-label">{label}</label>
                <input
                  id={`sr-skill-${key}`}
                  type="text"
                  className="field-control"
                  value={draft.skills[key].join(', ')}
                  placeholder="None found"
                  onChange={(e) => updateSkillsField(key, e.target.value)}
                />
              </div>
            ))}
          </div>
        </div>

        {/* D. Employment History */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBlockEnd: '0.75rem' }}>
            <h3 style={{ fontSize: '1rem', margin: 0 }}>
              Employment History ({draft.employment.length})
            </h3>
            <button type="button" className="btn-editorial-outline btn-compact" onClick={addEmploymentRow}>
              <Plus size={14} aria-hidden="true" />
              <span>Add Employment</span>
            </button>
          </div>
          {draft.employment.length === 0 ? (
            <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>
              No employment history identified in uploaded document.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: '0.85rem' }}>
              {draft.employment.map((emp, idx) => (
                <div
                  key={emp.id}
                  style={{ padding: '1rem', border: '1px solid var(--hairline-light)', backgroundColor: 'var(--ivory)', display: 'grid', gap: '0.65rem' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                      Entry {idx + 1} · Method: {emp.method}{emp.sourcePage ? ` · Page ${emp.sourcePage}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn-editorial-outline btn-compact"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          employment: prev.employment.filter((x) => x.id !== emp.id),
                        }))
                      }
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '0.65rem' }}>
                    <input
                      type="text"
                      className="field-control"
                      aria-label={`Job title for entry ${idx + 1}`}
                      value={emp.title ?? ''}
                      placeholder="Job Title"
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          employment: prev.employment.map((x) =>
                            x.id === emp.id ? { ...x, title: e.target.value || null, customerEdited: true } : x
                          ),
                        }))
                      }
                    />
                    <input
                      type="text"
                      className="field-control"
                      aria-label={`Employer for entry ${idx + 1}`}
                      value={emp.employer ?? ''}
                      placeholder="Employer"
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          employment: prev.employment.map((x) =>
                            x.id === emp.id ? { ...x, employer: e.target.value || null, customerEdited: true } : x
                          ),
                        }))
                      }
                    />
                    <input
                      type="text"
                      className="field-control"
                      aria-label={`Dates for entry ${idx + 1}`}
                      value={[emp.startDate, emp.endDate].filter(Boolean).join(' – ')}
                      placeholder="Start – End (optional)"
                      onChange={(e) => {
                        const [s, en] = e.target.value.split(/[-–]/).map((v) => v.trim());
                        setDraft((prev) => ({
                          ...prev,
                          employment: prev.employment.map((x) =>
                            x.id === emp.id
                              ? { ...x, startDate: s || null, endDate: en || null, customerEdited: true }
                              : x
                          ),
                        }));
                      }}
                    />
                  </div>
                  <textarea
                    className="field-control"
                    aria-label={`Description for entry ${idx + 1}`}
                    value={emp.description ?? ''}
                    placeholder="Verified responsibilities or accomplishments"
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        employment: prev.employment.map((x) =>
                          x.id === emp.id ? { ...x, description: e.target.value || null, customerEdited: true } : x
                        ),
                      }))
                    }
                  />
                  {emp.sourceSnippet && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-on-light-muted)' }}>
                      Source evidence: “{emp.sourceSnippet}”
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* E. Education, Projects & Certifications */}
        <div className="studio-split">
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBlockEnd: '0.65rem' }}>
              <h3 style={{ fontSize: '1rem', margin: 0 }}>Education ({draft.education.length})</h3>
              <button type="button" className="btn-editorial-outline btn-compact" onClick={addEducationRow}>
                <Plus size={14} aria-hidden="true" />
                <span>Add</span>
              </button>
            </div>
            {draft.education.length === 0 ? (
              <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>
                Education unavailable in uploaded document.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: '0.65rem' }}>
                {draft.education.map((edu, idx) => (
                  <div key={edu.id} style={{ padding: '0.85rem', border: '1px solid var(--hairline-light)', backgroundColor: 'var(--ivory)', display: 'grid', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.45rem', fontSize: '0.78rem' }}>
                      <span className="mono-index">Edu {idx + 1}{edu.sourcePage ? ` · Page ${edu.sourcePage}` : ''}</span>
                      <button
                        type="button"
                        className="btn-editorial-outline btn-compact"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            education: prev.education.filter((x) => x.id !== edu.id),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                    <input
                      type="text"
                      className="field-control"
                      value={edu.details ?? [edu.degree, edu.institution, edu.graduationYear].filter(Boolean).join(', ')}
                      placeholder="Degree, Institution, Year"
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          education: prev.education.map((x) =>
                            x.id === edu.id ? { ...x, details: e.target.value || null, customerEdited: true } : x
                          ),
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: 'grid', gap: '1.15rem' }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBlockEnd: '0.65rem' }}>
                <h3 style={{ fontSize: '1rem', margin: 0 }}>Projects ({draft.projects.length})</h3>
                <button type="button" className="btn-editorial-outline btn-compact" onClick={addProjectRow}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
              {draft.projects.length === 0 ? (
                <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>No separate projects extracted.</p>
              ) : (
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  {draft.projects.map((proj) => (
                    <div key={proj.id} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                      <input
                        type="text"
                        className="field-control"
                        style={{ flex: '1 1 180px', minWidth: 0 }}
                        value={proj.description ?? proj.name ?? ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            projects: prev.projects.map((x) =>
                              x.id === proj.id ? { ...x, description: e.target.value || null } : x
                            ),
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="btn-editorial-outline btn-compact"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            projects: prev.projects.filter((x) => x.id !== proj.id),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBlockEnd: '0.65rem' }}>
                <h3 style={{ fontSize: '1rem', margin: 0 }}>Certifications ({draft.certifications.length})</h3>
                <button type="button" className="btn-editorial-outline btn-compact" onClick={addCertRow}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
              {draft.certifications.length === 0 ? (
                <p style={{ fontSize: '0.86rem', color: 'var(--text-on-light-muted)' }}>No certifications extracted.</p>
              ) : (
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  {draft.certifications.map((cert) => (
                    <div key={cert.id} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                      <input
                        type="text"
                        className="field-control"
                        style={{ flex: '1 1 180px', minWidth: 0 }}
                        value={cert.name ?? ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            certifications: prev.certifications.map((x) =>
                              x.id === cert.id ? { ...x, name: e.target.value || null } : x
                            ),
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="btn-editorial-outline btn-compact"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            certifications: prev.certifications.filter((x) => x.id !== cert.id),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Save Actions */}
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className="btn-editorial"
            disabled={saving}
            onClick={() => {
              void handleSave(true);
            }}
          >
            <Check size={15} aria-hidden="true" />
            <span>{saving ? 'Saving Verified Profile...' : 'Save & Confirm Verified Resume Data'}</span>
          </button>
          <button
            type="button"
            className="btn-editorial-outline btn-compact"
            disabled={saving}
            onClick={() => {
              void handleSave(false);
            }}
          >
            Save Draft Corrections
          </button>
        </div>

        {/* Source Provenance Ledger */}
        {draft.provenance.length > 0 && (
          <details style={{ fontSize: '0.82rem' }}>
            <summary style={{ cursor: 'pointer', color: 'var(--bronze-ink)', fontWeight: 500 }}>
              Source Traceability &amp; Page Provenance ({draft.provenance.length} recorded links)
            </summary>
            <ul style={{ listStyle: 'none', padding: '0.65rem 0 0', margin: 0, display: 'grid', gap: '0.45rem' }}>
              {draft.provenance.slice(0, 20).map((prov, idx) => (
                <li
                  key={`${prov.field}-${idx}`}
                  style={{ padding: '0.5rem 0.7rem', border: '1px solid var(--hairline-light)', backgroundColor: 'var(--ivory)' }}
                >
                  <div>
                    <strong>{prov.field}</strong> = {prov.valuePreview} ·{' '}
                    <span className="mono-index">
                      {prov.method}
                      {prov.pageNumber ? ` · Page ${prov.pageNumber}` : ''}
                    </span>
                  </div>
                  {prov.sourceSnippet && (
                    <div style={{ color: 'var(--text-on-light-muted)', marginTop: '0.2rem' }}>
                      “{prov.sourceSnippet}”
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
