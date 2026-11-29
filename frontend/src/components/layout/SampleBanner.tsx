import { Link } from 'react-router-dom';
import { isSampleMode, setSampleMode } from '@/chain/sample';

/** Always visible while sample data is on, so it can never be mistaken for the real contract. */
export function SampleBanner() {
  if (!isSampleMode()) return null;
  return (
    <div role="status" className="border-b border-warning/50 bg-warning/10">
      <div className="page flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <p className="min-w-0">
          <strong>Sample data.</strong> Made-up tenders in your browser. Nothing here is on the chain.
        </p>
        <span className="flex flex-none items-center gap-3">
          <Link to="/demo" className="text-accent underline underline-offset-4">
            Watch the demo
          </Link>
          <button
            type="button"
            className="rounded-md border border-border px-2.5 py-1 hover:border-accent"
            onClick={() => {
              setSampleMode(false);
              window.location.assign(window.location.pathname);
            }}
          >
            Switch to the real contract
          </button>
        </span>
      </div>
    </div>
  );
}
