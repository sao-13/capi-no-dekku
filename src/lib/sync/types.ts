import type { CardType, Occlusion, Srs, StudyPlan } from '../types';

export type SyncTable = 'decks' | 'cards' | 'card_progress';

/** ts: `server_updated_at` exactly as the server returned it (never passed through Date). */
export interface Cursor {
  ts: string;
  id: string;
}

/** Rows as `sync_push` takes them and pulls return them: snake_case, ISO 8601 timestamps. */
export interface RemoteDeck {
  id: string;
  parent_id: string | null;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** The study plan (top-level decks). Missing or null on rows from before plans: a pull then keeps the local plan. */
  plan?: StudyPlan | null;
  /** Pulled rows only. */
  server_updated_at?: string;
}

export interface RemoteCard {
  id: string;
  deck_id: string;
  type: CardType;
  front: string;
  back: string;
  occlusion: Occlusion | null;
  wrong: string[] | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  server_updated_at?: string;
}

export interface RemoteProgress {
  card_id: string;
  srs: Srs;
  variant_srs: Record<string, Srs>;
  updated_at: string;
  deleted_at: string | null;
  server_updated_at?: string;
}

export type RemoteRow = RemoteDeck | RemoteCard | RemoteProgress;

export interface PushBatch {
  decks: RemoteDeck[];
  cards: RemoteCard[];
  progress: RemoteProgress[];
}

export interface PushCounts {
  decks: number;
  cards: number;
  progress: number;
}

export interface DailyStatRow {
  day: string;
  cards_reviewed: number;
  correct: number;
  quizzes: number;
}

export type RemoteErrorKind = 'network' | 'auth' | 'invalid' | 'fk' | 'limit' | 'claimed' | 'other';

export class RemoteError extends Error {
  constructor(
    readonly kind: RemoteErrorKind,
    message: string = kind,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'RemoteError';
  }
}

/** By shape, not instanceof: a RemoteStore may come from another copy of this module (tests load one per device). */
export const isRemoteError = (error: unknown): error is RemoteError =>
  error instanceof Error && error.name === 'RemoteError' && typeof (error as RemoteError).kind === 'string';
