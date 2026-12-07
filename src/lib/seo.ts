/**
 * What search engines and link previews are told about the site. No DOM here: the build
 * (scripts/prerender.mjs) reads it in Node to write the public pages, robots.txt and the sitemap.
 */

/** The live address. Change it here when the site moves to its own domain. */
export const SITE_URL = 'https://capis-deck.vercel.app';

export const SITE_NAME = 'Capi’s Deck';

export interface PublicPage {
  /** Lower case, no trailing slash. */
  path: string;
  title: string;
  description: string;
}

/** Pages that are built as static HTML, listed in the sitemap and open to search engines. Everything else is noindex (vercel.json). */
export const PUBLIC_PAGES: PublicPage[] = [
  {
    path: '/welcome',
    title: 'Capi’s Deck – Free Flashcard App with Spaced Repetition',
    description:
      'Free flashcard app with spaced repetition. Import Anki and Quizlet decks, turn your PDFs and notes into cards, and study offline. No account needed.',
  },
  {
    path: '/privacy',
    title: 'Privacy Policy – Capi’s Deck, the Free Flashcard App',
    description:
      'What Capi’s Deck keeps and where. Without an account, your decks and answers stay in your browser. Signing in backs up your decks so they sync across devices.',
  },
  {
    path: '/terms',
    title: 'Terms of Use – Capi’s Deck, the Free Flashcard App',
    description:
      'The rules for using Capi’s Deck, a free flashcard app: it’s offered as is, what you make is yours, be kind with what you share, and keep a backup.',
  },
];

/** The landing page stands for the whole site: `/` shows it to first-time visitors, search engines included. */
export const LANDING = PUBLIC_PAGES[0];

export const publicPage = (pathname: string) => {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  return PUBLIC_PAGES.find((p) => p.path === path);
};

/** JSON-LD for the landing page. Only facts that are true of the app: no ratings, reviews or user counts. */
export function structuredData() {
  const org = `${SITE_URL}/#organization`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': org,
        name: SITE_NAME,
        url: `${SITE_URL}${LANDING.path}`,
        logo: `${SITE_URL}/icons/icon-512.png`,
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        name: SITE_NAME,
        alternateName: ['Capis Deck', 'カピのデッキ'],
        url: `${SITE_URL}${LANDING.path}`,
        inLanguage: 'en',
        publisher: { '@id': org },
      },
      {
        '@type': 'WebApplication',
        '@id': `${SITE_URL}/#app`,
        name: SITE_NAME,
        url: `${SITE_URL}${LANDING.path}`,
        description: LANDING.description,
        image: `${SITE_URL}/og.png`,
        applicationCategory: 'EducationalApplication',
        operatingSystem: 'Any (runs in a web browser)',
        browserRequirements: 'Requires JavaScript',
        inLanguage: 'en',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        featureList: [
          'Spaced repetition study plans',
          'Basic, reversed, cloze, image occlusion, multiple choice and type-in cards',
          'Import Anki decks (.apkg and .colpkg) and Quizlet or CSV text',
          'Make cards from PDF, Word, image and text files',
          'Works offline as an installable web app',
          'Study as a guest without an account',
          'Quizzes, streaks, a study calendar and a Pomodoro timer',
        ],
        publisher: { '@id': org },
      },
    ],
  };
}
