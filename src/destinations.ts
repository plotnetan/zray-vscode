// SAP's destinations (ABAP Development Tools for VS Code keeps them in ~/.adtls/destinations.json) and what Zray
// makes of them: the folder of a system's code, the `zray sap` options of a connection.
//
// A destination of an on-premise system is RFC only (application server, system number, client, user); the ADT
// address over HTTP is found with `zray sap find-url` (docs/vscode-plan.md, Q2). Black box: only the file the user's
// own SAP extension writes is read, nothing of SAP's extension itself.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface Destination {
  /** The id SAP's extension shows and puts in its URIs: `A4H_001_DEVELOPER_EN` */
  id: string;
  protocol: string;
  systemId: string;
  client: string;
  user: string;
  language: string;
  /** RFC: the application server and system number */
  host?: string;
  systemNumber?: string;
  /** HTTP destinations (BTP, public cloud): the service address */
  url?: string;
  sso: boolean;
}

/** SAP's destinations file. */
export function destinationsFile(home: string = os.homedir()): string {
  return path.join(home, '.adtls', 'destinations.json');
}

/** The destinations of SAP's file (none when it is missing or not JSON). */
export function readDestinations(file: string = destinationsFile()): Destination[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return parseDestinations(text);
}

export function parseDestinations(text: string): Destination[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (json as { destinations?: unknown }).destinations;
  if (!Array.isArray(list)) {
    return [];
  }
  const out: Destination[] = [];
  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    const id = str((d as Record<string, unknown>).id);
    const p = ((d as Record<string, unknown>).properties ?? {}) as Record<string, unknown>;
    if (!id) continue;
    const url = str(p.url) || str(p.serviceUrl) || str(p.systemUrl);
    out.push({
      id,
      protocol: str((d as Record<string, unknown>).protocol) || (url ? 'http' : 'rfc'),
      systemId: (str(p.systemId) || id.split('_')[0] || id).toUpperCase(),
      client: str(p.client),
      user: str(p.user),
      language: str(p.language),
      host: str(p.applicationServer) || str(p.messageServer) || undefined,
      systemNumber: str(p.systemNumber) || undefined,
      url: url || undefined,
      sso: str(p.ssoEnabled).toLowerCase() === 'true',
    });
  }
  return out;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

/** The folder of a system's code: one per system and client (`A4H-001`), whatever the user or language. */
export function systemFolder(cacheDir: string, d: Destination): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(cacheDir, `${safe(d.systemId)}-${safe(d.client || '000')}`);
}

/** The options of `zray sap ...` for a destination, with its ADT address. */
export function sysArgs(d: Destination, url: string): string[] {
  const a = ['--url', url];
  if (d.client) a.push('--client', d.client);
  if (d.user) a.push('--user', d.user);
  if (d.sso) a.push('--logon', 'kerberos');
  return a;
}

/** The destination of an `abap:` URI path: `/repotree-v1/<destination>/...` or `/flat/<destination>/...`. */
export function destinationOfPath(uriPath: string): string | undefined {
  const segs = uriPath.split('/').filter((s) => s.length > 0);
  return segs.length >= 2 ? decodeURIComponent(segs[1]) : undefined;
}

/** Whether a folder holds a download (an extraction's store). */
export function isDownloaded(folder: string): boolean {
  return fs.existsSync(path.join(folder, '.sap')) && fs.existsSync(path.join(folder, 'src'));
}
