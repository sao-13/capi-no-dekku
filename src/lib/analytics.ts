import type { BeforeSendEvent } from '@vercel/analytics/react';

/**
 * What Vercel Web Analytics may see of an address: the path only, with link secrets and record ids
 * swapped for placeholders. Query strings can hold a sign-in `code`, friend codes or invite tokens.
 */
export function cleanAnalyticsUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const path = url.pathname
    .replace(/^\/(share|join)\/[^/]+/i, '/$1/[token]')
    .replace(/^\/decks\/[^/]+/i, '/decks/[id]');
  return url.origin + path;
}

export function beforeSendAnalytics(event: BeforeSendEvent): BeforeSendEvent {
  return { ...event, url: cleanAnalyticsUrl(event.url) };
}
