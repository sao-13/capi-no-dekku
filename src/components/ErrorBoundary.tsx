import { Component, type ReactNode } from 'react';

/** Without this, any render error (or a page chunk that fails to download) leaves a white screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="page" style={{ maxWidth: 560, margin: '0 auto', padding: 'var(--s5) var(--s3)' }} role="alert">
        <h1>Something went wrong</h1>
        <p>Your decks are still saved in this browser. Reload the page to try again.</p>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </main>
    );
  }
}
