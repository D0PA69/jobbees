import { Lock, ShieldAlert } from 'lucide-react';
import {
  canAccessAdminPanel,
  canAccessSpecialistDesk,
  ROLE_LABELS,
  ROUTES,
  UserRole,
} from '../../../shared/rbac';
import { AppSurface } from '../../types/jobbees';
import { useJobbees } from '../../context/JobbeesContext';

export type SurfaceAccessDecision =
  | { status: 'allow' }
  | { status: 'loading' }
  | { status: 'unauthenticated'; targetLabel: string }
  | { status: 'forbidden'; requiredRoles: UserRole[]; actualRole: UserRole };

export function evaluateSurfaceAccess(
  surface: AppSurface,
  session: {
    authLoading: boolean;
    authenticated: boolean;
    userRole?: UserRole | null;
  }
): SurfaceAccessDecision {
  if (surface === 'maison') return { status: 'allow' };
  if (session.authLoading) return { status: 'loading' };

  const labels: Record<Exclude<AppSurface, 'maison'>, string> = {
    atelier: 'Client Atelier',
    specialist: 'Human Specialist Desk',
    admin: 'Governance & Role Admin',
  };

  if (!session.authenticated || !session.userRole) {
    return { status: 'unauthenticated', targetLabel: labels[surface] };
  }

  if (surface === 'specialist' && !canAccessSpecialistDesk(session.userRole)) {
    return {
      status: 'forbidden',
      requiredRoles: ['specialist', 'admin'],
      actualRole: session.userRole,
    };
  }

  if (surface === 'admin' && !canAccessAdminPanel(session.userRole)) {
    return {
      status: 'forbidden',
      requiredRoles: ['admin'],
      actualRole: session.userRole,
    };
  }

  return { status: 'allow' };
}

export function ProtectedView({
  surface,
  onOpenAuth,
  children,
}: {
  surface: AppSurface;
  onOpenAuth: (mode: 'login' | 'register') => void;
  children: React.ReactNode;
}) {
  const { authLoading, authenticated, user } = useJobbees();
  const decision = evaluateSurfaceAccess(surface, {
    authLoading,
    authenticated,
    userRole: user?.role ?? null,
  });

  if (decision.status === 'loading') return <AuthLoadingView />;
  if (decision.status === 'unauthenticated') {
    return <LoginRequiredView targetLabel={decision.targetLabel} onOpenAuth={onOpenAuth} />;
  }
  if (decision.status === 'forbidden') {
    return (
      <UnauthorizedAccessView
        requiredRoles={decision.requiredRoles}
        actualRole={decision.actualRole}
      />
    );
  }
  return <>{children}</>;
}

export function SessionExpiredBanner({ onOpenLogin }: { onOpenLogin: () => void }) {
  const { sessionExpiredNotice, dismissSessionExpired } = useJobbees();
  if (!sessionExpiredNotice) return null;

  return (
    <div
      role="alert"
      style={{
        backgroundColor: 'var(--espresso)',
        color: 'var(--ivory)',
        borderBlockEnd: '1px solid var(--bronze)',
        paddingBlock: '0.85rem',
      }}
    >
      <div
        className="editorial-container"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '1rem',
        }}
      >
        <span style={{ fontSize: '0.92rem' }}>
          Your session expired for security. Please sign in again to access protected records.
        </span>
        <div style={{ display: 'flex', gap: '0.65rem' }}>
          <button type="button" className="btn-editorial btn-compact" onClick={onOpenLogin}>
            Sign In
          </button>
          <button
            type="button"
            className="btn-editorial-outline btn-compact"
            onClick={dismissSessionExpired}
            style={{ borderColor: 'var(--hairline-bronze)', color: 'var(--ivory)' }}
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

export function AuthLoadingView() {
  return (
    <section
      className="workspace-shell surface-ivory"
      aria-busy="true"
      aria-label="Verifying authenticated session"
    >
      <div className="editorial-container" style={{ maxWidth: '46rem', paddingBlockStart: '4rem' }}>
        <div className="folio-panel" style={{ display: 'grid', gap: '1rem' }}>
          <h1 className="display-sub">Verifying session &amp; clearance</h1>
          <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
            Validating your server session and access permissions before rendering protected
            content.
          </p>
        </div>
      </div>
    </section>
  );
}

export function LoginRequiredView({
  targetLabel,
  onOpenAuth,
}: {
  targetLabel: string;
  onOpenAuth: (mode: 'login' | 'register') => void;
}) {
  const { navigateTo, sessionExpiredNotice } = useJobbees();

  return (
    <section className="workspace-shell surface-ivory" aria-labelledby="auth-required-heading">
      <div className="editorial-container" style={{ maxWidth: '48rem', paddingBlockStart: '3rem' }}>
        <div className="folio-panel" style={{ display: 'grid', gap: '1.35rem' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem', color: 'var(--bronze-ink)' }}>
            <Lock size={18} aria-hidden="true" />
            <span className="mono-index">401 · Authentication Required</span>
          </div>

          <h1 id="auth-required-heading" className="display-section">
            Sign in to enter {targetLabel}
          </h1>

          <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
            {sessionExpiredNotice
              ? 'Your previous session has expired. Sign in again to restore verified access.'
              : 'This workspace requires a verified server session. Unauthenticated visitors cannot view or modify client dossiers or specialist queues.'}
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem', paddingBlockStart: '0.35rem' }}>
            <button type="button" className="btn-editorial" onClick={() => onOpenAuth('login')}>
              Sign In
            </button>
            <button
              type="button"
              className="btn-editorial-outline"
              onClick={() => onOpenAuth('register')}
            >
              Create Customer Account
            </button>
            <button
              type="button"
              className="btn-editorial-outline"
              onClick={() => navigateTo(ROUTES.HOME)}
            >
              Return Home
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function UnauthorizedAccessView({
  requiredRoles,
  actualRole,
}: {
  requiredRoles: UserRole[];
  actualRole: UserRole;
}) {
  const { navigateTo } = useJobbees();

  return (
    <section className="workspace-shell surface-ivory" aria-labelledby="forbidden-heading">
      <div className="editorial-container" style={{ maxWidth: '48rem', paddingBlockStart: '3rem' }}>
        <div className="folio-panel-sand" style={{ display: 'grid', gap: '1.35rem' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem', color: 'var(--status-err)' }}>
            <ShieldAlert size={18} aria-hidden="true" />
            <span className="mono-index">403 · Access Denied</span>
          </div>

          <h1 id="forbidden-heading" className="display-section">
            Insufficient role clearance
          </h1>

          <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
            Your account is authenticated as <strong>{ROLE_LABELS[actualRole]}</strong>. Accessing
            this workspace requires{' '}
            <strong>{requiredRoles.map((r) => ROLE_LABELS[r]).join(' or ')}</strong> permissions
            verified on the server.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem' }}>
            <button
              type="button"
              className="btn-editorial"
              onClick={() => navigateTo(ROUTES.ATELIER)}
            >
              Go to Client Atelier
            </button>
            <button
              type="button"
              className="btn-editorial-outline"
              onClick={() => navigateTo(ROUTES.HOME)}
            >
              Return Home
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
