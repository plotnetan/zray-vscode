// A small zip reader: one file of an archive (the zray binary of a release), stored or deflated. Enough for the
// releases Zray publishes; no zip64, no encryption.

import * as zlib from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** The names in an archive. */
export function listZip(zip: Buffer): string[] {
  return entries(zip).map((e) => e.name);
}

/** The bytes of the file whose name (or last path segment) is `name`; undefined when the archive has none. */
export function extractFromZip(zip: Buffer, name: string): Buffer | undefined {
  const e = entries(zip).find((x) => x.name === name || x.name.split('/').pop() === name);
  if (!e) return undefined;
  if (zip.readUInt32LE(e.local) !== LOCAL) throw new Error('zip: bad local header');
  const start = e.local + 30 + zip.readUInt16LE(e.local + 26) + zip.readUInt16LE(e.local + 28);
  const data = zip.subarray(start, start + e.compressed);
  let out: Buffer;
  if (e.method === 0) out = Buffer.from(data);
  else if (e.method === 8) out = zlib.inflateRawSync(data);
  else throw new Error(`zip: compression method ${e.method} is not supported`);
  if (out.length !== e.size) throw new Error(`zip: ${e.name} has ${out.length} bytes, ${e.size} expected`);
  return out;
}

interface Entry {
  name: string;
  method: number;
  compressed: number;
  size: number;
  local: number;
}

function entries(zip: Buffer): Entry[] {
  // the end of central directory record: at the end, after a comment of at most 64 KiB
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== CENTRAL) throw new Error('zip: bad central directory');
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    out.push({
      method: zip.readUInt16LE(p + 10),
      compressed: zip.readUInt32LE(p + 20),
      size: zip.readUInt32LE(p + 24),
      local: zip.readUInt32LE(p + 42),
      name: zip.subarray(p + 46, p + 46 + nameLen).toString('utf8'),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
