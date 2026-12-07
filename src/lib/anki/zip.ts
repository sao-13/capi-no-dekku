import { inflateSync } from 'fflate';

/**
 * Reads single entries from a zip on disk (a File or Blob) without loading the whole archive:
 * Anki packages can be hundreds of MB, mostly media we may not need.
 */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export class ZipError extends Error {}

const bytesOf = async (blob: Blob, start: number, end: number) => new Uint8Array(await blob.slice(start, end).arrayBuffer());

export class ZipFile {
  private constructor(
    private blob: Blob,
    readonly entries: Map<string, ZipEntry>,
  ) {}

  static async open(blob: Blob): Promise<ZipFile> {
    const tailStart = Math.max(0, blob.size - 65557);
    const tail = await bytesOf(blob, tailStart, blob.size);
    const tv = new DataView(tail.buffer);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('not a zip file');
    let count = tv.getUint16(eocd + 10, true);
    let dirSize = tv.getUint32(eocd + 12, true);
    let dirOffset = tv.getUint32(eocd + 16, true);
    // Zip64: the locator sits just before the end record.
    const locator = eocd - 20;
    if (locator >= 0 && tv.getUint32(locator, true) === 0x07064b50) {
      const recordAt = Number(tv.getBigUint64(locator + 8, true));
      const record = await bytesOf(blob, recordAt, recordAt + 56);
      const rv = new DataView(record.buffer);
      if (rv.getUint32(0, true) === 0x06064b50) {
        count = Number(rv.getBigUint64(32, true));
        dirSize = Number(rv.getBigUint64(40, true));
        dirOffset = Number(rv.getBigUint64(48, true));
      }
    }
    if (dirOffset + dirSize > blob.size) throw new ZipError('zip directory out of range');
    const dir = await bytesOf(blob, dirOffset, dirOffset + dirSize);
    const dv = new DataView(dir.buffer);
    const decoder = new TextDecoder();
    const entries = new Map<string, ZipEntry>();
    let at = 0;
    for (let i = 0; i < count; i++) {
      if (at + 46 > dir.length || dv.getUint32(at, true) !== 0x02014b50) throw new ZipError('bad zip directory');
      const method = dv.getUint16(at + 10, true);
      let compressedSize = dv.getUint32(at + 20, true);
      let size = dv.getUint32(at + 24, true);
      const nameLength = dv.getUint16(at + 28, true);
      const extraLength = dv.getUint16(at + 30, true);
      const commentLength = dv.getUint16(at + 32, true);
      let offset = dv.getUint32(at + 42, true);
      const name = decoder.decode(dir.subarray(at + 46, at + 46 + nameLength));
      // Zip64 extra field: sizes and offset that didn't fit, in this order.
      for (let e = at + 46 + nameLength; e + 4 <= at + 46 + nameLength + extraLength; ) {
        const id = dv.getUint16(e, true);
        const len = dv.getUint16(e + 2, true);
        if (id === 1) {
          let f = e + 4;
          if (size === 0xffffffff) (size = Number(dv.getBigUint64(f, true))), (f += 8);
          if (compressedSize === 0xffffffff) (compressedSize = Number(dv.getBigUint64(f, true))), (f += 8);
          if (offset === 0xffffffff) offset = Number(dv.getBigUint64(f, true));
        }
        e += 4 + len;
      }
      entries.set(name, { name, method, compressedSize, size, offset });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return new ZipFile(blob, entries);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  async read(name: string): Promise<Uint8Array> {
    const entry = this.entries.get(name);
    if (!entry) throw new ZipError(`no ${name} in the zip`);
    const header = await bytesOf(this.blob, entry.offset, entry.offset + 30);
    const hv = new DataView(header.buffer);
    if (hv.getUint32(0, true) !== 0x04034b50) throw new ZipError('bad zip entry');
    const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    const raw = await bytesOf(this.blob, start, start + entry.compressedSize);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return entry.size ? inflateSync(raw, { out: new Uint8Array(entry.size) }) : inflateSync(raw);
    throw new ZipError(`unsupported zip method ${entry.method}`);
  }
}
