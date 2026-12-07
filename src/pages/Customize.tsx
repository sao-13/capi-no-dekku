import { useEffect, useState } from 'react';
import { Check, ImagePlus, ImageUp, PanelLeft } from 'lucide-react';
import { customWallpaperUrl, FONTS, hasCustomWallpaper, setCustomWallpaper, update, useSettings, wallpaperImage, WALLPAPERS, type ThemePref } from '../lib/settings';
import { showToast } from '../lib/toast';
import './Customize.css';

const THEMES: { id: ThemePref; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'system', label: 'Match device' },
];

function opacityText(v: number) {
  if (v === 50) return 'Half and half';
  if (v === 0) return 'Glass (default)';
  if (v === 100) return 'Solid';
  return v < 50 ? `More see-through, ${v} of 100` : `More solid, ${v} of 100`;
}

export function Customize() {
  const s = useSettings();
  const [hasCustom, setHasCustom] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    hasCustomWallpaper().then(setHasCustom);
  }, []);

  async function pickWallpaper(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('That file isn’t an image. Use a PNG, JPEG, WebP or GIF.', { tone: 'error' });
      return;
    }
    setUploading(true);
    try {
      await setCustomWallpaper(file);
      setHasCustom(true);
      showToast('Wallpaper set.');
    } catch {
      showToast('That image couldn’t be saved in this browser. Check that storage isn’t full or blocked.', { tone: 'error' });
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="page customize">
      <header className="page-head">
        <h1>Customizations</h1>
      </header>

      <section className={`cz-card nofluff-card${s.noFluff ? ' is-on' : ''}`} aria-labelledby="nofluff-heading">
        <div className="cz-toggle-row">
          <div className="nofluff-text">
            <h2 id="nofluff-heading">No fluff mode</h2>
            <p id="nofluff-desc">Plain cards. No wallpaper, Capi, pop-ups, EXP or sounds.</p>
          </div>
          <input
            type="checkbox"
            role="switch"
            className="mini-switch"
            checked={s.noFluff}
            aria-labelledby="nofluff-heading"
            aria-describedby="nofluff-desc"
            onChange={(e) => update({ noFluff: e.target.checked })}
          />
        </div>
      </section>

      {s.noFluff && <p className="notice">No fluff mode is on, so the wallpaper, font and extras below are paused. Theme still applies.</p>}

      <section className="cz-card cz-wall" aria-labelledby="wall-heading">
        <h2 id="wall-heading">Wallpaper</h2>
        <div className="tile-grid" role="group" aria-labelledby="wall-heading">
          {WALLPAPERS.map((w) => (
            <button key={w.id} type="button" className="tile" aria-pressed={s.wallpaper === w.id} title={w.note} onClick={() => update({ wallpaper: w.id })}>
              <span className={`tile-thumb${w.kind === 'pixel' ? ' is-pixel' : ''}`} style={{ backgroundImage: wallpaperImage(w) }} aria-hidden="true">
                {w.kind === 'live' && <span className="tile-live">Moving</span>}
              </span>
              <span className="tile-label">
                {w.label}
                {s.wallpaper === w.id && <Check size={14} aria-hidden="true" />}
              </span>
            </button>
          ))}
          <button type="button" className="tile" aria-pressed={s.wallpaper === 'none'} title="Just the paper colour" onClick={() => update({ wallpaper: 'none' })}>
            <span className="tile-thumb is-plain" aria-hidden="true" />
            <span className="tile-label">
              Plain
              {s.wallpaper === 'none' && <Check size={14} aria-hidden="true" />}
            </span>
          </button>
          {hasCustom ? (
            <div className={`tile tile-upload${s.wallpaper === 'custom' ? ' is-on' : ''}`}>
              <button type="button" className="tile-thumb-btn" aria-pressed={s.wallpaper === 'custom'} onClick={() => update({ wallpaper: 'custom' })} aria-label="Your own image">
                <span
                  className={`tile-thumb${s.sharpCustom ? ' is-pixel' : ''}`}
                  style={{ backgroundImage: customWallpaperUrl() ? `url(${customWallpaperUrl()})` : undefined }}
                  aria-hidden="true"
                />
              </button>
              <span className="tile-label">
                <span aria-hidden="true">Your own image</span>
                {s.wallpaper === 'custom' && <Check size={14} aria-hidden="true" />}
                <label className="tile-change" title="Choose another image">
                  <input type="file" accept="image/*" className="visually-hidden" onChange={(e) => pickWallpaper(e.target.files?.[0])} />
                  {uploading ? <span className="tile-saving">Saving…</span> : <ImageUp size={16} aria-hidden="true" />}
                  <span className="visually-hidden">Choose another image</span>
                </label>
              </span>
            </div>
          ) : (
            <label className="tile tile-upload is-new">
              <input type="file" accept="image/*" className="visually-hidden" onChange={(e) => pickWallpaper(e.target.files?.[0])} />
              <span className="tile-thumb is-empty" aria-hidden="true">
                <ImagePlus size={22} />
              </span>
              <span className="tile-label">{uploading ? 'Saving…' : 'Your own image'}</span>
            </label>
          )}
        </div>

        <div className="cz-wall-foot">
          <div className="opacity-row">
            <span className="opacity-end" aria-hidden="true">
              Glass
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={s.panelOpacity}
              aria-label="Panel see-through"
              aria-valuetext={opacityText(s.panelOpacity)}
              title="Slide toward glass to let more of the wallpaper show through the pages"
              disabled={s.noFluff}
              onChange={(e) => update({ panelOpacity: Number(e.target.value) })}
            />
            <span className="opacity-end" aria-hidden="true">
              Solid
            </span>
          </div>
          <button
            type="button"
            className="cz-choice glass-choice"
            aria-pressed={s.glassSidebar && !s.noFluff}
            disabled={s.noFluff}
            title="Frosted glass sidebar, as see-through as the pages"
            onClick={() => update({ glassSidebar: !s.glassSidebar })}
          >
            <PanelLeft size={16} aria-hidden="true" />
            Glass sidebar
            {s.glassSidebar && !s.noFluff && <Check size={14} aria-hidden="true" />}
          </button>
          {s.wallpaper === 'custom' && (
            <label className="cz-toggle-row">
              <span>Keep pixels sharp when scaled up</span>
              <input type="checkbox" role="switch" className="mini-switch" checked={s.sharpCustom} onChange={(e) => update({ sharpCustom: e.target.checked })} />
            </label>
          )}
        </div>
      </section>

      <div className="cz-row">
        <section className="cz-card" aria-labelledby="theme-heading">
          <h2 id="theme-heading">Theme</h2>
          <div className="theme-grid" role="group" aria-labelledby="theme-heading">
            {THEMES.map(({ id, label }) => (
              <button key={id} type="button" className="cz-choice" aria-pressed={s.theme === id} onClick={() => update({ theme: id })}>
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="cz-card" aria-labelledby="font-heading">
          <h2 id="font-heading">Font</h2>
          <div className="font-list" role="group" aria-labelledby="font-heading">
            {FONTS.map((f) => (
              <button key={f.id} type="button" className={`cz-choice font-choice font-${f.id}`} aria-pressed={s.font === f.id} title={f.note} onClick={() => update({ font: f.id })}>
                <span className="font-choice-name">{f.label}</span>
                <span className="font-sample-head">Capi’s Deck</span>
                <span className="font-sample-body">Review 12 cards before lunch. 今日も頑張ろう</span>
              </button>
            ))}
          </div>
        </section>

        <section className="cz-card" aria-labelledby="extras-heading">
          <h2 id="extras-heading">Extras</h2>
          <label className="cz-toggle-row">
            <span>Home page doodles</span>
            <input type="checkbox" role="switch" className="mini-switch" checked={s.doodles} onChange={(e) => update({ doodles: e.target.checked })} />
          </label>
          <label className="cz-toggle-row">
            <span>“Ding” on correct answers</span>
            <input
              type="checkbox"
              role="switch"
              className="mini-switch"
              checked={s.ding}
              onChange={(e) => {
                update({ ding: e.target.checked });
                if (e.target.checked) import('../lib/sound').then((m) => m.ding());
              }}
            />
          </label>
          <label className="cz-toggle-row">
            <span>Capi wanders along the bottom</span>
            <input type="checkbox" role="switch" className="mini-switch" checked={s.capi} onChange={(e) => update({ capi: e.target.checked })} />
          </label>
        </section>
      </div>
    </div>
  );
}
