import { useRef, useState } from 'react';
import { Check, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import { CardEditor } from './CardEditor';
import { CardSummary } from './CardContent';
import { draftFromCard, draftToInput, validateDraft, type CardDraft } from '../lib/draft';
import { plainText } from '../lib/markup';
import { updateCard } from '../lib/store';
import { CATEGORY_LABEL, TYPE_LABEL, typeOf, type CardCategory } from '../lib/srs';
import type { Card } from '../lib/types';

const CATEGORY_TAG: Record<CardCategory, string> = { new: '', easy: ' is-mastered', recall: '', weak: ' is-due' };

/** A card in a list (deck page, Card studio history) that edits in place. Without a category it shows no tag or reset. */
export function CardRow({
  card,
  category,
  onReset,
  onDelete,
  stubborn,
  onBringBack,
  className = '',
}: {
  card: Card;
  category?: CardCategory;
  onReset?: () => void;
  /** Under a study plan: a card that keeps slipping is marked, or set aside with a way back. */
  stubborn?: 'aside' | 'mark';
  onBringBack?: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<CardDraft>(() => draftFromCard(card));
  const [error, setError] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const type = typeOf(card);
  const label = plainText(card.front).slice(0, 60) || TYPE_LABEL[type];

  async function save() {
    const problem = validateDraft(draft);
    if (problem) {
      setError(problem);
      return;
    }
    updateCard(card.id, await draftToInput(draft));
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }

  function cancel() {
    setDraft(draftFromCard(card));
    setError(null);
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }

  if (editing) {
    return (
      <li
        className="card-row is-editing"
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
        }}
      >
        <CardEditor idPrefix={`edit-${card.id}`} value={draft} onChange={setDraft} onSubmit={save} error={error} autoFocus />
        <div className="btn-row">
          <button type="button" className="btn btn-primary btn-sm" onClick={save}>
            <Check size={14} aria-hidden="true" />
            Save card
          </button>
          <button type="button" className="btn btn-sm" onClick={cancel}>
            <X size={14} aria-hidden="true" />
            Cancel
          </button>
          {draft.type !== type && <p className="field-hint">Changing the type keeps this card’s review history.</p>}
        </div>
      </li>
    );
  }

  return (
    <li className={`card-row${className ? ` ${className}` : ''}`}>
      <CardSummary card={card} />
      <div className="card-meta">
        {type !== 'basic' && <span className="tag">{TYPE_LABEL[type]}</span>}
        {category && (
          <span className={`tag${CATEGORY_TAG[category]}`}>
            <span className="tag-dot" aria-hidden="true" />
            {CATEGORY_LABEL[category]}
          </span>
        )}
        {stubborn && <span className="tag is-due">{stubborn === 'aside' ? 'Set aside' : 'Stubborn'}</span>}
        {stubborn === 'aside' && onBringBack && (
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Bring back: ${label}`}
            onClick={() => {
              onBringBack();
              requestAnimationFrame(() => editButton.current?.focus());
            }}
          >
            Bring back
          </button>
        )}
        <button
          ref={editButton}
          type="button"
          className="icon-btn"
          aria-label={`Edit card: ${label}`}
          title="Edit"
          onClick={() => {
            setDraft(draftFromCard(card));
            setEditing(true);
          }}
        >
          <Pencil size={16} aria-hidden="true" />
        </button>
        {category && category !== 'new' && onReset && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Reset this card to new"
            title="Reset to new"
            onClick={() => {
              onReset();
              // The reset button leaves with the card's studied state, and a filter may hide the whole row.
              requestAnimationFrame(() => (editButton.current ?? document.getElementById('cards-heading'))?.focus());
            }}
          >
            <RotateCcw size={16} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="icon-btn danger" aria-label={`Delete card: ${label}`} title="Delete" onClick={onDelete}>
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}
