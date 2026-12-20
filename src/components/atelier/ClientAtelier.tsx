import { useJobbees } from '../../context/JobbeesContext';
import { canAccessSpecialistDesk, ROLE_LABELS, ROUTES } from '../../../shared/rbac';
import { AtelierTab, PlanId } from '../../types/jobbees';
import { handleTablistKeyDown } from '../../utils/tabKeyboard';
import { ConciergeTab } from './ConciergeTab';
import { IntelligenceTab } from './IntelligenceTab';
import { InterviewTab } from './InterviewTab';
import { OpportunitiesTab } from './OpportunitiesTab';
import { OverviewTab } from './OverviewTab';

const ATELIER_TABS: { id: AtelierTab; label: string }[] = [
  { id: 'overview', label: 'Overview & Reports' },
  { id: 'intelligence', label: 'Profile, Resume & Roadmap' },
  { id: 'opportunities', label: 'Jobs, Tailoring & Tracker' },
  { id: 'interview', label: 'Interview Studio' },
  { id: 'concierge', label: 'Concierge, Billing & Support' },
];

export function ClientAtelier({
  onOpenBilling,
  onOpenConsultation,
}: {
  onOpenBilling: (planId: PlanId) => void;
  onOpenConsultation: () => void;
}) {
  const { user, atelierTab, setAtelierTab, navigateTo } = useJobbees();

  return (
    <div className="workspace-shell surface-ivory">
      <div className="editorial-container">
        <div className="workspace-header-band">
          <div>
            <h1 className="display-section">Career Control Studio</h1>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <span className="status-tag status-tag--accent">
              Plan: {(user?.plan ?? 'concierge').toUpperCase()}
            </span>
            {user && (
              <span className="status-tag">
                Role: {ROLE_LABELS[user.role]}
              </span>
            )}
            {user && canAccessSpecialistDesk(user.role) && (
              <button
                type="button"
                className="btn-editorial-outline btn-compact"
                onClick={() => {
                  navigateTo(ROUTES.SPECIALIST);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              >
                Switch to Human Specialist Desk →
              </button>
            )}
          </div>
        </div>

        {/* Workspace Tablist */}
        <div
          role="tablist"
          aria-label="Client Atelier tools"
          className="editorial-tablist"
          style={{ marginBlockEnd: '2.25rem' }}
          onKeyDown={(e) => {
            const idx = ATELIER_TABS.findIndex((t) => t.id === atelierTab);
            handleTablistKeyDown(e, ATELIER_TABS.length, idx, (next) =>
              setAtelierTab(ATELIER_TABS[next].id)
            );
          }}
        >
          {ATELIER_TABS.map((tab) => (
            <button
              key={tab.id}
              id={`atelier-tab-${tab.id}`}
              type="button"
              role="tab"
              tabIndex={atelierTab === tab.id ? 0 : -1}
              aria-selected={atelierTab === tab.id}
              className="editorial-tab"
              onClick={() => setAtelierTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Active Panel */}
        <div role="tabpanel" aria-labelledby={`atelier-tab-${atelierTab}`}>
          {atelierTab === 'overview' && <OverviewTab onNavigateTab={setAtelierTab} />}
          {atelierTab === 'intelligence' && <IntelligenceTab />}
          {atelierTab === 'opportunities' && (
            <OpportunitiesTab
              onSwitchToSpecialist={
                user && canAccessSpecialistDesk(user.role)
                  ? () => {
                      navigateTo(ROUTES.SPECIALIST);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  : undefined
              }
            />
          )}
          {atelierTab === 'interview' && <InterviewTab />}
          {atelierTab === 'concierge' && (
            <ConciergeTab
              onOpenBilling={onOpenBilling}
              onOpenConsultation={onOpenConsultation}
            />
          )}
        </div>
      </div>
    </div>
  );
}
