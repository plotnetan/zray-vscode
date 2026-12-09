// Finding the zray binary, as the Zed extension does:
// 1. the setting `zray.binary.path` (developers, companies that distribute zray themselves);
// 2. `zray` on the PATH;
// 3. the release of a manifest (`zray.manifestUrl`; JSON `{ "version", "platforms": { "windows-x86_64": { "url",
//    "sha256" (of the binary), "binary" } } }`), downloaded once into the extension's storage and checked against its
//    SHA-256 (a mismatch deletes it and fails loudly), older versions removed;
// 4. offline: the newest version downloaded before.
//
// No vscode import: the tests run it under plain node.

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractFromZip } from './unzip';

const PREFIX = 'zray-';

export interface Manifest {
  version: string;
  platforms: Record<string, { url?: string; sha256?: string; binary?: string }>;
}

export function platformKey(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : platform === 'linux' ? 'linux' : '';
  const a = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : '';
  if (!os || !a) throw new Error(`Zray has no release for ${platform}-${arch}`);
  return `${os}-${a}`;
}

export function binaryName(platform: string = process.platform): string {
  return platform === 'win32' ? 'zray.exe' : 'zray';
}

export function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** `zray` on the PATH. */
export function onPath(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | undefined {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter((d) => d);
  for (const d of dirs) {
    const p = path.join(d, binaryName(platform));
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* not there */
    }
  }
  return undefined;
}

function versionKey(v: string): number[] {
  return v.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
}

function compareVersions(a: string, b: string): number {
  const x = versionKey(a);
  const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The newest version downloaded before (offline start). */
export function newestLocal(storage: string): string | undefined {
  let dirs: string[];
  try {
    dirs = fs.readdirSync(storage).filter((n) => n.startsWith(PREFIX));
  } catch {
    return undefined;
  }
  dirs.sort((a, b) => compareVersions(a.slice(PREFIX.length), b.slice(PREFIX.length)));
  for (const d of dirs.reverse()) {
    const bin = path.join(storage, d, binaryName());
    if (fs.existsSync(bin)) return bin;
  }
  return undefined;
}

export type Fetch = (url: string) => Promise<Buffer>;

/** A GET with the runtime's fetch (redirects followed: GitHub's release downloads redirect). */
export const httpGet: Fetch = async (url) => {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};

/** Download the release of a manifest into `storage` (once per version) and check its SHA-256. */
export async function download(storage: string, manifestUrl: string, get: Fetch = httpGet): Promise<string> {
  let m: Manifest;
  try {
    m = JSON.parse((await get(manifestUrl)).toString('utf8')) as Manifest;
  } catch (e) {
    throw new Error(`cannot read the Zray release manifest ${manifestUrl}: ${(e as Error).message}`);
  }
  if (!m.version || !/^[0-9A-Za-z.+-]+$/.test(m.version)) throw new Error('the release manifest has no version');
  const key = platformKey();
  const p = m.platforms?.[key];
  if (!p?.url) throw new Error(`no Zray release for ${key} in the manifest`);
  if (!p.sha256) throw new Error('the release manifest has no sha256');
  const want = p.sha256.toLowerCase();
  const name = p.binary && !p.binary.includes('/') && !p.binary.includes('\\') ? p.binary : binaryName();
  const dir = path.join(storage, `${PREFIX}${m.version}`);
  const bin = path.join(dir, name);
  const verified = () => {
    try {
      return sha256(fs.readFileSync(bin)) === want;
    } catch {
      return false;
    }
  };
  if (verified()) return bin;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const body = await get(p.url);
  const bytes = p.url.endsWith('.zip') ? extractFromZip(body, name) : body;
  if (!bytes || sha256(bytes) !== want) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(`the downloaded Zray server does not match its SHA-256 (${p.url}): removed; nothing was started`);
  }
  fs.writeFileSync(bin, bytes, { mode: 0o755 });
  for (const n of fs.readdirSync(storage)) {
    if (n.startsWith(PREFIX) && n !== path.basename(dir)) fs.rmSync(path.join(storage, n), { recursive: true, force: true });
  }
  return bin;
}

/** The binary to run (see the module's description). */
export async function resolveBinary(opts: {
  configured: string;
  manifestUrl: string;
  storage: string;
  get?: Fetch;
}): Promise<string> {
  const configured = opts.configured.trim();
  if (configured) {
    if (!fs.existsSync(configured)) throw new Error(`zray.binary.path does not exist: ${configured}`);
    return configured;
  }
  const found = onPath();
  if (found) return found;
  const manifest = opts.manifestUrl.trim();
  if (manifest) {
    try {
      return await download(opts.storage, manifest, opts.get);
    } catch (e) {
      const local = newestLocal(opts.storage);
      if (local) return local;
      throw e;
    }
  }
  const local = newestLocal(opts.storage);
  if (local) return local;
  throw new Error('the Zray server (zray) was not found: put it on the PATH or set zray.binary.path');
}
