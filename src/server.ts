// A company's zray server as the context (docs/vscode-plan.md, D4): the code of each system comes from the server's
// store (`zray server-pull`), nothing is installed in SAP and nothing downloaded from it.
//
// The folder of a system gets a `zray.json` that names the server, its landscape and the system: `zray lsp` pulls into
// it at the start and every 30 minutes (its own pull loop). The personal access token (the server's /web/tokens) is
// kept in VS Code's SecretStorage and given to zray in the environment (ZRAY_SERVER_TOKEN), never written to a file.
//
// No vscode import: the tests run it under plain node.

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ServerConfig {
  url: string;
  landscape: string;
  /** The system of the landscape for a SAP system ID (`A4H` -> `DEV`); unset: `fallback` */
  systems: Record<string, string>;
  fallback: string;
}

/** The server's settings, when a URL and a landscape are set. */
export function serverConfig(get: (key: string) => unknown): ServerConfig | undefined {
  const url = String(get('server.url') ?? '').trim().replace(/\/+$/, '');
  const landscape = String(get('server.landscape') ?? '').trim();
  if (!url || !landscape) return undefined;
  const raw = get('server.systems');
  const systems: Record<string, string> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) systems[k.toUpperCase()] = v.trim();
    }
  }
  return { url, landscape, systems, fallback: String(get('server.system') ?? 'DEV').trim() || 'DEV' };
}

/** The server's system for a SAP system ID. */
export function serverSystem(c: ServerConfig, sid: string): string {
  return c.systems[sid.toUpperCase()] ?? c.fallback;
}

/** Name the server in the folder's `zray.json`, keeping its other keys: `written`, `same`, or `unreadable` (a file
 * that is not plain JSON, e.g. with comments, is never replaced: the user names the server there). */
export function writeServerFile(folder: string, c: ServerConfig, system: string): 'written' | 'same' | 'unreadable' {
  const file = path.join(folder, 'zray.json');
  let json: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return 'unreadable';
      json = v as Record<string, unknown>;
    } catch {
      return 'unreadable';
    }
  }
  const before = JSON.stringify(json.server ?? null);
  const server = { ...((json.server as Record<string, unknown>) ?? {}), url: c.url, landscape: c.landscape, system };
  delete (server as Record<string, unknown>).token; // never in the (shareable) file
  if (JSON.stringify(server) === before) return 'same';
  json.server = server;
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  return 'written';
}

/** Whether a folder is served by a zray server (its `zray.json` names one). */
export function hasServerFile(folder: string): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(folder, 'zray.json'), 'utf8')) as { server?: unknown };
    return !!v.server && typeof v.server === 'object';
  } catch {
    return false;
  }
}

/** The arguments of `zray server-pull` into a folder (the token goes into the environment). */
export function pullArgs(c: ServerConfig, system: string, folder: string): string[] {
  return ['server-pull', '--server', c.url, '--landscape', c.landscape, '--system', system, '--out', folder, '--json'];
}

export interface GateItem {
  transport: string;
  verdict: string;
  label: string;
  description: string;
  detail: string;
}

/** The verdicts of `GET /api/gate/<landscape>` as list entries, newest first (as the server sends them). */
export function gateItems(answer: unknown): GateItem[] {
  const results = (answer as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const icon: Record<string, string> = { pass: '$(pass)', warn: '$(warning)', fail: '$(error)', pending: '$(clock)', error: '$(circle-slash)' };
  return results.map((r: Record<string, unknown>) => {
    const verdict = String(r.verdict ?? '');
    const transport = String(r.transport ?? '');
    const titles = Array.isArray(r.titles) ? r.titles.map(String) : [];
    // `20261208 160003` -> `2026-12-08 16:00`; the owner when the server shows it (it masks it as `***` otherwise)
    const raw = typeof r.released === 'string' ? r.released : '';
    const m = /^(\d{4})(\d{2})(\d{2}) (\d{2})(\d{2})/.exec(raw);
    const released = m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : raw;
    const owner = typeof r.owner === 'string' && !/^\**$/.test(r.owner) ? r.owner : '';
    return {
      transport,
      verdict,
      label: `${icon[verdict] ?? ''} ${transport}`.trim(),
      description: [verdict.toUpperCase(), String(r.text ?? ''), owner, released].filter(Boolean).join(' · '),
      detail: titles.join('; '),
    };
  });
}

/** The server's web page of a request's verdict (the landscape page, tab Request gate). */
export function gatePage(c: ServerConfig, system: string, transport: string): string {
  const q = new URLSearchParams({ tab: 'gate', request: transport, land: c.landscape });
  return `${c.url}/web/${encodeURIComponent(c.landscape)}/${encodeURIComponent(system)}/view/landscape?${q}`;
}

/** The server's MCP endpoint of the landscape (Streamable HTTP; the token as a bearer). */
export function mcpUrl(c: ServerConfig): string {
  return `${c.url}/mcp/${encodeURIComponent(c.landscape)}`;
}

export interface ContextState {
  /** `server`: the zray server fills the folder; `download`: Zray's extraction did; `none`: nothing yet */
  source: 'server' | 'download' | 'none';
  /** when its analysis was made: for `server` when the server built the generation (`.zray/server-pull.json`,
   * written by `zray server-pull`), else when the run was written (`.zray/run/files.jsonl`) */
  analyzed?: Date;
  /** the server's address, for `server` */
  url?: string;
  /** the server's generation the folder holds */
  generation?: number;
}

/** Where a system folder's context comes from, and the time of its analysis. */
export function contextState(folder: string): ContextState {
  let analyzed: Date | undefined;
  try {
    analyzed = fs.statSync(path.join(folder, '.zray', 'run', 'files.jsonl')).mtime;
  } catch {
    /* not analyzed yet */
  }
  try {
    const v = JSON.parse(fs.readFileSync(path.join(folder, 'zray.json'), 'utf8')) as { server?: { url?: unknown } };
    if (v.server && typeof v.server === 'object') {
      const s: ContextState = { source: 'server', analyzed, url: String(v.server.url ?? '') };
      try {
        const p = JSON.parse(fs.readFileSync(path.join(folder, '.zray', 'server-pull.json'), 'utf8')) as { built?: unknown; generation?: unknown };
        const built = typeof p.built === 'string' ? new Date(p.built) : undefined;
        if (built && !isNaN(built.getTime())) s.analyzed = built;
        if (typeof p.generation === 'number') s.generation = p.generation;
      } catch {
        /* not pulled yet, or by an older zray */
      }
      return s;
    }
  } catch {
    /* no zray.json or not JSON */
  }
  return { source: analyzed || fs.existsSync(path.join(folder, 'src')) ? 'download' : 'none', analyzed };
}

/** A context state in a few words: "zray server https://z (analysis 2026-12-09 10:15)", "download (analysis ...)". */
export function describeContext(s: ContextState): string {
  const when = s.analyzed ? ` (analysis ${s.analyzed.toISOString().slice(0, 16).replace('T', ' ')} UTC)` : ' (no analysis yet)';
  if (s.source === 'server') return `zray server ${s.url ?? ''}${s.generation !== undefined ? `, generation ${s.generation}` : ''}${when}`;
  if (s.source === 'download') return `download${when}`;
  return 'nothing downloaded';
}
