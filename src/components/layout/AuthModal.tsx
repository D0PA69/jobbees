import React, { useEffect, useState } from 'react';
import { REGION_SUPPORT_META } from '../../data/seedState';
import { useJobbees } from '../../context/JobbeesContext';
import { MarketRegion } from '../../types/jobbees';
import { ApiError, apiRequest } from '../../utils/apiClient';
import { handleTablistKeyDown } from '../../utils/tabKeyboard';
import { EditorialDialog } from './EditorialDialog';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  initialMode?: 'login' | 'register';
}

export function AuthModal({ open, onClose, initialMode = 'register' }: AuthModalProps) {
  const { region: activeRegion, login, register, announceStatus } = useJobbees();
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>(initialMode);
  const [resetStage, setResetStage] = useState<'request' | 'confirm'>('request');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [region, setRegion] = useState<MarketRegion>(activeRegion);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const tokenParam = params?.get('resetToken') || '';
    if (open && tokenParam.length >= 16) {
      setMode('reset');
      setResetStage('confirm');
      setResetToken(tokenParam);
    } else {
      setMode(initialMode);
      setResetStage('request');
    }
    setAuthError(null);
    setAuthNotice(null);
  }, [initialMode, open]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError(null);
    setAuthNotice(null);

    const form = e.currentTarget;
    if (!form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLElement>(':invalid');
      firstInvalid?.focus();
      announceStatus('Please check the highlighted form fields before continuing.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'reset') {
        if (resetStage === 'request') {
          const res = await apiRequest<{ accepted: boolean; message: string }>(
            '/api/auth/password-reset/request',
            {
              method: 'POST',
              body: JSON.stringify({ email }),
              skipExpiredHook: true,
            }
          );
          setAuthNotice(res.message);
          announceStatus(res.message);
        } else {
          const res = await apiRequest<{ reset: boolean; message: string }>(
            '/api/auth/password-reset/confirm',
            {
              method: 'POST',
              body: JSON.stringify({ token: resetToken, newPassword }),
              skipExpiredHook: true,
            }
          );
          setResetToken('');
          setNewPassword('');
          setResetStage('request');
          setMode('login');
          setAuthNotice(res.message);
          announceStatus(res.message);
        }
        return;
      }

      if (mode === 'register') {
        await register({ fullName, email, password, region });
      } else {
        await login({ email, password });
      }
      setPassword('');
      onClose();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Unable to complete authentication request right now.';
      setAuthError(msg);
      announceStatus(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <EditorialDialog
      open={open}
      onClose={onClose}
      title={
        mode === 'register'
          ? 'Create your career dossier'
          : mode === 'login'
          ? 'Sign in to jobbees'
          : 'Password recovery'
      }
    >
      <div
        role="tablist"
        aria-label="Account actions"
        className="editorial-tablist"
        style={{ marginBlockEnd: '1.5rem' }}
        onKeyDown={(e) => {
          const modes = ['register', 'login', 'reset'] as const;
          handleTablistKeyDown(e, modes.length, modes.indexOf(mode), (idx) => {
            setMode(modes[idx]);
            setAuthError(null);
            setAuthNotice(null);
          });
        }}
      >
        <button
          type="button"
          role="tab"
          tabIndex={mode === 'register' ? 0 : -1}
          aria-selected={mode === 'register'}
          className="editorial-tab"
          onClick={() => {
            setMode('register');
            setAuthError(null);
            setAuthNotice(null);
          }}
        >
          Register
        </button>
        <button
          type="button"
          role="tab"
          tabIndex={mode === 'login' ? 0 : -1}
          aria-selected={mode === 'login'}
          className="editorial-tab"
          onClick={() => {
            setMode('login');
            setAuthError(null);
            setAuthNotice(null);
          }}
        >
          Sign In
        </button>
        <button
          type="button"
          role="tab"
          tabIndex={mode === 'reset' ? 0 : -1}
          aria-selected={mode === 'reset'}
          className="editorial-tab"
          onClick={() => {
            setMode('reset');
            setAuthError(null);
            setAuthNotice(null);
          }}
        >
          Recovery
        </button>
      </div>

      {authError && (
        <div
          role="alert"
          style={{
            padding: '0.85rem 1rem',
            marginBlockEnd: '1.25rem',
            border: '1px solid var(--status-err)',
            backgroundColor: 'var(--status-err-bg)',
            color: 'var(--status-err)',
            fontSize: '0.9rem',
          }}
        >
          {authError}
        </div>
      )}

      {authNotice && (
        <div
          role="status"
          style={{
            padding: '0.85rem 1rem',
            marginBlockEnd: '1.25rem',
            border: '1px solid var(--status-ok)',
            backgroundColor: 'var(--status-ok-bg)',
            color: 'var(--status-ok)',
            fontSize: '0.9rem',
          }}
        >
          {authNotice}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate>
        {mode === 'register' && (
          <div className="field-group">
            <label htmlFor="auth-name" className="field-label">
              Full Name <span aria-hidden="true">*</span>
            </label>
            <input
              id="auth-name"
              name="fullName"
              type="text"
              className="field-control"
              autoComplete="name"
              required
              minLength={2}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              data-error="auth-name-err"
              placeholder="e.g. Priya Sharma"
            />
            <div id="auth-name-err" className="error-msg">
              Error: Enter your full name (at least 2 characters).
            </div>
          </div>
        )}

        {(mode !== 'reset' || resetStage === 'request') && (
          <div className="field-group">
            <label htmlFor="auth-email" className="field-label">
              Work or Personal Email <span aria-hidden="true">*</span>
            </label>
            <span id="auth-email-hint" className="field-hint">
              Used strictly for dossier updates and account security. Never sold or shared.
            </span>
            <input
              id="auth-email"
              name="email"
              type="email"
              className="field-control"
              autoComplete="username"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              aria-describedby="auth-email-hint"
              data-error="auth-email-err"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@domain.com"
            />
            <div id="auth-email-err" className="error-msg">
              Error: Enter a valid email address in the format name@example.com.
            </div>
          </div>
        )}

        {mode === 'reset' && resetStage === 'confirm' && (
          <>
            <div className="field-group">
              <label htmlFor="auth-reset-token" className="field-label">
                Verification Reset Token <span aria-hidden="true">*</span>
              </label>
              <input
                id="auth-reset-token"
                name="resetToken"
                type="text"
                className="field-control"
                autoComplete="one-time-code"
                required
                minLength={16}
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                data-error="auth-reset-token-err"
                placeholder="Paste your single-use verification token"
              />
              <div id="auth-reset-token-err" className="error-msg">
                Error: Enter the 16+ character single-use reset token from your recovery link.
              </div>
            </div>
            <div className="field-group">
              <label htmlFor="auth-reset-pass" className="field-label">
                New Password <span aria-hidden="true">*</span>
              </label>
              <input
                id="auth-reset-pass"
                name="newPassword"
                type={showPassword ? 'text' : 'password'}
                className="field-control"
                autoComplete="new-password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                data-error="auth-reset-pass-err"
              />
              <div id="auth-reset-pass-err" className="error-msg">
                Error: New password must be at least 8 characters.
              </div>
            </div>
          </>
        )}

        {mode !== 'reset' && (
          <div className="field-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="auth-pass" className="field-label">
                Password <span aria-hidden="true">*</span>
              </label>
              <button
                type="button"
                className="btn-editorial-outline btn-compact"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((prev) => !prev)}
                style={{ fontSize: '0.75rem' }}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <span id="auth-pass-hint" className="field-hint">
              Minimum 8 characters. Stored using salted scrypt hashing.
            </span>
            <input
              id="auth-pass"
              name="password"
              type={showPassword ? 'text' : 'password'}
              className="field-control"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              required
              minLength={8}
              aria-describedby="auth-pass-hint"
              data-error="auth-pass-err"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div id="auth-pass-err" className="error-msg">
              Error: Password must be at least 8 characters.
            </div>
          </div>
        )}

        {mode === 'register' && (
          <div className="field-group">
            <label htmlFor="auth-region" className="field-label">
              Primary Career Market
            </label>
            <select
              id="auth-region"
              name="region"
              className="field-control"
              value={region}
              onChange={(e) => setRegion(e.target.value as MarketRegion)}
            >
              {(Object.keys(REGION_SUPPORT_META) as MarketRegion[]).map((key) => (
                <option key={key} value={key}>
                  {REGION_SUPPORT_META[key].label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.75rem',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingBlockStart: '0.5rem',
          }}
        >
          {mode === 'reset' ? (
            <button
              type="button"
              className="btn-editorial-outline btn-compact"
              onClick={() => {
                setResetStage((prev) => (prev === 'request' ? 'confirm' : 'request'));
                setAuthError(null);
              }}
            >
              {resetStage === 'request' ? 'Have a verification code?' : 'Request reset link'}
            </button>
          ) : (
            <span />
          )}

          <button type="submit" className="btn-editorial" disabled={submitting}>
            {submitting
              ? 'Verifying...'
              : mode === 'register'
              ? 'Create Customer Account'
              : mode === 'login'
              ? 'Sign In'
              : resetStage === 'request'
              ? 'Send Recovery Link'
              : 'Update Password'}
          </button>
        </div>
      </form>
    </EditorialDialog>
  );
}
