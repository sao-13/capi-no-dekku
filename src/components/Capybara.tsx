import type { Accessory } from '../lib/social';
import { BODY, PALETTE } from './capiSprite';
import { PixelSprite } from './Doodles';

/*
  The Friends board capybaras are Capi himself: his 24x16 frame and colours, with 6 empty rows on
  top for an accessory drawn on the same pixel grid. Sizes should be multiples of 24 so pixels stay even.
*/

const HEADROOM = 6;
const W = 24;

/** Accessory art: rows plus the column and row (in the 24x22 canvas) of its top-left cell. */
const ACCESSORIES: Record<Exclude<Accessory, 'none'>, { x: number; y: number; rows: string[] }> = {
  flower: { x: 16, y: 2, rows: ['.P.P.', 'PPYPP', '.PPP.', '..G..', '..G..', '..G..'] },
  heart: { x: 15, y: 2, rows: ['.HH.HH.', 'HhHHHHH', 'HHHHHHH', '.HHHHH.', '..HHH..', '...H...'] },
  tophat: { x: 15, y: 3, rows: ['.TTTTT.', '.TTTTT.', '.TTTTT.', '.RRRRR.', 'TTTTTTT'] },
  bow: { x: 16, y: 5, rows: ['OO...OO', 'OOOBOOO', 'OO...OO'] },
  leaf: { x: 16, y: 4, rows: ['LL.LL', '.LGL.', '..G..', '..G..'] },
  crown: { x: 15, y: 4, rows: ['c..c..c', 'CC.C.CC', 'CCCJCCC', 'CCCCCCC'] },
};

/** A small "z" over the sleeping head, light with a dark shadow so it reads on any tile. */
const SLEEP_Z = { x: 19, y: 3, rows: ['ZZZ', '..Z', '.Z.', 'ZZZ'] };

const COLORS = {
  ...PALETTE,
  Y: '#f2cb55',
  P: '#f2a2b4',
  G: '#6f9a4c',
  H: '#e0607a',
  h: '#f6b6c2',
  T: '#3b3330',
  R: '#c8694a',
  B: '#b8404f',
  O: '#dc5d72',
  L: '#86b45e',
  C: '#e2b34a',
  c: '#f3d886',
  J: '#d0505f',
  Z: '#f3ecd8',
  q: '#4a2c1e',
};

function overlay(grid: string[][], art: { x: number; y: number; rows: string[] }, shadow = false) {
  art.rows.forEach((row, dy) =>
    [...row].forEach((ch, dx) => {
      if (ch === '.') return;
      const x = art.x + dx;
      const y = art.y + dy;
      grid[y][x] = ch;
      if (shadow && grid[y + 1]?.[x + 1] === '.') grid[y + 1][x + 1] = 'q';
    }),
  );
}

const rowsCache = new Map<string, string[]>();

function rowsFor(accessory: Accessory, sleepy: boolean): string[] {
  const key = `${accessory}:${sleepy}`;
  const hit = rowsCache.get(key);
  if (hit) return hit;
  const body = sleepy ? BODY.sleep : BODY.walk1;
  const grid = [...Array.from({ length: HEADROOM }, () => '.'.repeat(W)), ...body].map((r) => [...r]);
  if (sleepy) overlay(grid, SLEEP_Z, true);
  if (accessory !== 'none') overlay(grid, ACCESSORIES[accessory]);
  const rows = grid.map((r) => r.join(''));
  rowsCache.set(key, rows);
  return rows;
}

export function Capybara({
  accessory = 'none',
  sleepy = false,
  size,
  className,
}: {
  accessory?: Accessory;
  /** Capi's sleeping frame plus a small z (a circle's "Sleepy" look). */
  sleepy?: boolean;
  size: number;
  className?: string;
}) {
  return <PixelSprite rows={rowsFor(accessory, sleepy)} palette={COLORS} size={size} className={`capybara${className ? ` ${className}` : ''}`} />;
}

export const ACCESSORY_LABEL: Record<Accessory, string> = {
  none: 'None',
  flower: 'Flower',
  heart: 'Heart',
  tophat: 'Top hat',
  bow: 'Bow',
  leaf: 'Leaf',
  crown: 'Crown',
};
