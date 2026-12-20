import React, { useEffect, useState } from 'react';
import { REGION_SUPPORT_META } from '../../data/seedState';
import { useJobbees } from '../../context/JobbeesContext';
import { MarketRegion } from '../../types/jobbees';
import { ApiError } from '../../utils/apiClient';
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
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [region, setRegion] = useState<MarketRegion>(activeRegion);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
    setAuthError(null);
  }, [initialMode, open]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError(null);

    if (mode === 'reset') {
      setAuthError(
        'Self-service email password reset requires configuring an external transactional email provider (such as Resend) on the server.'
      );
      return;
    }

    const form = e.currentTarget;
    if (!form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLElement>(':invalid');
      firstInvalid?.focus();
      announceStatus('Please check the highlighted form fields before continuing.');
      return;
    }

    setSubmitting(true);
    try {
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
          : 'Unable to authenticate with the server right now.';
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
                style={{ minBlockSize: '34px', fontSize: '0.75rem' }}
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
            justifyContent: 'flex-end',
            alignItems: 'center',
            paddingBlockStart: '0.5rem',
          }}
        >
          <button type="submit" className="btn-editorial" disabled={submitting}>
            {submitting
              ? 'Verifying...'
              : mode === 'register'
              ? 'Create Customer Account'
              : mode === 'login'
              ? 'Sign In'
              : 'Check Recovery Status'}
          </button>
        </div>
      </form>
    </EditorialDialog>
  );
}
