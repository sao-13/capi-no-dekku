/**
 * Set once the landing page was shown. Until then (and before any data was saved), the inline
 * script in index.html opens `/welcome` instead of Home when someone visits `/`.
 */
export const WELCOMED_KEY = 'margin:welcomed';

export function markWelcomed(): void {
  try {
    localStorage.setItem(WELCOMED_KEY, '1');
  } catch {
    // Storage blocked: `margin:storage` usually still marks the browser as a returning one.
  }
}
