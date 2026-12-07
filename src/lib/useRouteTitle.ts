import { useEffect } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { useData } from './store';
import { pageTitle, setRouteTitle } from './documentTitle';
import { shareNameHint } from './nameFilter';

const STATIC: Record<string, string | undefined> = {
  '/welcome': 'Welcome',
  '/decks': 'My decks',
  '/study': 'Study',
  '/studio': 'Card studio',
  '/import': 'Card studio',
  '/progress': 'Progress',
  '/friends': 'My Friends',
  '/customize': 'Customizations',
  '/privacy': 'Privacy',
  '/terms': 'Terms',
};

export function useRouteTitle() {
  const { pathname, search } = useLocation();
  const { decks } = useData();

  let title: string;
  const session = matchPath('/decks/:deckId/:mode', pathname);
  const deckMatch = session ?? matchPath('/decks/:deckId', pathname);
  if (/^\/*$/.test(pathname)) {
    title = pageTitle();
  } else if (matchPath('/share/:token', pathname)) {
    // Never the token: titles end up in history and tab lists.
    const name = shareNameHint(new URLSearchParams(search).get('d'));
    title = pageTitle(name ? `Shared deck: ${name}` : 'Shared deck');
  } else if (matchPath('/join/:token', pathname)) {
    title = pageTitle('Circle invite');
  } else if (deckMatch && (!session || session.params.mode === 'study' || session.params.mode === 'quiz')) {
    const deck = decks.find((d) => d.id === deckMatch.params.deckId);
    if (!deck) title = pageTitle('Deck not found');
    else if (session?.params.mode === 'study') title = pageTitle(`Study: ${deck.name}`);
    else if (session?.params.mode === 'quiz') title = pageTitle(`Quiz: ${deck.name}`);
    else title = pageTitle(deck.name);
  } else {
    // Routes match case-insensitively and ignore a trailing slash.
    const key = pathname.replace(/\/+$/, '').toLowerCase();
    title = pageTitle(STATIC[key] ?? 'Page not found');
  }

  useEffect(() => setRouteTitle(title), [title]);
}
