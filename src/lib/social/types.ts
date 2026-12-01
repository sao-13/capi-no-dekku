/** Social rows as the client sees them (camelCase). Mapping from the SQL lives only in supabaseSocial.ts. */

/** Another person's stats; null means hidden by their settings (or not a friend yet). */
export interface Stats {
  currentStreak: number | null;
  level: number | null;
  totalExp: number | null;
  accuracy30d: number | null;
  cards7d: number | null;
}

/** What a person's capybara wears; the server's profiles_accessory_check lists the same ids. */
export const ACCESSORIES = ['none', 'flower', 'heart', 'tophat', 'bow', 'leaf', 'crown'] as const;
export type Accessory = (typeof ACCESSORIES)[number];
export const toAccessory = (v: unknown): Accessory => (ACCESSORIES as readonly unknown[]).includes(v) ? (v as Accessory) : 'none';

export interface FriendRow extends Stats {
  friendshipId: string;
  status: 'pending' | 'accepted' | 'blocked';
  direction: 'incoming' | 'outgoing' | null;
  displayName: string;
  username: string | null;
  accessory: Accessory;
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
  accessory: Accessory;
}

export type ProfilePatch = Partial<Pick<MyProfile, 'username' | 'searchable' | 'showStreak' | 'showLevel' | 'showAccuracy' | 'showWeeklyCards' | 'accessory'>>;

export interface MyStats {
  currentStreak: number;
  longestStreak: number;
  totalExp: number;
  level: number;
  accuracy30d: number | null;
  cards7d: number;
}

/** A circle's colour and Capi's look on it; circles_color_check and circles_mascot_check list the same ids. */
export const CIRCLE_COLORS = ['rust', 'navy', 'peach', 'tan'] as const;
export type CircleColor = (typeof CIRCLE_COLORS)[number];
export const CIRCLE_MASCOTS = ['flower', 'heart', 'sleepy', 'plain'] as const;
export type CircleMascot = (typeof CIRCLE_MASCOTS)[number];
export const toCircleColor = (v: unknown): CircleColor | null => ((CIRCLE_COLORS as readonly unknown[]).includes(v) ? (v as CircleColor) : null);
export const toCircleMascot = (v: unknown): CircleMascot => ((CIRCLE_MASCOTS as readonly unknown[]).includes(v) ? (v as CircleMascot) : 'plain');

export interface CircleStyle {
  color: CircleColor;
  mascot: CircleMascot;
}

export interface CircleSummary {
  id: string;
  name: string;
  /** null for circles made before colours existed. */
  color: CircleColor | null;
  mascot: CircleMascot;
}

export interface CircleMember extends Stats {
  memberId: string;
  displayName: string;
  username: string | null;
  accessory: Accessory;
  role: 'owner' | 'member';
  isMe: boolean;
}

export interface CircleDetail {
  id: string;
  name: string;
  color: CircleColor | null;
  mascot: CircleMascot;
  isOwner: boolean;
  inviteToken: string | null;
  members: CircleMember[];
}

/** get_circle_board: the circle streak, how many studied today, and this week's cards per member (null when hidden). */
export interface CircleBoard {
  streak: number;
  studiedToday: number;
  weekCards: Record<string, number | null>;
}

export interface CircleDeck {
  id: string;
  title: string;
  cardCount: number;
  sharedBy: string;
  isMine: boolean;
  canRemove: boolean;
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

export type ReportKind = 'friend' | 'circle_member' | 'circle' | 'deck_share' | 'circle_deck';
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
