import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ArrowRight, ArrowUpRight, Check, Minus, Plus } from 'lucide-react';
import {
  ALA_CARTE_SERVICES,
  PRICING_TIERS,
  PUBLIC_SHOWCASE_PREVIEW,
  REGION_SUPPORT_META,
} from '../../data/seedState';
import { useJobbees } from '../../context/JobbeesContext';
import { ApiError, apiRequest } from '../../utils/apiClient';
import { formatPriceBandLabel, formatRegionPrice } from '../../utils/careerEngine';
import { AtelierTab, MarketRegion, PlanId } from '../../types/jobbees';
import { LegalDocKind } from '../layout/LegalSupportModal';
import { handleTablistKeyDown } from '../../utils/tabKeyboard';

const HollowBrainScene = lazy(() =>
  import('../three/HollowBrainScene').then((m) => ({
    default: m.HollowBrainScene,
  }))
);

gsap.registerPlugin(ScrollTrigger);

interface EditorialMaisonProps {
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenBilling: (planId: PlanId) => void;
  onOpenConsultation: (serviceId?: string) => void;
  onOpenLegal: (doc: LegalDocKind) => void;
}

const PROBLEMS_LEDGER = [
  {
    code: '01',
    title: 'Unclear Career Direction',
    detail:
      'Strong engineers and product leads know they are ready for broader scope, yet struggle to pinpoint which target roles and skill proofs hold real weight.',
  },
  {
    code: '02',
    title: 'Time Exhaustion',
    detail:
      'Full-time engineering or leadership responsibilities leave zero evening hours for dissecting 20 job descriptions, tailoring versions, and following up.',
  },
  {
    code: '03',
    title: 'Generic Application Documents',
    detail:
      'Static chronological resumes hide relevant achievements behind noise—yet inventing fake metrics or AI buzzwords ruins interviewer credibility.',
  },
  {
    code: '04',
    title: 'Fragmented Tracking',
    detail:
      'Submissions, tailored resume snapshots, interview dates, and recruiter notes drift across messy spreadsheets and forgotten inbox threads.',
  },
  {
    code: '05',
    title: 'Unpersonalized Interview Prep',
    detail:
      'Generic flashcard drills fail to test the exact distributed-systems trade-offs or STAR behavioral leadership signals a specific hiring loop demands.',
  },
  {
    code: '06',
    title: 'Disconnected Expert Help',
    detail:
      'Resume reviewers, mock interviewers, and career advisers work in silos—forcing you to repeat your career history at every session.',
  },
];

const WORKFLOW_STEPS = [
  {
    index: '01',
    title: 'Share Dossier & Boundaries',
    subtitle: 'Career Profile · Resume Upload · AI Analysis',
    copy: 'Upload your resume once and define your target roles, preferred locations, compensation floor, and work arrangement. Our parser extracts your career facts and separates confirmed truth from AI suggestions—you verify every line.',
    tools: ['Career profile', 'Resume upload', 'AI resume analysis', 'Career roadmap'],
    targetTab: 'intelligence' as AtelierTab,
  },
  {
    index: '02',
    title: 'Curate or Delegate Roles',
    subtitle: 'Explainable Job Matching · Skill-Gap Clarity',
    copy: 'Paste any job URL or description, or inspect specialist-curated openings. See exactly why a role fits, which requirements match confirmed work, where evidence gaps exist, and delegate chosen roles to your specialist queue.',
    tools: ['Job matching', 'Skill-gap analysis', 'LinkedIn recommendations'],
    targetTab: 'opportunities' as AtelierTab,
  },
  {
    index: '03',
    title: 'Specialist Prepares & Submits',
    subtitle: 'Tailored Craft · Human Quality Check · Zero Passwords',
    copy: 'An assigned career specialist refines your role-specific resume and cover letter strictly from verified facts. Once you approve the packet, your specialist completes forms and submits applications without ever storing your job-portal passwords.',
    tools: ['Job-specific resume tailoring', 'Resume & cover letter drafts', 'Human specialist desk'],
    targetTab: 'opportunities' as AtelierTab,
  },
  {
    index: '04',
    title: 'Track Evidence & Rehearse',
    subtitle: 'Application Telemetry · Progress Reports · STAR Studio',
    copy: 'Receive timestamped portal confirmation receipts, automated follow-up reminders, weekly progress digests, and role-calibrated STAR & system-design interview practice inside one calm workspace.',
    tools: ['Job application tracker', 'Customer progress reports', 'AI interview practice', 'Notifications & reminders'],
    targetTab: 'overview' as AtelierTab,
  },
];

const TRUST_PILLARS = [
  {
    title: 'Confirmed Facts vs. AI Hypotheses',
    detail:
      'AI sharpens clarity and positioning, never fabricates employers, certifications, or metrics. Extracted details stay clearly tagged until you verify them.',
  },
  {
    title: 'Zero Portal-Password Custody',
    detail:
      'You always control your LinkedIn, Naukri, and employer accounts. Delegated submissions run via customer-approved dossiers and direct career portals with logged receipts.',
  },
  {
    title: 'Explainable Fit, Never False Promises',
    detail:
      'Every job-fit score exposes matched skills, missing evidence, and uncertainty notes. Hiring outcomes belong to employers—we never sell fake job guarantees.',
  },
  {
    title: 'Scoped Human Stewardship',
    detail:
      'Optional career specialists review high-stakes resumes, execute delegated queues under published SLAs, and lead structured mock interviews.',
  },
];

const FAQS = [
  {
    q: 'Does jobbees guarantee interviews, job offers, or salary increases?',
    a: 'No. Hiring decisions depend on employer budgets, market timing, and interview performance outside any platform’s control. jobbees guarantees organized preparation, verified document precision, transparent human support boundaries, and verifiable submission evidence.',
  },
  {
    q: 'How do you apply on my behalf without storing my job-portal passwords?',
    a: 'We never collect or store your personal portal credentials. Once you approve a tailored dossier, our human career specialist completes direct company career portal applications on your delegated shortlist and logs confirmation references directly into your tracker.',
  },
  {
    q: 'Will AI invent fake metrics or exaggerated skills on my resume?',
    a: 'Never. Every item extracted from your resume is quarantined as an AI suggestion until you edit or confirm it. Role-specific tailoring can only draw from your confirmed experience vault.',
  },
  {
    q: 'Who is jobbees built for today?',
    a: 'Our initial focus is mid-career technology professionals with 3 to 10 years of experience—Software Engineers, QA Engineers, Data Analysts/Scientists, DevOps/Cloud Engineers, and Product Managers—initially across India, plus remote, UAE, UK, and Singapore hubs.',
  },
  {
    q: 'Can I export or permanently delete my resume and account data?',
    a: 'Yes. Resumes live in private access-controlled storage, are never used to train external AI models without separate consent, and can be exported as JSON or permanently deleted directly from your workspace.',
  },
];

export function EditorialMaison({
  onOpenAuth,
  onOpenBilling,
  onOpenConsultation,
  onOpenLegal,
}: EditorialMaisonProps) {
  const {
    user,
    authenticated,
    region,
    setRegion,
    setAtelierTab,
    navigateTo,
    submitSupportTicket,
  } = useJobbees();

  const rootRef = useRef<HTMLDivElement>(null);
  const [activeStep, setActiveStep] = useState(0);
  const [activeFolioTab, setActiveFolioTab] = useState<
    'intelligence' | 'documents' | 'engine' | 'interview' | 'concierge'
  >('intelligence');
  const [activePillar, setActivePillar] = useState(0);
  const [pricingTab, setPricingTab] = useState<'plans' | 'deliverables'>('plans');
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  // Support quick inquiry state
  const [supportTopic, setSupportTopic] = useState('Pilot service & scope inquiry');
  const [supportEmail, setSupportEmail] = useState('');
  const [supportMsg, setSupportMsg] = useState('');
  const [supportHoneypot, setSupportHoneypot] = useState('');
  const [supportSubmitting, setSupportSubmitting] = useState(false);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [supportSentMsg, setSupportSentMsg] = useState<string | null>(null);

  // GSAP subtle editorial choreography
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const ctx = gsap.context(() => {
      gsap.from('.hero-stagger', {
        y: 24,
        opacity: 0,
        duration: 0.9,
        stagger: 0.1,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
      });

      gsap.utils.toArray<HTMLElement>('.reveal-block').forEach((el) => {
        gsap.from(el, {
          y: 28,
          opacity: 0,
          duration: 0.85,
          ease: 'power2.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: el,
            start: 'top 86%',
            once: true,
          },
        });
      });
    }, rootRef);

    return () => ctx.revert();
  }, []);

  const enterAtelier = (tab: AtelierTab = 'overview') => {
    if (!authenticated) {
      onOpenAuth('register');
      return;
    }
    setAtelierTab(tab);
    navigateTo('/client-atelier');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSupportSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSupportError(null);
    setSupportSentMsg(null);
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }

    setSupportSubmitting(true);
    try {
      if (authenticated) {
        const ticket = await submitSupportTicket(supportTopic, supportMsg, region);
        setSupportMsg('');
        setSupportSentMsg(
          `Ticket ${ticket.ticketCode || ticket.id} logged for ${REGION_SUPPORT_META[region].city} (${REGION_SUPPORT_META[region].sla}). View history inside Client Atelier.`
        );
      } else {
        const res = await apiRequest<{
          inquiry: { ticketCode: string; regionLabel: string; sla: string };
        }>('/api/public/support', {
          method: 'POST',
          skipExpiredHook: true,
          body: JSON.stringify({
            email: supportEmail,
            topic: supportTopic,
            message: supportMsg,
            region,
            website: supportHoneypot,
          }),
        });
        setSupportMsg('');
        setSupportEmail('');
        setSupportSentMsg(
          `Inquiry ${res.inquiry.ticketCode} logged for ${REGION_SUPPORT_META[region].city}. Our regional desk (${res.inquiry.sla}) will reply to your email.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Unable to send support message right now. Please try again shortly.';
      setSupportError(msg);
    } finally {
      setSupportSubmitting(false);
    }
  };

  const currentStep = WORKFLOW_STEPS[activeStep];

  return (
    <div ref={rootRef} id="top">
      {/* ================================================================
          B. HERO SECTION (Warm Ivory #F5F0E5 Editorial Composition)
         ================================================================ */}
      <section className="hero-section">
        <div className="hero-grid">
          <div className="hero-copy-col">
            <h1 className="display-hero hero-stagger">
              You chill.
              <br />
              We calibrate &amp; apply.
            </h1>

            <div className="hero-lower-split">
              <div className="hero-lead-actions">
                <p className="hero-subline hero-stagger">
                  jobbees unites structured career intelligence, verified AI document tailoring, and
                  human specialist execution—so mid-career engineers and product leaders move
                  decisively without drowning in application admin.
                </p>

                <div className="hero-cta-row hero-stagger">
                  <button
                    type="button"
                    className="btn-editorial"
                    onClick={() =>
                      authenticated
                        ? enterAtelier('intelligence')
                        : onOpenAuth('register')
                    }
                  >
                    <span>Build Your Career Profile</span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn-editorial-outline"
                    onClick={() => {
                      if (authenticated) {
                        enterAtelier('overview');
                      } else {
                        document.getElementById('folio')?.scrollIntoView({ behavior: 'smooth' });
                      }
                    }}
                  >
                    <span>{authenticated ? 'Open Client Atelier' : 'Explore Platform Preview'}</span>
                    <ArrowUpRight size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <dl className="hero-meta-strip hero-stagger">
                <div className="hero-meta-item">
                  <dt>Core Cohort</dt>
                  <dd>SWE, QA, Data, DevOps &amp; PM (3–10 yrs)</dd>
                </div>
                <div className="hero-meta-item">
                  <dt>Operating Model</dt>
                  <dd>Explainable AI + Human Specialist Review</dd>
                </div>
                <div className="hero-meta-item">
                  <dt>Account Custody</dt>
                  <dd>Zero Job-Portal Passwords Ever Stored</dd>
                </div>
              </dl>
            </div>
          </div>

          <aside className="hero-dossier-panel hero-stagger" aria-label="Platform verification summary">
            <div className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
              OPERATING ARCHITECTURE · PILOT SPECIFICATION
            </div>
            <h2 className="display-sub" style={{ fontSize: '1.25rem' }}>
              Verified Evidence Before Every Application
            </h2>
            <div className="hero-dossier-rows">
              <div className="hero-dossier-row">
                <span>1. Resume Parser</span>
                <span className="mono-index">Raw PDF Only</span>
              </div>
              <div className="hero-dossier-row">
                <span>2. Fit Scoring</span>
                <span className="mono-index">Evidence Weighted</span>
              </div>
              <div className="hero-dossier-row">
                <span>3. Specialist Delegation</span>
                <span className="mono-index">Explicit Consent Gate</span>
              </div>
              <div className="hero-dossier-row">
                <span>4. Submission Proof</span>
                <span className="mono-index">Logged Portal Receipts</span>
              </div>
            </div>
            <a
              href="#neural-atelier"
              className="btn-editorial-outline btn-compact"
              onClick={(e) => {
                e.preventDefault();
                document.getElementById('neural-atelier')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              <span>Inspect 3D Verification Engine</span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </aside>
        </div>
      </section>

      {/* ================================================================
          C. INTRODUCTION & PROBLEM LEDGER (Warm Ivory #F5F0E5)
         ================================================================ */}
      <section id="philosophy" className="section-band surface-ivory">
        <div className="editorial-container">
          <div className="asymmetric-split">
            <div className="sticky-editorial-col reveal-block">
              <h2 className="display-section" style={{ marginBlockEnd: '1.35rem' }}>
                Take control of your next career move.
              </h2>
              <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                Modern job transitions fail not for lack of ambition, but because critical work is
                scattered across spreadsheets, unverified AI drafts, and siloed advisers. We built one
                calm architectural system that preserves truth while eliminating manual toil.
              </p>
            </div>

            <div className="ledger-list reveal-block">
              {PROBLEMS_LEDGER.map((item) => (
                <article key={item.code} className="ledger-row">
                  <h3 style={{ fontSize: '1.25rem', letterSpacing: '-0.02em' }}>{item.title}</h3>
                  <p className="body-copy" style={{ color: 'var(--text-on-light-muted)', fontSize: '0.95rem' }}>
                    {item.detail}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================
          D1. THE 4-STEP DELEGATION CHOREOGRAPHY (Soft Sand #D5C7AD)
         ================================================================ */}
      <section id="methodology" className="section-band surface-sand">
          <div className="editorial-container">
            <div style={{ marginBlockEnd: '2.25rem' }} className="reveal-block">
              <h2 className="display-section" style={{ maxWidth: '20ch' }}>
                Four measured steps from resume brief to interview table.
              </h2>
            </div>

            <div className="choreography-grid reveal-block">
              <div
                role="tablist"
                aria-label="Four-step jobbees workflow"
                onKeyDown={(e) =>
                  handleTablistKeyDown(e, WORKFLOW_STEPS.length, activeStep, setActiveStep)
                }
              >
                {WORKFLOW_STEPS.map((step, idx) => (
                  <button
                    key={step.index}
                    id={`wf-tab-${step.index}`}
                    type="button"
                    role="tab"
                    tabIndex={activeStep === idx ? 0 : -1}
                    aria-selected={activeStep === idx}
                    className="step-editorial-btn"
                    onClick={() => setActiveStep(idx)}
                  >
                    <span>
                      <span
                        style={{
                          display: 'block',
                          fontFamily: 'var(--font-display)',
                          fontSize: '1.15rem',
                          fontWeight: 500,
                        }}
                      >
                        {step.title}
                      </span>
                      <span
                        style={{
                          display: 'block',
                          fontSize: '0.82rem',
                          color: 'var(--text-on-light-muted)',
                        }}
                      >
                        {step.subtitle}
                      </span>
                    </span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </button>
                ))}
              </div>

              <div role="tabpanel" aria-labelledby={`wf-tab-${currentStep.index}`} className="step-detail-folio">
                <h3 className="display-sub">{currentStep.title}</h3>
                <p className="lead-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                  {currentStep.copy}
                </p>

                <div>
                  <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.6rem' }}>
                    Assigned Platform Tools
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    {currentStep.tools.map((tool) => (
                      <span key={tool} className="status-tag">
                        {tool}
                      </span>
                    ))}
                  </div>
                </div>

                <div style={{ paddingBlockStart: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn-editorial"
                    onClick={() => enterAtelier(currentStep.targetTab)}
                  >
                    <span>Open In Client Atelier</span>
                    <ArrowUpRight size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================
            D2. INTERACTIVE PRODUCT FOLIO
           ================================================================ */}
        <section className="section-band surface-ivory">
          <div className="editorial-container">
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                gap: '1.5rem',
                marginBlockEnd: '1.75rem',
              }}
              className="reveal-block"
            >
              <div>
                <h2 className="display-section">Inspect the working software.</h2>
              </div>
              <button
                type="button"
                className="btn-editorial-outline"
                onClick={() => enterAtelier('overview')}
              >
                <span>Open Full Customer Software</span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </button>
            </div>

            <div
              role="tablist"
              aria-label="Product module previews"
              className="editorial-tablist"
              style={{ marginBlockEnd: '1.5rem' }}
              onKeyDown={(e) => {
                const ids = ['intelligence', 'documents', 'engine', 'interview', 'concierge'] as const;
                const idx = ids.indexOf(activeFolioTab);
                handleTablistKeyDown(e, ids.length, idx, (next) => setActiveFolioTab(ids[next]));
              }}
            >
              {[
                { id: 'intelligence', label: 'Career Intelligence' },
                { id: 'documents', label: 'Document Craft' },
                { id: 'engine', label: 'Opportunity Engine' },
                { id: 'interview', label: 'Interview Studio' },
                { id: 'concierge', label: 'Specialist Desk' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  id={`folio-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  tabIndex={activeFolioTab === tab.id ? 0 : -1}
                  aria-selected={activeFolioTab === tab.id}
                  className="editorial-tab"
                  onClick={() => setActiveFolioTab(tab.id as typeof activeFolioTab)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div role="tabpanel" aria-labelledby={`folio-tab-${activeFolioTab}`} className="folio-panel reveal-block">
              {activeFolioTab === 'intelligence' && (
                <div className="studio-split">
                  <div style={{ display: 'grid', gap: '1rem' }}>
                    <h3 className="display-sub">
                      Structured Career Vault &amp; Skill-Gap Intelligence
                    </h3>
                    <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                      Every uploaded resume is parsed into discrete verifiable assertions alongside a
                      180-day transition roadmap, skill-gap diagnostics, and LinkedIn positioning
                      upgrades. Unconfirmed AI inferences stay flagged until you sign off.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn-editorial"
                        onClick={() => enterAtelier('intelligence')}
                      >
                        Upload or Edit Career Profile
                      </button>
                    </div>
                  </div>

                  <div className="dossier-side-note">
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.85rem' }}>
                      Illustrative Verification Ledger
                    </div>
                    <div style={{ display: 'grid', gap: '0.85rem' }}>
                      {PUBLIC_SHOWCASE_PREVIEW.facts.map((fact) => (
                        <div
                          key={fact.id}
                          style={{
                            paddingBlockEnd: '0.75rem',
                            borderBlockEnd: '1px solid var(--hairline-light)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                            <strong style={{ fontSize: '0.92rem' }}>{fact.label}</strong>
                            <span
                              className={`status-tag ${
                                fact.verified ? 'status-tag--ok' : 'status-tag--warn'
                              }`}
                            >
                              {fact.verified ? 'Confirmed' : 'AI Draft'}
                            </span>
                          </div>
                          <p style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)', marginTop: '0.25rem' }}>
                            {fact.detail}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeFolioTab === 'documents' && (
                <div className="studio-split">
                  <div style={{ display: 'grid', gap: '1rem' }}>
                    <h3 className="display-sub">
                      Role-Specific Resumes &amp; Cover Notes Built Strictly on Truth
                    </h3>
                    <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                      Prioritize the exact projects and outcomes each hiring manager looks for—keeping
                      full version history and requiring your approval stamp before anything is sent.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn-editorial"
                        onClick={() => enterAtelier('opportunities')}
                      >
                        Inspect Draft Composer &amp; Versions
                      </button>
                    </div>
                  </div>
                  <div className="dossier-side-note">
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.75rem' }}>
                      Illustrative Tailored Packet · {PUBLIC_SHOWCASE_PREVIEW.samplePacket.company} ({PUBLIC_SHOWCASE_PREVIEW.samplePacket.version})
                    </div>
                    <p style={{ fontSize: '0.92rem', marginBlockEnd: '0.75rem' }}>
                      {PUBLIC_SHOWCASE_PREVIEW.samplePacket.summary}
                    </p>
                    <ul style={{ margin: 0, paddingInlineStart: '1.1rem', display: 'grid', gap: '0.5rem', fontSize: '0.86rem' }}>
                      {PUBLIC_SHOWCASE_PREVIEW.samplePacket.bullets.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {activeFolioTab === 'engine' && (
                <div className="studio-split">
                  <div style={{ display: 'grid', gap: '1rem' }}>
                    <h3 className="display-sub">
                      Explainable Job-Fit Scoring &amp; Evidence-Backed Tracking
                    </h3>
                    <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                      Paste any job description to inspect matched skills, missing proof points, and
                      explicit uncertainty notes—then track every stage with version numbers and
                      portal submission receipts.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn-editorial"
                        onClick={() => enterAtelier('opportunities')}
                      >
                        Run Live Job-Fit Analysis
                      </button>
                    </div>
                  </div>
                  <div className="dossier-side-note">
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.75rem' }}>
                      Illustrative Tracker Snapshot
                    </div>
                    <div style={{ display: 'grid', gap: '0.65rem' }}>
                      {PUBLIC_SHOWCASE_PREVIEW.sampleRoles.map((j) => (
                        <div
                          key={j.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: '0.5rem',
                            paddingBlockEnd: '0.6rem',
                            borderBlockEnd: '1px solid var(--hairline-light)',
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 500, fontSize: '0.92rem' }}>
                              {j.company} — {j.title}
                            </div>
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-on-light-muted)' }}>
                              {j.fitScore}% fit · {j.version}
                            </div>
                          </div>
                          <span className="status-tag status-tag--accent">{j.status}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeFolioTab === 'interview' && (
                <div className="studio-split">
                  <div style={{ display: 'grid', gap: '1rem' }}>
                    <h3 className="display-sub">
                      Role-Contextual STAR &amp; Domain Rubric Studio
                    </h3>
                    <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                      Practice behavioral and system-design questions anchored to your real projects and
                      the target role’s technical scope—receiving concrete clarity and completeness
                      rubrics or booking a 1:1 human mock loop.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn-editorial"
                        onClick={() => enterAtelier('interview')}
                      >
                        Launch Interview Rehearsal
                      </button>
                    </div>
                  </div>
                  <div className="dossier-side-note">
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.6rem' }}>
                      Illustrative Rubric Sample · {PUBLIC_SHOWCASE_PREVIEW.sampleInterview.company}
                    </div>
                    <p style={{ fontSize: '0.92rem', marginBlockEnd: '0.8rem' }}>
                      “{PUBLIC_SHOWCASE_PREVIEW.sampleInterview.prompt}”
                    </p>
                    <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                      <span className="status-tag status-tag--ok">
                        Clarity {PUBLIC_SHOWCASE_PREVIEW.sampleInterview.rubric.clarity}/10
                      </span>
                      <span className="status-tag status-tag--ok">
                        Relevance {PUBLIC_SHOWCASE_PREVIEW.sampleInterview.rubric.relevance}/10
                      </span>
                      <span className="status-tag status-tag--accent">
                        Completeness {PUBLIC_SHOWCASE_PREVIEW.sampleInterview.rubric.completeness}/10
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {activeFolioTab === 'concierge' && (
                <div className="studio-split">
                  <div style={{ display: 'grid', gap: '1rem' }}>
                    <h3 className="display-sub">
                      Assigned Human Execution With Scoped Privacy &amp; Receipts
                    </h3>
                    <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
                      Delegated roles are fulfilled exclusively inside our role-verified internal
                      Specialist Desk. Every quality check, portal reference receipt, and specialist
                      update syncs directly back to your Client Atelier tracker.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn-editorial"
                        onClick={() => enterAtelier('opportunities')}
                      >
                        Delegate From Client Atelier
                      </button>
                    </div>
                  </div>
                  <div className="dossier-side-note">
                    <div className="mono-index" style={{ color: 'var(--bronze-ink)', marginBlockEnd: '0.75rem' }}>
                      Role-Protected Fulfillment Workflow
                    </div>
                    <div style={{ display: 'grid', gap: '0.7rem', fontSize: '0.88rem' }}>
                      <div style={{ paddingBlockEnd: '0.7rem', borderBlockEnd: '1px solid var(--hairline-light)' }}>
                        <strong>1. Customer Delegation</strong> — Approve tailored packet and assign to specialist queue.
                      </div>
                      <div style={{ paddingBlockEnd: '0.7rem', borderBlockEnd: '1px solid var(--hairline-light)' }}>
                        <strong>2. Scoped Verification</strong> — Role-checked specialist reviews accuracy without portal passwords.
                      </div>
                      <div>
                        <strong>3. Auditable Proof</strong> — Portal confirmation ID and notes sync back to your tracker.
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* ================================================================
            E. DARK ESPRESSO ATELIER (#17120F — 3D Hollow-Triangle Brain)
           ================================================================ */}
        <section id="neural-atelier" className="section-band surface-dark neural-atelier-band">
          <div className="editorial-container">
            <div className="dark-atelier-grid">
              <div className="neural-stage-vessel">
                <Suspense
                  fallback={
                    <div
                      className="neural-brain-fallback"
                      aria-label="Loading 3D neural brain visualization"
                    />
                  }
                >
                  <HollowBrainScene scrollRootSelector="#neural-atelier" />
                </Suspense>
              </div>

              <div className="reveal-block" style={{ display: 'grid', gap: '2rem' }}>
                <div>
                  <h2 className="display-section">
                    Engineered for trust before velocity.
                  </h2>
                </div>

                <div className="pillar-hairline-grid">
                  {TRUST_PILLARS.map((pillar, idx) => (
                    <button
                      key={pillar.title}
                      type="button"
                      className="pillar-cell"
                      onClick={() => setActivePillar(idx)}
                      aria-pressed={activePillar === idx}
                      style={{
                        textAlign: 'start',
                        backgroundColor:
                          activePillar === idx ? 'rgba(198, 167, 123, 0.12)' : 'transparent',
                        color: 'var(--ivory)',
                        cursor: 'pointer',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: 'var(--font-display)',
                          fontSize: '1.08rem',
                          fontWeight: 500,
                        }}
                      >
                        {pillar.title}
                      </span>
                      <span
                        style={{
                          fontSize: '0.86rem',
                          lineHeight: 1.55,
                          color: 'var(--text-on-dark-muted)',
                        }}
                      >
                        {pillar.detail}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================
            F. PRICING & EXPERT SERVICES
           ================================================================ */}
        <section id="pricing" className="section-band surface-ivory">
          <div className="editorial-container">
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                gap: '1.5rem',
                marginBlockEnd: '2rem',
              }}
              className="reveal-block"
            >
              <div>
                <h2 className="display-section">Published boundaries. Zero surprises.</h2>
              </div>

              <div role="group" aria-label="Select regional currency and market" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                {(['IN', 'AE', 'GB', 'SG'] as MarketRegion[]).map((code) => (
                  <button
                    key={code}
                    type="button"
                    className={region === code ? 'btn-editorial btn-compact' : 'btn-editorial-outline btn-compact'}
                    onClick={() => setRegion(code)}
                    aria-pressed={region === code}
                  >
                    {code} · {REGION_SUPPORT_META[code].currency}
                  </button>
                ))}
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Engagement pricing models"
              className="editorial-tablist"
              style={{ marginBlockEnd: '1.75rem' }}
              onKeyDown={(e) =>
                handleTablistKeyDown(e, 2, pricingTab === 'plans' ? 0 : 1, (next) =>
                  setPricingTab(next === 0 ? 'plans' : 'deliverables')
                )
              }
            >
              <button
                id="pricing-tab-plans"
                type="button"
                role="tab"
                tabIndex={pricingTab === 'plans' ? 0 : -1}
                aria-selected={pricingTab === 'plans'}
                className="editorial-tab"
                onClick={() => setPricingTab('plans')}
              >
                Retainer &amp; Platform Plans
              </button>
              <button
                id="pricing-tab-deliverables"
                type="button"
                role="tab"
                tabIndex={pricingTab === 'deliverables' ? 0 : -1}
                aria-selected={pricingTab === 'deliverables'}
                className="editorial-tab"
                onClick={() => setPricingTab('deliverables')}
              >
                Commission Single Deliverable
              </button>
            </div>

            {pricingTab === 'plans' ? (
              <div role="tabpanel" aria-labelledby="pricing-tab-plans" className="pricing-ledger reveal-block">
                {PRICING_TIERS.map((tier) => (
                  <article
                    key={tier.id}
                    className={`pricing-col ${tier.id === 'concierge-30' ? 'is-featured' : ''}`}
                  >
                    <div style={{ display: 'grid', gap: '1rem' }}>
                      <div>
                        <h3 style={{ fontSize: '1.35rem', marginBlockEnd: '0.45rem' }}>{tier.name}</h3>
                        <div
                          style={{
                            fontFamily: 'var(--font-display)',
                            fontSize: '2.1rem',
                            fontWeight: 500,
                            letterSpacing: '-0.03em',
                          }}
                        >
                          {formatRegionPrice(tier.baseInr, region)}
                        </div>
                        <div className="mono-index" style={{ opacity: 0.78 }}>
                          {tier.cadence} · {formatPriceBandLabel(tier.priceRangeLabel, region)}
                        </div>
                      </div>

                      <p style={{ fontSize: '0.9rem', lineHeight: 1.55, opacity: 0.85 }}>{tier.summary}</p>

                      <div className="pricing-meta">
                        <span>{tier.revisionLimit}</span>
                        <span>{tier.deliverySla}</span>
                      </div>

                      <ul className="pricing-list">
                        {tier.boundaries.map((item) => (
                          <li key={item}>
                            <Check size={15} style={{ flexShrink: 0, marginTop: '3px' }} aria-hidden="true" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      className={tier.id === 'concierge-30' ? 'btn-editorial' : 'btn-editorial-outline'}
                      style={{ width: '100%' }}
                      onClick={() => onOpenBilling(tier.id)}
                    >
                      {authenticated && user?.plan === tier.id
                        ? 'Current Plan · Manage'
                        : `Select ${tier.name}`}
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <div role="tabpanel" aria-labelledby="pricing-tab-deliverables" className="reveal-block a-la-carte-box" style={{ marginBlockStart: 0 }}>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '1rem',
                    marginBlockEnd: '1.5rem',
                  }}
                >
                  <div>
                    <h3 className="display-sub">Commission a single human deliverable</h3>
                  </div>
                  <button
                    type="button"
                    className="btn-editorial"
                    onClick={() => onOpenConsultation()}
                  >
                    Book Expert Consultation
                  </button>
                </div>

                <div className="ledger-grid-compact">
                  {ALA_CARTE_SERVICES.map((svc) => (
                    <div key={svc.id} className="ledger-row">
                      <div>
                        <div style={{ fontWeight: 500, fontSize: '1.05rem' }}>{svc.name}</div>
                        <div style={{ fontSize: '0.84rem', color: 'var(--text-on-light-muted)' }}>
                          {svc.specialist} · {svc.turnaround}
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
                        <span className="mono-index" style={{ fontSize: '0.92rem' }}>
                          {formatRegionPrice(svc.priceInr, region)} ({formatPriceBandLabel(svc.band, region)})
                        </span>
                        <button
                          type="button"
                          className="btn-editorial-outline btn-compact"
                          onClick={() => onOpenConsultation(svc.id)}
                        >
                          Schedule
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

      {/* ================================================================
          G. FAQ & INTERNATIONAL SUPPORT DESK (Deep Espresso #17120F)
         ================================================================ */}
      <section id="support" className="section-band surface-dark">
        <div className="editorial-container">
          <div className="asymmetric-split">
            <div className="reveal-block">
              <h2 className="display-section" style={{ marginBlockEnd: '1.25rem' }}>
                Clarity on every boundary.
              </h2>
              <p className="body-copy" style={{ color: 'var(--text-on-dark-muted)', marginBlockEnd: '2rem' }}>
                Active Regional Desk: <strong style={{ color: 'var(--bronze)' }}>{REGION_SUPPORT_META[region].city}</strong>.{' '}
                {REGION_SUPPORT_META[region].timezone}. Published response SLA:{' '}
                <strong>{REGION_SUPPORT_META[region].sla}</strong>.
              </p>

              <form
                onSubmit={handleSupportSubmit}
                noValidate
                style={{
                  border: '1px solid var(--hairline-bronze)',
                  padding: '1.5rem',
                  backgroundColor: 'var(--espresso-elevated)',
                }}
              >
                <h3 style={{ fontSize: '1.12rem', marginBlockEnd: '1rem' }}>
                  Contact Regional Support
                </h3>

                {/* Anti-spam honeypot hidden from keyboard & assistive technologies */}
                <input
                  type="text"
                  name="website"
                  tabIndex={-1}
                  autoComplete="off"
                  aria-hidden="true"
                  className="visually-hidden"
                  value={supportHoneypot}
                  onChange={(e) => setSupportHoneypot(e.target.value)}
                />

                {!authenticated && (
                  <div className="field-group">
                    <label htmlFor="pub-sup-email" className="field-label">
                      Your Email Address <span aria-hidden="true">*</span>
                    </label>
                    <input
                      id="pub-sup-email"
                      name="email"
                      type="email"
                      className="field-control"
                      autoComplete="email"
                      required
                      value={supportEmail}
                      onChange={(e) => {
                        setSupportEmail(e.target.value);
                        setSupportError(null);
                      }}
                      data-error="pub-sup-email-err"
                      placeholder="you@domain.com"
                    />
                    <div id="pub-sup-email-err" className="error-msg">
                      Error: Enter a valid email address so our desk can respond.
                    </div>
                  </div>
                )}

                <div className="field-group">
                  <label htmlFor="pub-sup-topic" className="field-label">
                    Topic
                  </label>
                  <select
                    id="pub-sup-topic"
                    className="field-control"
                    value={supportTopic}
                    onChange={(e) => setSupportTopic(e.target.value)}
                  >
                    <option value="Pilot service & scope inquiry">
                      Pilot service &amp; scope inquiry
                    </option>
                    <option value="International relocation / UAE / UK / SG terms">
                      International relocation / UAE / UK / SG terms
                    </option>
                    <option value="Privacy, resume deletion, or GDPR/DPDP query">
                      Privacy, resume deletion, or GDPR/DPDP query
                    </option>
                    <option value="Refund or cancellation assistance">
                      Refund or cancellation assistance
                    </option>
                  </select>
                </div>

                <div className="field-group">
                  <label htmlFor="pub-sup-msg" className="field-label">
                    Message <span aria-hidden="true">*</span>
                  </label>
                  <textarea
                    id="pub-sup-msg"
                    className="field-control"
                    required
                    minLength={10}
                    value={supportMsg}
                    onChange={(e) => {
                      setSupportMsg(e.target.value);
                      setSupportSentMsg(null);
                      setSupportError(null);
                    }}
                    data-error="pub-sup-err"
                    placeholder="Tell us your target roles, market, or governance question..."
                  />
                  <div id="pub-sup-err" className="error-msg">
                    Error: Please share at least 10 characters so our specialist desk can route your note.
                  </div>
                </div>

                {supportError && (
                  <p
                    role="alert"
                    style={{
                      color: 'var(--status-err)',
                      backgroundColor: 'var(--status-err-bg)',
                      border: '1px solid var(--status-err)',
                      padding: '0.75rem 0.9rem',
                      fontSize: '0.88rem',
                      marginBlockEnd: '1rem',
                    }}
                  >
                    {supportError}
                  </p>
                )}

                {supportSentMsg && (
                  <p
                    role="status"
                    style={{
                      color: 'var(--status-ok)',
                      backgroundColor: 'var(--status-ok-bg)',
                      border: '1px solid var(--status-ok)',
                      padding: '0.75rem 0.9rem',
                      fontSize: '0.88rem',
                      marginBlockEnd: '1rem',
                    }}
                  >
                    {supportSentMsg}
                  </p>
                )}

                <button type="submit" className="btn-editorial" disabled={supportSubmitting}>
                  {supportSubmitting
                    ? 'Dispatching…'
                    : `Send to ${REGION_SUPPORT_META[region].city} Desk`}
                </button>
              </form>
            </div>

            <div className="reveal-block" style={{ borderBlockStart: '1px solid var(--hairline-dark-strong)' }}>
              {FAQS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q} className="faq-item">
                    <button
                      type="button"
                      className="faq-trigger"
                      aria-expanded={isOpen}
                      aria-controls={`faq-panel-${idx}`}
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                    >
                      <span>{item.q}</span>
                      {isOpen ? <Minus size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
                    </button>
                    <div id={`faq-panel-${idx}`} className="faq-panel" hidden={!isOpen}>
                      <p>{item.a}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================
          CLOSING EDITORIAL CALL TO ACTION (Warm Ivory #F5F0E5)
         ================================================================ */}
      <section className="section-band surface-ivory">
        <div
          className="editorial-container reveal-block"
          style={{
            display: 'grid',
            gap: '2rem',
            justifyItems: 'start',
          }}
        >
          <h2 className="display-hero" style={{ maxWidth: '16ch' }}>
            Structured search, unhurried confidence.
          </h2>
          <p className="lead-copy" style={{ color: 'var(--text-on-light-muted)' }}>
            Start with a free confirmed career profile and verify your career record inside your
            authenticated Client Atelier.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
            <button
              type="button"
              className="btn-editorial"
              onClick={() =>
                authenticated ? enterAtelier('intelligence') : onOpenAuth('register')
              }
            >
              Create Your Career Profile
            </button>
            <button
              type="button"
              className="btn-editorial-outline"
              onClick={() => enterAtelier('overview')}
            >
              Open Client Atelier
            </button>
          </div>
        </div>
      </section>

      {/* ================================================================
          MINIMAL ARCHITECTURAL FOOTER (Deep Espresso #17120F)
         ================================================================ */}
      <footer className="site-footer">
        <div className="editorial-container">
          <div className="footer-grid">
            <div style={{ display: 'grid', gap: '0.85rem', alignContent: 'start' }}>
              <div className="site-logo" style={{ color: 'var(--ivory)' }}>
                <span>jobbees</span>
              </div>
              <p style={{ fontSize: '0.9rem', color: 'var(--text-on-dark-muted)', maxWidth: '34ch' }}>
                You chill, we apply. Career stewardship combining software organization, explainable
                AI, and human specialist execution.
              </p>
              <span className="mono-index" style={{ color: 'var(--bronze)' }}>
                support@jobbees.in · jobbees Career Services (Pilot Operations) · Bengaluru · Dubai · London · Singapore
              </span>
            </div>

            <div>
              <h3 style={{ fontSize: '0.92rem', color: 'var(--bronze)', marginBlockEnd: '0.85rem' }}>
                Surfaces
              </h3>
              <div style={{ display: 'grid', justifyItems: 'start' }}>
                <button type="button" className="footer-link-btn" onClick={() => enterAtelier('overview')}>
                  Client Dashboard
                </button>
                <button type="button" className="footer-link-btn" onClick={() => enterAtelier('intelligence')}>
                  Career Profile &amp; Resume Vault
                </button>
                <button type="button" className="footer-link-btn" onClick={() => enterAtelier('opportunities')}>
                  Opportunity Engine &amp; Tracker
                </button>
              </div>
            </div>

            <div>
              <h3 style={{ fontSize: '0.92rem', color: 'var(--bronze)', marginBlockEnd: '0.85rem' }}>
                Programs
              </h3>
              <div style={{ display: 'grid', justifyItems: 'start' }}>
                <button type="button" className="footer-link-btn" onClick={() => onOpenBilling('free')}>
                  Foundation Dossier (Free)
                </button>
                <button type="button" className="footer-link-btn" onClick={() => onOpenBilling('pro')}>
                  Pro Intelligence
                </button>
                <button type="button" className="footer-link-btn" onClick={() => onOpenBilling('concierge-30')}>
                  30-Day Guided Concierge
                </button>
                <button type="button" className="footer-link-btn" onClick={() => onOpenConsultation()}>
                  1:1 Expert Reviews
                </button>
              </div>
            </div>

            <div>
              <h3 style={{ fontSize: '0.92rem', color: 'var(--bronze)', marginBlockEnd: '0.85rem' }}>
                Trust &amp; Legal
              </h3>
              <div style={{ display: 'grid', justifyItems: 'start' }}>
                <button type="button" className="footer-link-btn" onClick={() => onOpenLegal('privacy')}>
                  Privacy Notice &amp; Export
                </button>
                <button type="button" className="footer-link-btn" onClick={() => onOpenLegal('terms')}>
                  Terms &amp; Accuracy Rules
                </button>
                <button type="button" className="footer-link-btn" onClick={() => onOpenLegal('refund')}>
                  Refund &amp; Cancellation Policy
                </button>
              </div>
            </div>
          </div>

          <div
            style={{
              paddingBlockStart: '1.75rem',
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              gap: '1rem',
              fontSize: '0.82rem',
              color: 'var(--text-on-dark-muted)',
            }}
          >
            <span>© 2026 jobbees Career Services. Pilot operations — no hiring or salary outcomes are guaranteed.</span>
            <span>Private encrypted storage · Zero job-portal passwords stored.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
