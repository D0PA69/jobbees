import { ROUTES } from '../../../shared/rbac';
import { useJobbees } from '../../context/JobbeesContext';

export function NotFoundView({ requestedPath }: { requestedPath: string }) {
  const { navigateTo } = useJobbees();

  return (
    <section
      className="section-band surface-ivory"
      aria-labelledby="not-found-heading"
      style={{ minBlockSize: 'calc(100dvh - var(--header-height))', display: 'grid', alignItems: 'center' }}
    >
      <div className="editorial-container" style={{ display: 'grid', gap: '1.5rem', justifyItems: 'start' }}>
        <span className="mono-index" style={{ color: 'var(--bronze-ink)' }}>
          HTTP 404 · PAGE NOT FOUND
        </span>
        <h1 id="not-found-heading" className="display-section">
          This route does not exist inside jobbees.
        </h1>
        <p className="body-copy" style={{ color: 'var(--text-on-light-muted)' }}>
          Requested path <code>{requestedPath}</code> could not be mapped to a public page or
          workspace route.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem' }}>
          <button
            type="button"
            className="btn-editorial"
            onClick={() => navigateTo(ROUTES.HOME)}
          >
            Return to Overview
          </button>
          <button
            type="button"
            className="btn-editorial-outline"
            onClick={() => navigateTo(ROUTES.LOGIN)}
          >
            Sign In to Workspace
          </button>
        </div>
      </div>
    </section>
  );
}
