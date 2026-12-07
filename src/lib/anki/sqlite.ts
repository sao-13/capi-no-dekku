/**
 * A read-only SQLite file reader: whole-table scans only, which is all an Anki package needs.
 * Follows https://www.sqlite.org/fileformat2.html. No indexes, no WAL (exported files are checkpointed).
 */

export type SqlValue = null | number | bigint | string | Uint8Array;

interface Table {
  root: number;
  columns: string[];
  withoutRowid: boolean;
  /** Rowid tables: the INTEGER PRIMARY KEY column, stored as NULL in the record and read from the rowid. */
  rowidColumn: number;
}

export class SqliteError extends Error {}

const MAGIC = 'SQLite format 3\u0000';

export class SqliteFile {
  private view: DataView;
  private pageSize: number;
  private usable: number;
  private decoder: TextDecoder;
  private tables = new Map<string, Table>();

  constructor(private bytes: Uint8Array) {
    if (bytes.length < 100 || new TextDecoder().decode(bytes.subarray(0, 16)) !== MAGIC) throw new SqliteError('not a SQLite file');
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = this.view.getUint16(16);
    this.pageSize = size === 1 ? 65536 : size;
    this.usable = this.pageSize - bytes[20];
    const encoding = this.view.getUint32(56);
    this.decoder = new TextDecoder(encoding === 2 ? 'utf-16le' : encoding === 3 ? 'utf-16be' : 'utf-8');
    for (const row of this.scan(1, false)) {
      const [type, name, , root, sql] = row.values;
      if (type === 'table' && typeof name === 'string' && typeof sql === 'string' && typeof root === 'number') {
        this.tables.set(name.toLowerCase(), { root, ...parseCreate(sql) });
      }
    }
  }

  has(table: string): boolean {
    return this.tables.has(table.toLowerCase());
  }

  /** Every row of a table, as objects keyed by column name. */
  *rows(table: string): Generator<Record<string, SqlValue>> {
    const t = this.tables.get(table.toLowerCase());
    if (!t) throw new SqliteError(`no table ${table}`);
    for (const { rowid, values } of this.scan(t.root, t.withoutRowid)) {
      const row: Record<string, SqlValue> = {};
      t.columns.forEach((name, i) => {
        row[name] = i === t.rowidColumn && values[i] === null ? rowid : (values[i] ?? null);
      });
      yield row;
    }
  }

  private pageStart(page: number): number {
    if (page < 1 || page * this.pageSize > this.bytes.length) throw new SqliteError(`page ${page} out of range`);
    return (page - 1) * this.pageSize;
  }

  /** Walk a table b-tree (rowid tables) or index b-tree (WITHOUT ROWID tables, whose interior cells are rows too). */
  private *scan(root: number, index: boolean): Generator<{ rowid: number; values: SqlValue[] }> {
    const stack = [root];
    const seen = new Set<number>();
    while (stack.length) {
      const page = stack.pop()!;
      if (seen.has(page)) throw new SqliteError('b-tree loop');
      seen.add(page);
      const start = this.pageStart(page);
      const head = page === 1 ? start + 100 : start;
      const kind = this.bytes[head];
      const cells = this.view.getUint16(head + 3);
      const leaf = kind === 0x0d || kind === 0x0a;
      if (kind !== 0x0d && kind !== 0x05 && kind !== 0x0a && kind !== 0x02) throw new SqliteError(`bad page type ${kind}`);
      const pointers = head + (leaf ? 8 : 12);
      const children: number[] = [];
      for (let i = 0; i < cells; i++) {
        let at = start + this.view.getUint16(pointers + i * 2);
        if (!leaf) {
          children.push(this.view.getUint32(at));
          at += 4;
        }
        if (kind === 0x05) continue; // table interior cells hold only a key
        let payload = 0;
        [payload, at] = this.varint(at);
        let rowid = 0;
        if (kind === 0x0d) [rowid, at] = this.varint(at);
        yield { rowid, values: this.record(this.payload(at, payload, !index)) };
      }
      if (!leaf) children.push(this.view.getUint32(head + 8));
      // Pushed in reverse so pages come out in key order.
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }

  private payload(at: number, size: number, table: boolean): Uint8Array {
    const u = this.usable;
    const max = table ? u - 35 : Math.floor(((u - 12) * 64) / 255) - 23;
    if (size <= max) return this.bytes.subarray(at, at + size);
    const min = Math.floor(((u - 12) * 32) / 255) - 23;
    const k = min + ((size - min) % (u - 4));
    const local = k <= max ? k : min;
    const out = new Uint8Array(size);
    out.set(this.bytes.subarray(at, at + local));
    let filled = local;
    let next = this.view.getUint32(at + local);
    while (filled < size) {
      if (!next) throw new SqliteError('overflow chain ends early');
      const start = this.pageStart(next);
      const take = Math.min(u - 4, size - filled);
      out.set(this.bytes.subarray(start + 4, start + 4 + take), filled);
      filled += take;
      next = this.view.getUint32(start);
    }
    return out;
  }

  private record(data: Uint8Array): SqlValue[] {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const [headerSize, first] = varintIn(data, 0);
    const types: number[] = [];
    for (let at = first; at < headerSize; ) {
      let type: number;
      [type, at] = varintIn(data, at);
      types.push(type);
    }
    const values: SqlValue[] = [];
    let at = headerSize;
    for (const type of types) {
      if (type === 0) values.push(null);
      else if (type >= 1 && type <= 6) {
        const size = [0, 1, 2, 3, 4, 6, 8][type];
        let big = BigInt.asIntN(8, BigInt(data[at]));
        for (let i = 1; i < size; i++) big = (big << 8n) | BigInt(data[at + i]);
        // Sign comes from the top byte; ids from Anki (ms timestamps) fit in a double.
        const n = size === 8 ? big : BigInt.asIntN(size * 8, big);
        values.push(Number.isSafeInteger(Number(n)) ? Number(n) : n);
        at += size;
      } else if (type === 7) {
        values.push(view.getFloat64(at));
        at += 8;
      } else if (type === 8 || type === 9) values.push(type - 8);
      else if (type >= 12) {
        const size = (type - (type % 2 ? 13 : 12)) / 2;
        const chunk = data.subarray(at, at + size);
        values.push(type % 2 ? this.decoder.decode(chunk) : chunk);
        at += size;
      } else throw new SqliteError(`bad serial type ${type}`);
    }
    return values;
  }

  private varint(at: number): [number, number] {
    return varintIn(this.bytes, at);
  }
}

function varintIn(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const b = bytes[at + i];
    value = value * 128 + (b & 0x7f);
    if (b < 0x80) return [value, at + i + 1];
  }
  return [value * 256 + bytes[at + 8], at + 9];
}

/** Column names (in record order) from a CREATE TABLE statement. */
export function parseCreate(sql: string): Omit<Table, 'root'> {
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  const body = sql
    .slice(open + 1, close)
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  const withoutRowid = /\)\s*without\s+rowid\s*;?\s*$/i.test(sql);
  const constraint = /^(primary\s+key|unique|check|foreign\s+key|constraint)\b/i;
  const unquote = (s: string) => s.replace(/^["`[]|["`\]]$/g, '');
  const defs = parts.filter((p) => !constraint.test(p));
  let columns = defs.map((p) => unquote(p.split(/\s+/)[0]));
  let rowidColumn = -1;
  if (withoutRowid) {
    // WITHOUT ROWID records store the primary key columns first.
    const tablePk = parts.find((p) => /^primary\s+key/i.test(p));
    const pk = tablePk
      ? tablePk.slice(tablePk.indexOf('(') + 1, tablePk.lastIndexOf(')')).split(',').map((s) => unquote(s.trim().split(/\s+/)[0]))
      : defs.filter((p) => /\bprimary\s+key\b/i.test(p)).map((p) => unquote(p.split(/\s+/)[0]));
    columns = [...pk, ...columns.filter((c) => !pk.includes(c))];
  } else {
    rowidColumn = defs.findIndex((p) => /^\S+\s+integer\b/i.test(p) && /\bprimary\s+key\b/i.test(p) && !/\bdesc\b/i.test(p));
  }
  return { columns, withoutRowid, rowidColumn };
}
