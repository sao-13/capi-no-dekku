import { addCard, createDeck, uid } from './store';
import { putImage } from './images';
import { typeOf, variantsOf } from './srs';
import { CAPI_TUTORIAL } from '../content/messages';
import type { Card, CardType, Deck, Mask } from './types';

export const TUTORIAL_NAME = 'Tutorial Cards | Chemistry';

/** A labelled atom; the masks below cover its three labels. */
const ATOM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320">
<rect width="480" height="320" fill="#fffdf7"/>
<circle cx="150" cy="160" r="100" fill="none" stroke="#6b6158" stroke-width="2" stroke-dasharray="6 6"/>
<g stroke="#3b3330" stroke-width="2">
<circle cx="139" cy="149" r="13" fill="#d9534f"/><circle cx="161" cy="149" r="13" fill="#a7adb4"/>
<circle cx="139" cy="171" r="13" fill="#a7adb4"/><circle cx="161" cy="171" r="13" fill="#d9534f"/>
<circle cx="237" cy="210" r="9" fill="#3a78c2"/><circle cx="63" cy="110" r="9" fill="#3a78c2"/>
</g>
<g stroke="#3b3330" stroke-width="2"><line x1="173" y1="144" x2="312" y2="88"/><line x1="174" y1="172" x2="312" y2="172"/><line x1="245" y1="214" x2="312" y2="252"/></g>
<g font-family="Verdana, sans-serif" font-size="24" fill="#3b3330">
<text x="326" y="97">neutron</text><text x="326" y="181">proton</text><text x="326" y="261">electron</text>
</g>
</svg>`;

/** Fractions of the 480x320 picture, one box over each label. */
const MASK_BOXES: Omit<Mask, 'id'>[] = [
  { x: 320 / 480, y: 66 / 320, w: 150 / 480, h: 42 / 320, color: 'blue' },
  { x: 320 / 480, y: 150 / 320, w: 150 / 480, h: 42 / 320, color: 'clay' },
  { x: 320 / 480, y: 230 / 320, w: 150 / 480, h: 42 / 320, color: 'sage' },
];

/** One card of each type, in the order they are studied; CAPI_TUTORIAL has Capi's lines in the same order. */
const TUTORIAL_CARDS: { type: CardType; front: string; back: string; wrong?: string[] }[] = [
  { type: 'basic', front: 'What is the chemical symbol for gold?', back: '**Au**, from the Latin *aurum*.' },
  { type: 'reversed', front: '$Na$', back: 'Sodium' },
  {
    type: 'cloze',
    front: 'Atoms of the same element with different numbers of neutrons are called {{c1::isotopes::starts with i}}.',
    back: 'Carbon-12 and carbon-14 are both carbon, with 6 and 8 neutrons.',
  },
  { type: 'mcq', front: 'What is the pH of pure water at 25 °C?', back: '7', wrong: ['1', '10', '14'] },
  { type: 'typein', front: 'What gas do plants take in from the air to make their food?', back: 'carbon dioxide' },
  {
    type: 'occlusion',
    front: 'Name the hidden part of the atom.',
    back: 'Protons and neutrons sit in the nucleus; electrons move around it.',
  },
];

export const TUTORIAL_CARD_COUNT = TUTORIAL_CARDS.length;

let adding: Promise<Deck> | null = null;

/** Make the tutorial deck. Clicking twice while the picture is saved still makes one deck. */
export function addSampleDeck(): Promise<Deck> {
  adding ??= (async () => {
    const imageId = uid();
    // The image card needs its picture stored before the study screen asks for it.
    await putImage(imageId, new Blob([ATOM_SVG], { type: 'image/svg+xml' })).catch(() => undefined);
    const deck = createDeck({
      name: TUTORIAL_NAME,
      description: 'Six basic chemistry cards, one of each card type. Capi shows you how each one works.',
    });
    for (const c of TUTORIAL_CARDS) {
      addCard(deck.id, {
        type: c.type,
        front: c.front,
        back: c.back,
        ...(c.wrong && { wrong: c.wrong }),
        ...(c.type === 'occlusion' && {
          occlusion: { imageId, width: 480, height: 320, mode: 'hide-all', masks: MASK_BOXES.map((m) => ({ ...m, id: uid() })) },
        }),
      });
    }
    return deck;
  })().finally(() => {
    adding = null;
  });
  return adding;
}

/** What Capi says on a tutorial card, before or after the answer; null on any other card. */
export function tutorialLine(card: Card, variant: string, answered: boolean): string | null {
  const index = TUTORIAL_CARDS.findIndex((c) => c.type === typeOf(card) && c.front === card.front);
  const lines = CAPI_TUTORIAL[index];
  if (!lines?.length) return null;
  const pair = lines[Math.min(Math.max(variantsOf(card).indexOf(variant), 0), lines.length - 1)];
  return pair[answered ? 1 : 0];
}
