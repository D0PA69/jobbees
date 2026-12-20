import { useEffect, useState } from 'react';
import { Play, RotateCcw, Square } from 'lucide-react';
import { useJobbees } from '../../context/JobbeesContext';

export function InterviewTab() {
  const { jobs, interviews, addInterviewQuestion, submitInterviewPractice } = useJobbees();
  const [selectedJobId, setSelectedJobId] = useState(jobs[0]?.id || '');
  const [questionType, setQuestionType] = useState<'STAR Behavioral' | 'System & Technical'>(
    'STAR Behavioral'
  );
  const [activeSessionId, setActiveSessionId] = useState(interviews[0]?.id || '');

  const activeSession =
    interviews.find((s) => s.id === activeSessionId) || interviews[0];

  const [answerDraft, setAnswerDraft] = useState(activeSession?.answerDraft || '');
  const [seconds, setSeconds] = useState(activeSession?.practicedSeconds || 0);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!selectedJobId && jobs[0]?.id) {
      setSelectedJobId(jobs[0].id);
    }
  }, [jobs, selectedJobId]);

  useEffect(() => {
    if (interviews.length === 0) {
      setActiveSessionId('');
      setAnswerDraft('');
      setSeconds(0);
      return;
    }
    const found = interviews.find((s) => s.id === activeSessionId) ?? interviews[0];
    if (found.id !== activeSessionId) {
      setActiveSessionId(found.id);
      setAnswerDraft(found.answerDraft);
      setSeconds(found.practicedSeconds);
    }
  }, [interviews, activeSessionId]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const handleSelectSession = (id: string) => {
    setActiveSessionId(id);
    const found = interviews.find((s) => s.id === id);
    if (found) {
      setAnswerDraft(found.answerDraft);
      setSeconds(found.practicedSeconds);
      setRunning(false);
    }
  };

  const formatDuration = (s: number) => {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  return (
    <div style={{ display: 'grid', gap: '2rem' }}>
      {/* Generate Role-Specific Prompt Bar */}
      <section className="folio-panel-sand" aria-labelledby="interview-gen-heading">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            gap: '1rem',
          }}
        >
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <h2 id="interview-gen-heading" className="display-sub">
              Role-Calibrated STAR &amp; Technical Drills
            </h2>
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.65rem',
              alignItems: 'flex-end',
              maxWidth: '100%',
              minWidth: 0,
              flex: '1 1 280px',
            }}
          >
            <div style={{ flex: '1 1 210px', minWidth: 0, maxWidth: '100%' }}>
              <label htmlFor="int-job-select" className="field-label" style={{ display: 'block', marginBlockEnd: '0.3rem' }}>
                Target Role
              </label>
              <select
                id="int-job-select"
                className="field-control"
                style={{ minBlockSize: '44px' }}
                value={selectedJobId}
                onChange={(e) => setSelectedJobId(e.target.value)}
              >
                {jobs.length === 0 ? (
                  <option value="">No tracked jobs yet — add one in Pipeline</option>
                ) : (
                  jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.company} — {j.title}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div style={{ flex: '0 1 180px', minWidth: 0, maxWidth: '100%' }}>
              <label htmlFor="int-type-select" className="field-label" style={{ display: 'block', marginBlockEnd: '0.3rem' }}>
                Practice Mode
              </label>
              <select
                id="int-type-select"
                className="field-control"
                style={{ minBlockSize: '44px' }}
                value={questionType}
                onChange={(e) =>
                  setQuestionType(e.target.value as 'STAR Behavioral' | 'System & Technical')
                }
              >
                <option value="STAR Behavioral">STAR Behavioral</option>
                <option value="System & Technical">System &amp; Technical</option>
              </select>
            </div>

            <button
              type="button"
              className="btn-editorial"
              disabled={!selectedJobId}
              onClick={() => {
                if (selectedJobId) void addInterviewQuestion(selectedJobId, questionType);
              }}
            >
              Generate Role Question
            </button>
          </div>
        </div>
      </section>

      <div className="studio-split">
        {/* Session Selector List */}
        <div className="folio-panel" style={{ display: 'grid', gap: '0.85rem' }}>
          <h3 style={{ fontSize: '1.05rem' }}>Practice Queue ({interviews.length})</h3>
          {interviews.length === 0 && (
            <p style={{ fontSize: '0.88rem', color: 'var(--text-on-light-muted)' }}>
              Add a job opportunity first and generate a calibrated STAR or technical question above.
            </p>
          )}
          {interviews.map((sess) => (
            <button
              key={sess.id}
              type="button"
              onClick={() => handleSelectSession(sess.id)}
              style={{
                textAlign: 'start',
                padding: '1rem',
                border: '1px solid var(--hairline-light-strong)',
                backgroundColor:
                  activeSession?.id === sess.id ? 'var(--espresso)' : 'var(--ivory)',
                color: activeSession?.id === sess.id ? 'var(--ivory)' : 'var(--espresso)',
                cursor: 'pointer',
                display: 'grid',
                gap: '0.35rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span className="mono-index" style={{ color: 'var(--bronze)' }}>
                  {sess.company} · {sess.questionType}
                </span>
                {sess.rubric && (
                  <span className="mono-index">
                    {sess.rubric.clarity}/{sess.rubric.relevance}/{sess.rubric.completeness}
                  </span>
                )}
              </div>
              <div style={{ fontSize: '0.9rem', fontWeight: 500 }}>{sess.prompt}</div>
            </button>
          ))}
        </div>

        {/* Active Rehearsal Stage & Rubric */}
        {activeSession && (
          <div className="folio-panel" style={{ display: 'grid', gap: '1.25rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <span style={{ fontSize: '0.84rem', color: 'var(--bronze-ink)' }}>{activeSession.company} · {activeSession.questionType}</span>
                <h3 style={{ fontSize: '1.18rem', marginTop: '0.2rem' }}>{activeSession.roleTitle}</h3>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="mono-index" style={{ fontSize: '1rem', paddingInlineEnd: '0.5rem' }}>
                  {formatDuration(seconds)}
                </span>
                <button
                  type="button"
                  className="btn-editorial-outline btn-compact"
                  onClick={() => setRunning((r) => !r)}
                >
                  {running ? <Square size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                  <span>{running ? 'Pause' : 'Timer'}</span>
                </button>
                <button
                  type="button"
                  className="btn-editorial-outline btn-compact"
                  aria-label="Reset practice timer"
                  onClick={() => {
                    setRunning(false);
                    setSeconds(0);
                  }}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                </button>
              </div>
            </div>

            <blockquote
              style={{
                margin: 0,
                padding: '1rem 1.25rem',
                borderInlineStart: '3px solid var(--bronze-ink)',
                backgroundColor: 'rgba(213, 199, 173, 0.25)',
                fontSize: '0.96rem',
              }}
            >
              {activeSession.prompt}
            </blockquote>

            <div className="field-group" style={{ marginBlockEnd: 0 }}>
              <label htmlFor="star-answer" className="field-label">
                Your Structured Response (Situation · Task · Action · Result)
              </label>
              <textarea
                id="star-answer"
                className="field-control"
                style={{ minBlockSize: '9rem' }}
                value={answerDraft}
                onChange={(e) => setAnswerDraft(e.target.value)}
                placeholder="Outline the production constraint, your direct architectural decisions, and measurable outcome..."
              />
            </div>

            <button
              type="button"
              className="btn-editorial"
              onClick={() => {
                setRunning(false);
                submitInterviewPractice(activeSession.id, answerDraft, seconds);
              }}
            >
              Evaluate Clarity &amp; Completeness
            </button>

            {activeSession.rubric && (
              <div
                style={{
                  padding: '1.15rem',
                  border: '1px solid var(--hairline-light-strong)',
                  backgroundColor: 'var(--ivory)',
                  display: 'grid',
                  gap: '0.85rem',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
                  <span className="status-tag status-tag--ok">
                    Clarity: {activeSession.rubric.clarity}/10
                  </span>
                  <span className="status-tag status-tag--ok">
                    Relevance: {activeSession.rubric.relevance}/10
                  </span>
                  <span className="status-tag status-tag--accent">
                    Completeness: {activeSession.rubric.completeness}/10
                  </span>
                </div>

                <div>
                  <strong style={{ fontSize: '0.88rem' }}>Observed Strengths</strong>
                  <ul style={{ margin: '0.35rem 0 0', paddingInlineStart: '1.1rem', fontSize: '0.86rem' }}>
                    {activeSession.rubric.strengths.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </div>

                <div>
                  <strong style={{ fontSize: '0.88rem' }}>Coaching Refinements</strong>
                  <ul style={{ margin: '0.35rem 0 0', paddingInlineStart: '1.1rem', fontSize: '0.86rem' }}>
                    {activeSession.rubric.improvements.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                </div>

                <p style={{ fontSize: '0.78rem', color: 'var(--text-on-light-muted)' }}>
                  Deterministic STAR &amp; domain-keyword rubric provides structured coaching guidance
                  only—never a prediction of live interviewer scoring.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
