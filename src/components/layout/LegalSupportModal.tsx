import { useJobbees } from '../../context/JobbeesContext';
import { EditorialDialog } from './EditorialDialog';

export type LegalDocKind = 'privacy' | 'terms' | 'refund' | null;

export function LegalSupportModal({
  doc,
  onClose,
}: {
  doc: LegalDocKind;
  onClose: () => void;
}) {
  const { authenticated, exportAccountJson } = useJobbees();

  const contentMap = {
    privacy: {
      title: 'Privacy Notice & Data Control',
      sections: [
        {
          heading: '1. What we collect & why',
          body: 'jobbees stores your career profile, uploaded resumes, job descriptions you add, tailored drafts, and application tracking milestones solely to deliver career organization and optional specialist assistance.',
        },
        {
          heading: '2. Zero Portal-Password Custody',
          body: 'We never ask for, collect, or store your LinkedIn, Naukri, Indeed, or employer job-portal passwords. Delegated applications are executed with your explicit approval on direct career portals or authorized packets.',
        },
        {
          heading: '3. AI Processing & Non-Training Commitment',
          body: 'Customer resumes and career records are never used to train external foundational AI models without explicit opt-in consent. Staff access is restricted strictly to assigned client tasks with server-verified role permissions and audit logging.',
        },
        {
          heading: '4. Export & Account Deletion Rights',
          body: 'Authenticated users can delete uploaded resumes or export their complete server-stored career archive in JSON at any time.',
        },
      ],
    },
    terms: {
      title: 'Terms of Service',
      sections: [
        {
          heading: '1. No Employment Guarantees',
          body: 'jobbees improves preparation, accuracy, and application organization. Hiring outcomes depend entirely on employers, market demand, and candidate fit. We never promise interviews, offers, or compensation increases.',
        },
        {
          heading: '2. Accuracy & Customer Sign-Off',
          body: 'AI extracts and structures only verifiable experience. Customers must inspect and approve final tailored resumes and cover letters before submission.',
        },
        {
          heading: '3. Permitted Opportunity Sources',
          body: 'Customers add job links and descriptions directly or select curated roles sourced strictly via permitted channels without unauthorized scraping.',
        },
      ],
    },
    refund: {
      title: 'Refund & Cancellation Policy',
      sections: [
        {
          heading: '1. Software Subscriptions',
          body: 'Pro Intelligence subscriptions cancel at any time with immediate effect at the end of the current billing cycle—no lock-in or dark-pattern retention flows.',
        },
        {
          heading: '2. One-Time Specialist Reviews',
          body: 'Full refund if cancelled before specialist review begins. Once written review work is underway, partial credit or revision resolution applies within the published revision cap.',
        },
        {
          heading: '3. Concierge Retainers',
          body: '30-day and 60-day packages specify exact submission and revision caps upfront. Unused specialist hours within 7 days of activation are eligible for prorated refund minus payment processing fees.',
        },
      ],
    },
  };

  if (!doc) return null;
  const active = contentMap[doc];

  return (
    <EditorialDialog open={Boolean(doc)} onClose={onClose} title={active.title}>
      <div style={{ display: 'grid', gap: '1.25rem' }}>
        {active.sections.map((sec) => (
          <div key={sec.heading} style={{ borderBlockEnd: '1px solid var(--hairline-light)', paddingBlockEnd: '1rem' }}>
            <h2 style={{ fontSize: '1.05rem', marginBlockEnd: '0.4rem' }}>{sec.heading}</h2>
            <p className="body-copy" style={{ fontSize: '0.94rem', color: 'var(--text-on-light-muted)' }}>
              {sec.body}
            </p>
          </div>
        ))}

        {doc === 'privacy' && authenticated && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', paddingBlockStart: '0.25rem' }}>
            <button
              type="button"
              className="btn-editorial-outline btn-compact"
              onClick={() => void exportAccountJson()}
            >
              Export My Dossier JSON
            </button>
          </div>
        )}
      </div>
    </EditorialDialog>
  );
}
