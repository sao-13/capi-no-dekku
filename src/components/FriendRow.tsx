import type { ReactNode } from 'react';
import { Flame } from 'lucide-react';
import { plural } from '../lib/dates';
import type { Stats } from '../lib/social';
import './FriendRow.css';

export const hasStats = (s: Stats): boolean =>
  s.currentStreak !== null || s.level !== null || s.totalExp !== null || s.accuracy30d !== null || s.cards7d !== null;

/** One tag per stat the person shares; hidden stats leave no trace. */
export function StatTags({ stats }: { stats: Stats }) {
  return (
    <>
      {stats.currentStreak !== null && (
        <span className="tag">
          <Flame size={14} aria-hidden="true" />
          {stats.currentStreak > 0 ? `${stats.currentStreak}-day streak` : 'No streak'}
        </span>
      )}
      {stats.level !== null && (
        <span className="tag">
          Level {stats.level}
          {stats.totalExp !== null && ` · ${stats.totalExp} EXP`}
        </span>
      )}
      {stats.accuracy30d !== null && <span className="tag">{Math.round(stats.accuracy30d * 100)}% right (30 days)</span>}
      {stats.cards7d !== null && <span className="tag">{plural(stats.cards7d, 'card')} this week</span>}
    </>
  );
}

interface Props {
  name: string;
  username: string | null;
  /** Given for friends and circle members; pending requests have none. */
  stats?: Stats;
  /** Extra tags before the stats (Owner, You, Waiting). */
  tags?: ReactNode;
  actions?: ReactNode;
  /** A small picture before the name (the person's capybara). */
  avatar?: ReactNode;
}

/** A person in the friends list, requests or a circle. */
export function FriendRow({ name, username, stats, tags, actions, avatar }: Props) {
  const shared = stats ? hasStats(stats) : false;
  return (
    <li className="friend-row">
      {avatar && <span className="friend-row-avatar">{avatar}</span>}
      <div className="friend-row-main">
        <p className="friend-row-name">
          <span className="friend-row-display">{name}</span>
          {username && <span className="muted"> @{username}</span>}
        </p>
        {(tags || shared) && (
          <div className="friend-row-tags">
            {tags}
            {stats && <StatTags stats={stats} />}
          </div>
        )}
        {stats && !shared && <p className="muted friend-row-private">Keeps their stats private.</p>}
      </div>
      {actions && <div className="btn-row friend-row-actions">{actions}</div>}
    </li>
  );
}
