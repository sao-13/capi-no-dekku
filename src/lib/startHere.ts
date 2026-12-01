import { useSyncExternalStore } from 'react';

/** Friends "Start here": whether the friend code or invite link was copied on this device. */
export const START_HERE_KEY = 'margin:friends:start';

function read(): boolean {
  try {
    return (JSON.parse(localStorage.getItem(START_HERE_KEY) ?? 'null') as { sharedCode?: unknown } | null)?.sharedCode === true;
  } catch {
    return false;
  }
}

let sharedCode = typeof localStorage === 'undefined' ? false : read();
const listeners = new Set<() => void>();

export function markCodeShared(): void {
  if (sharedCode) return;
  sharedCode = true;
  try {
    localStorage.setItem(START_HERE_KEY, JSON.stringify({ sharedCode: true }));
  } catch {
    // Storage full: the step stays ticked for this visit.
  }
  for (const listener of listeners) listener();
}

export const codeShared = (): boolean => sharedCode;

export function useCodeShared(): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, codeShared);
}
