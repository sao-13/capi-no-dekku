import { useSyncExternalStore } from 'react';
import { checkName } from './nameFilter';

/** Guest profile. Synchronous (localStorage) so the name renders on first paint. */
export interface Profile {
  displayName: string;
}

export const PROFILE_KEY = 'margin:profile';
/** Shown for someone who hasn't picked a name. */
export const DEFAULT_NAME = 'cutiepatootie';
/** What the server calls someone without a name; copied here at sign-in, so it also counts as no name. */
export const SERVER_DEFAULT_NAME = 'Learner';

function read(): Profile {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null') as Partial<Profile> | null;
    return { displayName: typeof raw?.displayName === 'string' ? raw.displayName : '' };
  } catch {
    return { displayName: '' };
  }
}

let profile: Profile = read();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== PROFILE_KEY) return;
    profile = read();
    emit();
  });
}

export const getProfile = (): Profile => profile;

export const shownName = (p: Profile = profile): string => {
  const name = p.displayName.trim();
  return name && name !== SERVER_DEFAULT_NAME ? name : DEFAULT_NAME;
};

/** The server's name_allowed rules (nameFilter.ts), including the word list. */
export function checkDisplayName(name: string): { ok: true; name: string } | { ok: false; message: string } {
  const checked = checkName(name);
  return checked.ok ? { ok: true, name: checked.value } : checked;
}

export function setDisplayName(name: string): { ok: true } | { ok: false; message: string } {
  const checked = checkDisplayName(name);
  if (!checked.ok) return checked;
  if (checked.name === profile.displayName) return { ok: true };
  profile = { displayName: checked.name };
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Storage full or blocked: the name lasts for this visit.
  }
  emit();
  return { ok: true };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useProfile(): Profile {
  return useSyncExternalStore(subscribe, getProfile);
}
