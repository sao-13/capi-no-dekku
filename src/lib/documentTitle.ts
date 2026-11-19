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
