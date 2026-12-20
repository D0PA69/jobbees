import { useEffect, useRef, useState } from 'react';
import { Bell, Check, LogOut } from 'lucide-react';
import {
  canAccessAdminPanel,
  canAccessSpecialistDesk,
  ROLE_LABELS,
  ROUTES,
} from '../../../shared/rbac';
import { useJobbees } from '../../context/JobbeesContext';
import { AppSurface } from '../../types/jobbees';

interface SiteHeaderProps {
  onOpenAuth: (mode: 'login' | 'register') => void;
}

export function SiteHeader({ onOpenAuth }: SiteHeaderProps) {
  const {
    user,
    authenticated,
    surface,
    setSurface,
    setAtelierTab,
    reminders,
    markReminderDone,
    markAllRemindersRead,
    signOut,
  } = useJobbees();

  const headerRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const notifPopoverRef = useRef<HTMLDivElement>(null);
  const [isWide, setIsWide] = useState(true);

  const unreadCount = authenticated
    ? reminders.filter((r) => !r.read && !r.done).length
    : 0;
  const showSpecialistNav = Boolean(user && canAccessSpecialistDesk(user.role));
  const showAdminNav = Boolean(user && canAccessAdminPanel(user.role));

  // Modern Web Guidance responsive navbar measurement via ResizeObserver
  useEffect(() => {
    const header = headerRef.current;
    const inner = innerRef.current;
    const menu = menuRef.current;
    if (!header || !inner || !menu) return;

    let lastHeaderWidth = 0;

    const measure = () => {
      const wasOpen = menu.matches(':popover-open');
      header.classList.add('is-measuring');
      header.classList.add('is-wide');
      menu.removeAttribute('popover');

      const fits = inner.scrollWidth <= inner.clientWidth + 2;
      setIsWide(fits);

      if (fits) {
        header.classList.add('is-wide');
        menu.removeAttribute('popover');
      } else {
        header.classList.remove('is-wide');
        menu.setAttribute('popover', 'auto');
        if (wasOpen) {
          try {
            menu.showPopover();
          } catch {
            // Ignore if already open or unsupported
          }
        }
      }

      requestAnimationFrame(() => {
        header.classList.remove('is-measuring');
      });
    };

    measure();
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? window.innerWidth;
      if (!header.classList.contains('is-wide') && width <= lastHeaderWidth) {
        return;
      }
      lastHeaderWidth = width;
      measure();
    });
    ro.observe(header);
    ro.observe(menu);

    return () => ro.disconnect();
  }, [surface, authenticated, showSpecialistNav, showAdminNav, user?.role, user?.fullName, unreadCount]);

  const navigateSurface = (target: AppSurface) => {
    setSurface(target);
    if (!isWide && menuRef.current?.matches(':popover-open')) {
      try {
        menuRef.current.hidePopover();
      } catch {
        // Ignore
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const jumpToMaisonSection = (id: string) => {
    setSurface('maison');
    if (!isWide && menuRef.current?.matches(':popover-open')) {
      try {
        menuRef.current.hidePopover();
      } catch {
        // Ignore
      }
    }
    requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
    });
  };

  const isDarkSurface = surface === 'specialist' || surface === 'admin';

  return (
    <header
      ref={headerRef}
      className={`site-header is-wide ${isDarkSurface ? 'header--dark' : ''}`}
    >
      <div ref={innerRef} className="header-inner">
        <a
          href={ROUTES.HOME}
          className="site-logo"
          onClick={(e) => {
            e.preventDefault();
            navigateSurface('maison');
          }}
        >
          <span className="site-logo-mark" aria-hidden="true">
            <svg viewBox="0 0 28 28" width="24" height="24">
              <circle
                cx="14"
                cy="14"
                r="11"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
              />
              <circle cx="14" cy="14" r="5.5" fill="none" stroke="#C6A77B" strokeWidth="1.25" />
              <line x1="14" y1="1.5" x2="14" y2="26.5" stroke="#C6A77B" strokeWidth="1" />
            </svg>
          </span>
          <span>jobbees</span>
        </a>

        <nav className="site-nav" aria-label="Primary">
          <button
            type="button"
            className="menu-button"
            popoverTarget="site-menu"
            popoverTargetAction="toggle"
            aria-controls="site-menu"
          >
            <span>Menu</span>
          </button>

          <ul ref={menuRef} id="site-menu" className="site-menu">
            <li>
              <a
                href={ROUTES.HOME}
                className="nav-link"
                aria-current={surface === 'maison' ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  navigateSurface('maison');
                }}
              >
                Overview
              </a>
            </li>
            {surface === 'maison' && (
              <>
                <li>
                  <button
                    type="button"
                    className="nav-link"
                    onClick={() => jumpToMaisonSection('methodology')}
                  >
                    4-Step Craft
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="nav-link"
                    onClick={() => jumpToMaisonSection('pricing')}
                  >
                    Engagement
                  </button>
                </li>
              </>
            )}
            {authenticated && (
              <li>
                <a
                  href={ROUTES.ATELIER}
                  className="nav-link"
                  aria-current={surface === 'atelier' ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateSurface('atelier');
                  }}
                >
                  Client Atelier
                </a>
              </li>
            )}
            {showSpecialistNav && (
              <li>
                <a
                  href={ROUTES.SPECIALIST}
                  className="nav-link"
                  aria-current={surface === 'specialist' ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateSurface('specialist');
                  }}
                >
                  Specialist Desk
                </a>
              </li>
            )}
            {showAdminNav && (
              <li>
                <a
                  href={ROUTES.ADMIN}
                  className="nav-link"
                  aria-current={surface === 'admin' ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateSurface('admin');
                  }}
                >
                  Admin
                </a>
              </li>
            )}
            <li className="site-menu-mobile-utility">
              <div className="site-menu-mobile-divider" />
              {authenticated && user ? (
                <div className="site-menu-account-box">
                  <div
                    className="status-tag status-tag--accent"
                    title={`Verified role: ${ROLE_LABELS[user.role]}`}
                  >
                    {user.fullName} · {ROLE_LABELS[user.role]}
                  </div>
                  <button
                    type="button"
                    className="nav-link"
                    onClick={() => {
                      menuRef.current?.hidePopover?.();
                      setSurface('atelier');
                      setAtelierTab('overview');
                    }}
                  >
                    Reminders ({unreadCount})
                  </button>
                  <button
                    type="button"
                    className="header-utility-btn"
                    onClick={() => {
                      menuRef.current?.hidePopover?.();
                      void signOut();
                    }}
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>
              ) : (
                <div className="site-menu-account-box">
                  <button
                    type="button"
                    className="header-utility-btn"
                    onClick={() => {
                      menuRef.current?.hidePopover?.();
                      onOpenAuth('login');
                    }}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    className="btn-editorial btn-compact"
                    onClick={() => {
                      menuRef.current?.hidePopover?.();
                      onOpenAuth('register');
                    }}
                  >
                    Create Account
                  </button>
                </div>
              )}
            </li>
          </ul>
        </nav>

        <div className="header-actions">
          {authenticated && user ? (
            <>
              <button
                type="button"
                className="header-utility-btn header-reminders-btn"
                popoverTarget="reminders-popover"
                popoverTargetAction="toggle"
                aria-label={`Notifications and reminders (${unreadCount} unread)`}
              >
                <Bell size={14} aria-hidden="true" />
                <span className="header-reminders-label">Reminders</span>
                {unreadCount > 0 && <span className="notif-count">{unreadCount}</span>}
              </button>

              <div
                ref={notifPopoverRef}
                id="reminders-popover"
                popover="auto"
                className="notif-popover"
                aria-label="Notifications and reminders"
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    paddingBlockEnd: '0.75rem',
                    marginBlockEnd: '0.75rem',
                    borderBlockEnd: '1px solid var(--hairline-light)',
                  }}
                >
                  <strong style={{ fontSize: '0.92rem' }}>Notifications &amp; Reminders</strong>
                  <button
                    type="button"
                    className="btn-editorial-outline btn-compact"
                    style={{ minBlockSize: '32px', fontSize: '0.75rem' }}
                    onClick={() => void markAllRemindersRead()}
                  >
                    Mark all read
                  </button>
                </div>
                <ul
                  style={{
                    listStyle: 'none',
                    margin: 0,
                    padding: 0,
                    display: 'grid',
                    gap: '0.75rem',
                  }}
                >
                  {reminders.map((rem) => (
                    <li
                      key={rem.id}
                      style={{
                        paddingBlockEnd: '0.75rem',
                        borderBlockEnd: '1px solid var(--hairline-light)',
                        opacity: rem.done ? 0.55 : 1,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                          marginBlockEnd: '0.25rem',
                        }}
                      >
                        <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
                          {rem.category} · {rem.dueLabel}
                        </span>
                        <button
                          type="button"
                          onClick={() => void markReminderDone(rem.id)}
                          aria-label={rem.done ? `Reopen ${rem.title}` : `Complete ${rem.title}`}
                          style={{
                            background: 'transparent',
                            border: '1px solid var(--hairline-light-strong)',
                            cursor: 'pointer',
                            padding: '0.15rem 0.45rem',
                            fontSize: '0.72rem',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                          }}
                        >
                          <Check size={12} aria-hidden="true" />
                          {rem.done ? 'Done' : 'Clear'}
                        </button>
                      </div>
                      <div style={{ fontWeight: 500, fontSize: '0.9rem' }}>{rem.title}</div>
                      <div style={{ fontSize: '0.82rem', color: 'var(--text-on-light-muted)' }}>
                        {rem.detail}
                      </div>
                    </li>
                  ))}
                </ul>
                <div style={{ paddingBlockStart: '0.75rem' }}>
                  <button
                    type="button"
                    className="btn-editorial btn-compact"
                    style={{ width: '100%' }}
                    onClick={() => {
                      notifPopoverRef.current?.hidePopover?.();
                      setSurface('atelier');
                      setAtelierTab('overview');
                    }}
                  >
                    Open Full Progress Ledger
                  </button>
                </div>
              </div>

              <span
                className="status-tag status-tag--accent header-desktop-only"
                title={`Verified role: ${ROLE_LABELS[user.role]}`}
              >
                {user.fullName.split(' ')[0]} · {ROLE_LABELS[user.role]}
              </span>

              <button
                type="button"
                className="header-utility-btn header-desktop-only"
                onClick={() => void signOut()}
                aria-label="Sign out"
              >
                <LogOut size={14} aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="header-utility-btn header-signin-btn"
                onClick={() => onOpenAuth('login')}
              >
                Sign In
              </button>
              <button
                type="button"
                className="btn-editorial btn-compact header-register-desktop"
                onClick={() => onOpenAuth('register')}
              >
                Register
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
