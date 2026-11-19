import { useSyncExternalStore } from 'react';

/** Guest profile. Synchronous (localStorage) so the name renders on first paint. */
export interface Profile {
  displayName: string;
}

export const PROFILE_KEY = 'margin:profile';
/** What the server calls someone without a name. */
export const DEFAULT_NAME = 'Learner';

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

export const shownName = (p: Profile = profile): string => p.displayName.trim() || DEFAULT_NAME;

// Same rules as the server's name_allowed, minus the word list.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function checkDisplayName(name: string): { ok: true; name: string } | { ok: false; message: string } {
  const trimmed = name.trim();
  const length = [...trimmed].length;
  if (length < 1 || length > 40) return { ok: false, message: 'Use 1 to 40 characters.' };
  if (CONTROL.test(trimmed)) return { ok: false, message: 'Use letters, numbers and spaces only.' };
  return { ok: true, name: trimmed };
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
