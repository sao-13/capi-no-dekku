import { useEffect, useRef, type RefObject } from 'react';
import { CAPI_OFFER_50 } from '../content/messages';
import { OFFER_AT, PLAN_DEFAULTS, rootDeck } from '../lib/plan';
import { cardsInDeckTree } from '../lib/deckStats';
import { setDeckPlan } from '../lib/store';
import { ding } from '../lib/sound';
import './PlanSteps.css';
import type { AppData, Id } from '../lib/types';

/** The deck (top-level) that should get Capi's 50-card offer: a Just practicing deck that reached 50 cards. */
export function offerDeck(data: AppData, deckId: Id) {
  const root = rootDeck(data, deckId);
  const plan = root?.plan;
  if (!root || !plan || plan.style !== 'practice' || plan.offered50 || plan.paused) return undefined;
  return cardsInDeckTree(data, root.id).length >= OFFER_AT ? root : undefined;
}

/** Card studio: Capi offers to bring a big Just practicing deck in a few a day. Non-modal; Escape says no unless the focused control uses Escape itself. */
export function PlanOffer({ data, deckId, focusAfter }: { data: AppData; deckId: Id; focusAfter: RefObject<HTMLElement | null> }) {
  const deck = offerDeck(data, deckId);
  const box = useRef<HTMLDivElement>(null);
  const answer = (steady: boolean) => {
    if (!deck?.plan) return;
    // The offer unmounts with the answer; keep focus in the card maker instead of dropping it on the page.
    const hadFocus = !!box.current?.contains(document.activeElement);
    setDeckPlan(deck.id, steady ? { ...deck.plan, style: 'steady', newPerDay: PLAN_DEFAULTS.newPerDay, offered50: true } : { ...deck.plan, offered50: true });
    if (steady) ding();
    if (hadFocus) focusAfter.current?.focus();
  };

  // When it first shows, bring it on screen: it can land below the fold under a long card.
  const shownFor = deck?.id;
  useEffect(() => {
    if (!shownFor) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.current?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
  }, [shownFor]);

  useEffect(() => {
    if (!deck) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      // Leave Escape to whatever already uses it: dialogs and windows, a visitor's message, a card being edited,
      // menus and the date picker. Checked in the capture phase, before any of them has handled it and changed the page.
      if (document.querySelector('dialog[open], [aria-modal="true"], .visitor:not(.is-leaving)')) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('.card-row.is-editing, [role="menu"], .date-picker')) return;
      answer(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  return (
    <div className="plan-offer" role="status" ref={box}>
      {deck && (
        <>
          <p>
            <span className="visually-hidden">Capi says: </span>
            {CAPI_OFFER_50}
          </p>
          <div className="plan-offer-actions">
            <button type="button" className="btn btn-primary" onClick={() => answer(true)}>
              Yes, Steady learning
            </button>
            <button type="button" className="btn" onClick={() => answer(false)}>
              No, keep Just practicing
            </button>
          </div>
        </>
      )}
    </div>
  );
}
