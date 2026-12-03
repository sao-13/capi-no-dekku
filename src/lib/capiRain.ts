// Asks the App-level <CapiRain> to drop a curtain of capybaras and change page behind it.
export const CAPI_RAIN_EVENT = 'capi:rain';

export function rainTo(path: string) {
  window.dispatchEvent(new CustomEvent<string>(CAPI_RAIN_EVENT, { detail: path }));
}
