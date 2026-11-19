/** Social rows as the client sees them (camelCase). Mapping from the SQL lives only in supabaseSocial.ts. */

/** Another person's stats; null means hidden by their settings (or not a friend yet). */
export interface Stats {
  currentStreak: number | null;
  level: number | null;
  totalExp: number | null;
  accuracy30d: number | null;
  cards7d: number | null;
}

export interface FriendRow extends Stats {
  friendshipId: string;
  status: 'pending' | 'accepted' | 'blocked';
  direction: 'incoming' | 'outgoing' | null;
  displayName: string;
  username: string | null;
}

export interface MyProfile {
  displayName: string;
  username: string | null;
  searchable: boolean;
  friendCode: string;
  showStreak: boolean;
  showLevel: boolean;
  showAccuracy: boolean;
  showWeeklyCards: boolean;
}

export type ProfilePatch = Partial<Pick<MyProfile, 'username' | 'searchable' | 'showStreak' | 'showLevel' | 'showAccuracy' | 'showWeeklyCards'>>;

export interface MyStats {
  currentStreak: number;
  longestStreak: number;
  totalExp: number;
  level: number;
  accuracy30d: number | null;
  cards7d: number;
}

export interface CircleSummary {
  id: string;
  name: string;
}

export interface CircleMember extends Stats {
  memberId: string;
  displayName: string;
  username: string | null;
  role: 'owner' | 'member';
  isMe: boolean;
}

export interface CircleDetail {
  id: string;
  name: string;
  isOwner: boolean;
  inviteToken: string | null;
  members: CircleMember[];
}

export interface DeckShare {
  id: string;
  deckId: string;
  title: string;
  token: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface SharedDeck {
  deck: { name: string; description: string };
  subDecks: { key: string; name: string; description: string }[];
  cards: { deckKey: string | null; type: string; front: string; back: string; wrong: string[] | null }[];
}

export type ReportKind = 'friend' | 'circle_member' | 'circle' | 'deck_share';
export type ReportReason = 'spam' | 'harassment' | 'inappropriate_name' | 'inappropriate_content' | 'other';

export interface ReportInput {
  kind: ReportKind;
  ref: string | null;
  reason: ReportReason;
  details?: string;
  token?: string;
}

export type SocialErrorKind = 'offline' | 'auth' | 'invalid' | 'not_found' | 'limit' | 'other';

export class SocialError extends Error {
  constructor(
    readonly kind: SocialErrorKind,
    message: string = kind,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'SocialError';
  }
}

/** By shape, not instanceof: tests load more than one copy of this module. */
export const isSocialError = (error: unknown): error is SocialError =>
  error instanceof Error && error.name === 'SocialError' && typeof (error as SocialError).kind === 'string';
