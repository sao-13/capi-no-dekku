/**
 * Google Identity Services (Google's own sign-in button). The script loads only when a sign-in card
 * asks for it, once per page; any failure resolves null so the card shows its own button instead.
 */

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const LOAD_TIMEOUT_MS = 8000;

export interface GoogleCredentialResponse {
  credential?: string;
}

/** The part of `google.accounts.id` the sign-in card uses. */
export interface GoogleId {
  initialize(config: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    nonce: string;
    auto_select: boolean;
    cancel_on_tap_outside: boolean;
    use_fedcm_for_button: boolean;
  }): void;
  renderButton(parent: HTMLElement, options: Record<string, string | number>): void;
}

type GisWindow = Window & { google?: { accounts?: { id?: GoogleId } } };

const loaded = (): GoogleId | null => (window as GisWindow).google?.accounts?.id ?? null;

let loading: Promise<GoogleId | null> | null = null;

export function loadGoogleIdentity(): Promise<GoogleId | null> {
  const ready = loaded();
  if (ready) return Promise.resolve(ready);
  loading ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    const finish = (id: GoogleId | null) => {
      window.clearTimeout(timer);
      script.onload = script.onerror = null;
      resolve(id);
    };
    // A slow script stays in place (it may still arrive), but this page keeps the card's own button.
    const timer = window.setTimeout(() => finish(null), LOAD_TIMEOUT_MS);
    script.onload = () => finish(loaded());
    script.onerror = () => {
      // Lets a later sign-in card (back online, say) try again.
      script.remove();
      loading = null;
      finish(null);
    };
    document.head.append(script);
  });
  return loading;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(new Uint8Array(digest));
}

/** A fresh nonce: Google gets `hashed` (it goes into the ID token), Supabase gets `raw` to check it. */
export async function makeNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = hex(crypto.getRandomValues(new Uint8Array(32)));
  return { raw, hashed: await sha256Hex(raw) };
}
