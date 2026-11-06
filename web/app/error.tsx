"use client";

// anything that throws while rendering a page lands here instead of a blank screen
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="crash" role="alert">
      <span className="toast-kind">Error</span>
      <p>{error.message || "This page failed to load."}</p>
      {error.digest && <code>ref {error.digest}</code>}
      <button type="button" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
