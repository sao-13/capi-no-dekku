/**
 * Client copy of the server's name rules (`private.name_allowed`, `private.blocked_words` in
 * supabase/migrations/20261119000100_base_profiles.sql). The server stays the authority; this
 * only saves a round trip and shows the same messages.
 */

// Same words and order as the SQL seed; nameFilter.test.ts checks they haven't drifted.
export const BLOCKED_WORDS: readonly string[] = [
  'fuck', 'shit', 'cunt', 'bitch', 'whore', 'slut', 'faggot',
  'nigger', 'nigga', 'retard', 'porn', 'hentai', 'nazi',
  'putangina', 'tangina', 'kantot', 'pakyu',
];

export const NAME_MAX = 40;
export const REPORT_DETAILS_MAX = 500;

export type NameProblem = 'length' | 'control' | 'word';

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const USERNAME = /^[a-z0-9_]{3,20}$/;

// translate(lower(t), '_.-*', '') then a substring check: blocks some innocent names too, like the server.
function hasBlockedWord(text: string): boolean {
  const flat = text.toLowerCase().replace(/[_.\-*]/g, '');
  return BLOCKED_WORDS.some((word) => flat.includes(word));
}

export function nameProblem(raw: string): NameProblem | null {
  const t = raw.trim();
  const length = [...t].length;
  if (length < 1 || length > NAME_MAX) return 'length';
  if (CONTROL.test(t)) return 'control';
  if (hasBlockedWord(t)) return 'word';
  return null;
}

/** The share link's title, as `create_deck_share` makes it: trim, first 40 characters, trim. */
export function shareTitle(deckName: string): string {
  return [...deckName.trim()].slice(0, NAME_MAX).join('').trim();
}

/** The deck name a share link carries in `?d=`. Anyone can edit it, so it only shows until the real name loads. */
export function shareNameHint(raw: string | null): string | null {
  if (!raw) return null;
  const title = shareTitle(raw);
  return nameProblem(title) ? null : title;
}

const NAME_MESSAGES: Record<NameProblem, string> = {
  length: 'Use 1 to 40 characters.',
  control: 'Use letters, numbers and spaces only.',
  word: 'Try a different name.',
};

export function checkName(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const problem = nameProblem(raw);
  return problem ? { ok: false, message: NAME_MESSAGES[problem] } : { ok: true, value: raw.trim() };
}

export function usernameProblem(raw: string): 'shape' | 'word' | null {
  const t = raw.trim().toLowerCase();
  if (!USERNAME.test(t)) return 'shape';
  if (hasBlockedWord(t)) return 'word';
  return null;
}

export function checkUsername(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const problem = usernameProblem(raw);
  if (problem === 'shape') return { ok: false, message: 'Use 3 to 20 lowercase letters, numbers or underscores.' };
  if (problem === 'word') return { ok: false, message: 'Try a different username.' };
  return { ok: true, value: raw.trim().toLowerCase() };
}
