import { useSyncExternalStore } from 'react';
import { getImage, putImage } from './images';

/** Look-and-feel choices from the Customizations page. Applied as data attributes on <html>. */

export type ThemePref = 'light' | 'dark' | 'midnight' | 'system';
export type FontPref = 'storybook' | 'arcade' | 'soft';
export type WallpaperId = 'snow' | 'meadow' | 'autumn' | 'night' | 'sailboat' | 'harbour' | 'stripes' | 'blush' | 'sage' | 'blue';
export type WallpaperPref = WallpaperId | 'none' | 'custom';
/** live: a painting with motion drawn over it (components/LiveWallpaper); pixel: pixel art, kept sharp. */
export type WallpaperKind = 'live' | 'pixel' | 'paint' | 'color';

export interface Settings {
  theme: ThemePref;
  font: FontPref;
  wallpaper: WallpaperPref;
  /** Keep a custom wallpaper's pixels sharp when it's scaled up (good for pixel art). */
  sharpCustom: boolean;
  /** How see-through the page panels are: 0 is glass, 50 the theme's default, 100 solid. */
  panelOpacity: number;
  /** The sidebar (and the phone bars) as frosted glass over the wallpaper. */
  glassSidebar: boolean;
  doodles: boolean;
  /** A short ding on every correct answer. */
  ding: boolean;
  /** Capi the capybara wandering along the bottom of the page. */
  capi: boolean;
  /**
   * No fluff mode: no wallpaper, Capi, pop-ups, EXP, doodles or sounds, and plain fonts.
   * Overrides the individual choices without changing them, so turning it off restores everything.
   */
  noFluff: boolean;
}

export const SETTINGS_KEY = 'margin:settings';
const CUSTOM_WALLPAPER_ID = 'wallpaper:custom';

export const DEFAULT_SETTINGS: Settings = { theme: 'light', font: 'storybook', wallpaper: 'meadow', sharpCustom: true, panelOpacity: 0, glassSidebar: true, doodles: true, ding: true, capi: true, noFluff: false };

export interface Wallpaper {
  id: WallpaperId;
  label: string;
  note: string;
  kind: WallpaperKind;
  /** File in public/wallpapers, or a solid colour for the colour kind. Keep in step with the boot script in index.html. */
  src: string;
}

export const WALLPAPERS: Wallpaper[] = [
  { id: 'snow', label: 'Snowy river', note: 'Snow falling on a lamplit river at night (moving)', kind: 'live', src: 'snow.jpg' },
  { id: 'meadow', label: 'Windy meadow', note: 'Clouds drifting over a flower field in the wind (moving)', kind: 'live', src: 'meadow.jpg' },
  { id: 'autumn', label: 'Autumn village', note: 'Hillside houses among orange trees, over a lake', kind: 'pixel', src: 'autumn.png' },
  { id: 'night', label: 'Night town', note: 'Lamplit windows, power lines and a vending machine', kind: 'pixel', src: 'night.png' },
  { id: 'sailboat', label: 'Open sea', note: 'A sailboat on a deep blue sea', kind: 'paint', src: 'sailboat.jpg' },
  { id: 'harbour', label: 'Harbour town', note: 'A bell tower over a bay, in faded blue ink', kind: 'paint', src: 'harbour.jpg' },
  { id: 'stripes', label: 'Blue stripes', note: 'Watercolour stripes on cream', kind: 'paint', src: 'stripes.jpg' },
  { id: 'blush', label: 'Pink sky', note: 'A pink and lilac sky over a calm sea', kind: 'paint', src: 'blush.jpg' },
  { id: 'sage', label: 'Sage', note: 'Plain sage green', kind: 'color', src: '#ccd3c1' },
  { id: 'blue', label: 'Blue', note: 'Plain soft blue', kind: 'color', src: '#b8cbe6' },
];

export const wallpaperById = (id: string) => WALLPAPERS.find((w) => w.id === id);

/** The CSS image for a built-in wallpaper. */
export const wallpaperImage = (w: Wallpaper) => (w.kind === 'color' ? `linear-gradient(${w.src}, ${w.src})` : `url("/wallpapers/${w.src}")`);

export const FONTS: { id: FontPref; label: string; note: string }[] = [
  { id: 'storybook', label: 'Storybook', note: 'Serif headings, clean sans text' },
  { id: 'arcade', label: 'Arcade', note: 'Pixel headings, easy-reading text' },
  { id: 'soft', label: 'Soft round', note: 'Rounded Zen Maru Gothic throughout' },
];

function load(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      // The Pixel font option was removed; Arcade is the closest look.
      if (saved && saved.font === 'pixel') saved.font = 'arcade';
      // Retired wallpapers (the old pixel scenes other than these two) fall back to the default.
      if (saved && saved.wallpaper !== 'none' && saved.wallpaper !== 'custom' && !wallpaperById(saved.wallpaper)) delete saved.wallpaper;
      return { ...DEFAULT_SETTINGS, ...(saved as Partial<Settings>) };
    }
    // Carry over the theme chosen before customizations existed.
    const oldTheme = localStorage.getItem('margin:theme');
    if (oldTheme === 'light' || oldTheme === 'dark') return { ...DEFAULT_SETTINGS, theme: oldTheme };
  } catch {
    // fall through
  }
  return DEFAULT_SETTINGS;
}

let settings = load();
const listeners = new Set<() => void>();
let customUrl: string | null = null;

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

function apply(s: Settings) {
  const root = document.documentElement;
  root.dataset.theme = s.theme === 'system' ? (systemDark() ? 'dark' : 'light') : s.theme;
  root.dataset.font = s.noFluff ? 'plain' : s.font;
  root.dataset.wallpaper = s.noFluff ? 'none' : s.wallpaper;
  root.dataset.doodles = s.doodles && !s.noFluff ? 'on' : 'off';
  root.dataset.fluff = s.noFluff ? 'off' : 'on';
  root.dataset.glass = s.glassSidebar && !s.noFluff ? 'on' : 'off';
  root.style.setProperty('--panel-t', String((s.panelOpacity - 50) / 50));
  if (s.noFluff) {
    root.style.setProperty('--wallpaper', 'none');
    return;
  }
  root.dataset.sharp = (s.wallpaper === 'custom' ? s.sharpCustom : wallpaperById(s.wallpaper)?.kind === 'pixel') ? 'on' : 'off';
  if (s.wallpaper === 'custom') {
    if (customUrl) root.style.setProperty('--wallpaper', `url("${customUrl}")`);
    else
      getImage(CUSTOM_WALLPAPER_ID).then((blob) => {
        if (!blob) return update({ wallpaper: DEFAULT_SETTINGS.wallpaper });
        customUrl = URL.createObjectURL(blob);
        if (settings.wallpaper === 'custom') root.style.setProperty('--wallpaper', `url("${customUrl}")`);
      });
  } else if (s.wallpaper === 'none') {
    root.style.setProperty('--wallpaper', 'none');
  } else {
    const w = wallpaperById(s.wallpaper);
    root.style.setProperty('--wallpaper', w ? wallpaperImage(w) : 'none');
  }
}

apply(settings);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => settings.theme === 'system' && apply(settings));

export function update(patch: Partial<Settings>) {
  settings = { ...settings, ...patch };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Applies for this visit only.
  }
  apply(settings);
  listeners.forEach((l) => l());
}

export async function setCustomWallpaper(file: File) {
  await putImage(CUSTOM_WALLPAPER_ID, file);
  if (customUrl) URL.revokeObjectURL(customUrl);
  customUrl = URL.createObjectURL(file);
  update({ wallpaper: 'custom' });
}

export const hasCustomWallpaper = () => getImage(CUSTOM_WALLPAPER_ID).then(Boolean);
export const customWallpaperUrl = () => customUrl;

export const getSettings = () => settings;

/** True when playful extras (pop-ups, EXP, sounds, Capi) should show. */
export const fluffOn = () => !settings.noFluff;

export const useSettings = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => settings,
    // The landing page is pre-rendered with the defaults (src/prerender.tsx); hydrating it starts from them too.
    () => DEFAULT_SETTINGS,
  );
