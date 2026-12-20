import { useEffect, useState } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { JobbeesProvider, useJobbees } from './context/JobbeesContext';
import { PlanId } from './types/jobbees';
import { SiteHeader } from './components/layout/SiteHeader';
import { AuthModal } from './components/layout/AuthModal';
import { BillingModal, ConsultationModal } from './components/layout/BillingAndConsultModals';
import { LegalDocKind, LegalSupportModal } from './components/layout/LegalSupportModal';
import { EditorialMaison } from './components/maison/EditorialMaison';
import { ClientAtelier } from './components/atelier/ClientAtelier';
import { SpecialistDesk } from './components/specialist/SpecialistDesk';
import { AdminConsole } from './components/admin/AdminConsole';
import {
  ProtectedView,
  SessionExpiredBanner,
} from './components/auth/ProtectedView';
import { ROUTES } from '../shared/rbac';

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

  // Update page title when switching application views
  useEffect(() => {
    if (currentPath === ROUTES.LOGIN) {
      document.title = 'Sign In | jobbees';
    } else if (currentPath === ROUTES.REGISTER) {
      document.title = 'Create Account | jobbees';
    } else if (surface === 'maison') {
      document.title = 'jobbees — Career Stewardship & Specialist Execution';
    } else if (surface === 'atelier') {
      document.title = 'Client Atelier | jobbees';
    } else if (surface === 'specialist') {
      document.title = 'Human Specialist Desk | jobbees';
    } else {
      document.title = 'Access & Role Governance | jobbees';
    }
  }, [surface, currentPath]);

  // Synchronize direct /login and /register URL visits with AuthModal
  useEffect(() => {
    if (authLoading) return;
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
        {surface === 'maison' && (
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
      </main>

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

      <BillingModal
        open={billingModal.open}
        selectedTierId={billingModal.planId}
        onClose={() => setBillingModal((prev) => ({ ...prev, open: false }))}
        onRequireAuth={() => setAuthModal({ open: true, mode: 'login' })}
      />

      <ConsultationModal
        open={consultModal.open}
        initialServiceId={consultModal.serviceId}
        onClose={() => setConsultModal({ open: false })}
        onRequireAuth={() => setAuthModal({ open: true, mode: 'login' })}
      />

      <LegalSupportModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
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
