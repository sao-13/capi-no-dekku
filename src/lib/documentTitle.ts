// One owner for document.title: the Pomodoro countdown wins while it shows, else the route title.
export const BASE = 'Capi’s Deck';

let routeTitle = BASE;
let timerTitle: string | null = null;

function apply() {
  if (typeof document === 'undefined') return;
  document.title = timerTitle ?? routeTitle;
}

export function pageTitle(part?: string) {
  return part ? `${part} – ${BASE}` : BASE;
}

export function setRouteTitle(title: string) {
  routeTitle = title;
  apply();
}

export function setTimerTitle(title: string | null) {
  timerTitle = title;
  apply();
}

/** The page's canonical address, for the pages search engines may index (src/lib/seo.ts); removed everywhere else. */
export function setCanonical(url: string | null) {
  if (typeof document === 'undefined') return;
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!url) return link?.remove();
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.append(link);
  }
  link.href = url;
}
