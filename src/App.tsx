import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { JobbeesProvider, useJobbees } from './context/JobbeesContext';
import { PlanId } from './types/jobbees';
import { SiteHeader } from './components/layout/SiteHeader';
import { LegalDocKind } from './components/layout/LegalSupportModal';
import { EditorialMaison } from './components/maison/EditorialMaison';
import {
  ProtectedView,
  SessionExpiredBanner,
} from './components/auth/ProtectedView';
import { ROUTES } from '../shared/rbac';

const AuthModal = lazy(() =>
  import('./components/layout/AuthModal').then((m) => ({ default: m.AuthModal }))
);
const BillingModal = lazy(() =>
  import('./components/layout/BillingAndConsultModals').then((m) => ({ default: m.BillingModal }))
);
const ConsultationModal = lazy(() =>
  import('./components/layout/BillingAndConsultModals').then((m) => ({
    default: m.ConsultationModal,
  }))
);
const LegalSupportModal = lazy(() =>
  import('./components/layout/LegalSupportModal').then((m) => ({
    default: m.LegalSupportModal,
  }))
);
const ClientAtelier = lazy(() =>
  import('./components/atelier/ClientAtelier').then((m) => ({ default: m.ClientAtelier }))
);
const SpecialistDesk = lazy(() =>
  import('./components/specialist/SpecialistDesk').then((m) => ({ default: m.SpecialistDesk }))
);
const AdminConsole = lazy(() =>
  import('./components/admin/AdminConsole').then((m) => ({ default: m.AdminConsole }))
);
const NotFoundView = lazy(() =>
  import('./components/layout/NotFoundView').then((m) => ({ default: m.NotFoundView }))
);

const KNOWN_CLIENT_ROUTES = new Set<string>(Object.values(ROUTES));

gsap.registerPlugin(ScrollTrigger);

function JobbeesShell() {
  const {
    surface,
    currentPath,
    authenticated,
    authLoading,
    statusMessage,
    navigateTo,
  } = useJobbees();

  const [authModal, setAuthModal] = useState<{ open: boolean; mode: 'login' | 'register' }>({
    open: false,
    mode: 'register',
  });
  const [billingModal, setBillingModal] = useState<{ open: boolean; planId: PlanId }>({
    open: false,
    planId: 'concierge-30',
  });
  const [consultModal, setConsultModal] = useState<{ open: boolean; serviceId?: string }>({
    open: false,
  });
  const [legalDoc, setLegalDoc] = useState<LegalDocKind>(null);

  const normalizedPath = currentPath === '/' ? '/' : currentPath.replace(/\/+$/, '');
  const isNotFoundRoute = surface === 'maison' && !KNOWN_CLIENT_ROUTES.has(normalizedPath);
  const prevPathRef = useRef(currentPath);

  // Update page title when switching application views
  useEffect(() => {
    if (currentPath === ROUTES.LOGIN) {
      document.title = 'Sign In | jobbees';
    } else if (currentPath === ROUTES.REGISTER) {
      document.title = 'Create Account | jobbees';
    } else if (isNotFoundRoute) {
      document.title = 'Page Not Found (404) | jobbees';
    } else if (surface === 'maison') {
      document.title = 'jobbees — Career Stewardship & Specialist Execution';
    } else if (surface === 'atelier') {
      document.title = 'Client Atelier | jobbees';
    } else if (surface === 'specialist') {
      document.title = 'Human Specialist Desk | jobbees';
    } else {
      document.title = 'Access & Role Governance | jobbees';
    }
  }, [surface, currentPath, isNotFoundRoute]);

  // Synchronize direct /login and /register URL visits (and Back navigation) with AuthModal
  useEffect(() => {
    if (currentPath === ROUTES.LOGIN || currentPath === ROUTES.REGISTER) {
      void import('./components/layout/AuthModal');
    }
    if (authLoading) return;
    const prevPath = prevPathRef.current;
    prevPathRef.current = currentPath;

    const searchToken =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('resetToken') : null;
    if (searchToken && !authenticated) {
      setAuthModal({ open: true, mode: 'login' });
      return;
    }

    if (currentPath === ROUTES.LOGIN || currentPath === ROUTES.REGISTER) {
      if (authenticated) {
        navigateTo(ROUTES.ATELIER);
        setAuthModal((prev) => ({ ...prev, open: false }));
      } else {
        setAuthModal({
          open: true,
          mode: currentPath === ROUTES.LOGIN ? 'login' : 'register',
        });
      }
    } else if (prevPath === ROUTES.LOGIN || prevPath === ROUTES.REGISTER) {
      setAuthModal((prev) => (prev.open ? { ...prev, open: false } : prev));
    }
  }, [currentPath, authenticated, authLoading, navigateTo]);

  // Lenis smooth scroll integrated with GSAP ScrollTrigger (reduced-motion safe)
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || surface !== 'maison') return;

    const lenis = new Lenis({
      duration: 1.15,
      smoothWheel: true,
    });

    lenis.on('scroll', ScrollTrigger.update);
    const tick = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);

    return () => {
      gsap.ticker.remove(tick);
      lenis.destroy();
    };
  }, [surface]);

  // Modern Web Guidance: Sync aria-invalid and aria-describedby with :user-invalid across forms
  useEffect(() => {
    const flagged = new WeakSet<Element>();
    const linkError = (el: HTMLElement, shown: boolean) => {
      const errorId = el.dataset.error;
      if (!errorId) return;
      const ids = (el.getAttribute('aria-describedby') || '')
        .split(/\s+/)
        .filter((id) => id && id !== errorId);
      if (shown) ids.push(errorId);
      if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
      else el.removeAttribute('aria-describedby');
    };

    const syncAria = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return;
      if (!target.matches('input, select, textarea')) return;
      const invalid = target.matches(':user-invalid');
      if (invalid) {
        target.setAttribute('aria-invalid', 'true');
        linkError(target, true);
        flagged.add(target);
      } else if (flagged.has(target) || target.getAttribute('aria-invalid') !== 'true') {
        target.setAttribute('aria-invalid', 'false');
        linkError(target, false);
        flagged.delete(target);
      }
    };

    document.querySelectorAll('input, select, textarea').forEach((el) => syncAria(el));

    const onBlur = (e: FocusEvent) => syncAria(e.target);
    const onInput = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.hasAttribute('aria-invalid')) {
        syncAria(e.target);
      }
    };
    const onInvalid = (e: Event) => syncAria(e.target);

    document.addEventListener('blur', onBlur, true);
    document.addEventListener('input', onInput);
    document.addEventListener('invalid', onInvalid, true);

    return () => {
      document.removeEventListener('blur', onBlur, true);
      document.removeEventListener('input', onInput);
      document.removeEventListener('invalid', onInvalid, true);
    };
  }, [surface]);

  return (
    <>
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>

      <div className="scroll-progress-bar" aria-hidden="true" />

      <div aria-live="polite" className="visually-hidden">
        {statusMessage}
      </div>

      <SiteHeader
        onOpenAuth={(mode) => setAuthModal({ open: true, mode })}
      />

      <SessionExpiredBanner
        onOpenLogin={() => setAuthModal({ open: true, mode: 'login' })}
      />

      <main id="main-content" tabIndex={-1}>
        <Suspense
          fallback={
            <section className="workspace-shell" aria-busy="true">
              <div className="editorial-container">
                <p className="mono-index">Loading workspace view…</p>
              </div>
            </section>
          }
        >
          {isNotFoundRoute && <NotFoundView requestedPath={currentPath} />}

          {!isNotFoundRoute && surface === 'maison' && (
            <EditorialMaison
              onOpenAuth={(mode) => setAuthModal({ open: true, mode })}
              onOpenBilling={(planId) => setBillingModal({ open: true, planId })}
              onOpenConsultation={(serviceId) => setConsultModal({ open: true, serviceId })}
              onOpenLegal={(doc) => setLegalDoc(doc)}
            />
          )}

          {surface === 'atelier' && (
            <ProtectedView
              surface="atelier"
              onOpenAuth={(mode) => setAuthModal({ open: true, mode })}
            >
              <ClientAtelier
                onOpenBilling={(planId) => setBillingModal({ open: true, planId })}
                onOpenConsultation={() => setConsultModal({ open: true })}
              />
            </ProtectedView>
          )}

          {surface === 'specialist' && (
            <ProtectedView
              surface="specialist"
              onOpenAuth={(mode) => setAuthModal({ open: true, mode })}
            >
              <SpecialistDesk />
            </ProtectedView>
          )}

          {surface === 'admin' && (
            <ProtectedView
              surface="admin"
              onOpenAuth={(mode) => setAuthModal({ open: true, mode })}
            >
              <AdminConsole />
            </ProtectedView>
          )}
        </Suspense>
      </main>

      <Suspense fallback={null}>
        {authModal.open && (
          <AuthModal
            open={authModal.open}
            initialMode={authModal.mode}
            onClose={() => {
              setAuthModal((prev) => ({ ...prev, open: false }));
              if (currentPath === ROUTES.LOGIN || currentPath === ROUTES.REGISTER) {
                navigateTo(authenticated ? ROUTES.ATELIER : ROUTES.HOME);
              }
            }}
          />
        )}

        {billingModal.open && (
          <BillingModal
            open={billingModal.open}
            selectedTierId={billingModal.planId}
            onClose={() => setBillingModal((prev) => ({ ...prev, open: false }))}
            onRequireAuth={() => setAuthModal({ open: true, mode: 'login' })}
          />
        )}

        {consultModal.open && (
          <ConsultationModal
            open={consultModal.open}
            initialServiceId={consultModal.serviceId}
            onClose={() => setConsultModal({ open: false })}
            onRequireAuth={() => setAuthModal({ open: true, mode: 'login' })}
          />
        )}

        {legalDoc && <LegalSupportModal doc={legalDoc} onClose={() => setLegalDoc(null)} />}
      </Suspense>
    </>
  );
}

export default function App() {
  return (
    <JobbeesProvider>
      <JobbeesShell />
    </JobbeesProvider>
  );
}
