// Zray's views inside VS Code (docs/vscode-plan.md, Phase 4): the web viewer of a folder (`zray view --embed`,
// 127.0.0.1 only, read only) framed in a webview. Its pages are the dependency graph, the UML diagram, where-used,
// the calls, the passport and the saved runs with the quality gate; nothing is drawn a second time here.
//
// No vscode import: the tests run it under plain node.

import { ChildProcess, spawn } from 'node:child_process';

export interface ObjectRef {
  type: string;
  name: string;
}

const AFF_TYPES: Record<string, string> = {
  prog: 'PROG',
  clas: 'CLAS',
  intf: 'INTF',
  fugr: 'FUGR',
  ddls: 'DDLS',
  ddlx: 'DDLX',
  dcls: 'DCLS',
  bdef: 'BDEF',
  srvd: 'SRVD',
  srvb: 'SRVB',
  tabl: 'TABL',
  xslt: 'XSLT',
  enho: 'ENHO',
};

/** The object of a file, by its name: SAP's (`zcl_x.clas.abap`, `(ns)x.prog.abap`, `zi_x.ddls.acds`), abapGit's
 * (`zcl_x.clas.locals_imp.abap`) or the extraction's (`ZCL_X=====CU.abap`, `ZI_X.ddls`). */
export function objectOfFile(file: string): ObjectRef | undefined {
  const base = file.split(/[\\/]/).pop() ?? '';
  const ns = (s: string) => s.replace(/\((\w+)\)/g, '/$1/').replace(/%28(\w+)%29/gi, '/$1/').toUpperCase();
  const parts = base.split('.');
  if (parts.length >= 3) {
    const type = AFF_TYPES[parts[1].toLowerCase()];
    if (type) return { type, name: ns(parts[0]) };
  }
  // the extraction's padded includes: the object before the '=' padding
  const padded = /^([^=.]+)=+[A-Z0-9]*\.abap$/i.exec(base);
  if (padded) return { type: '-', name: ns(padded[1]) };
  if (parts.length === 2) {
    const type = AFF_TYPES[parts[1].toLowerCase()];
    return { type: type ?? '-', name: ns(parts[0]) };
  }
  return undefined;
}

export type View = 'object' | 'diagram' | 'whereused' | 'calls' | 'passport' | 'graph' | 'runs' | 'dashboard';

/** The viewer's address of a view (relative to its root). */
export function viewPath(view: View, o?: ObjectRef): string {
  const id = o ? `${o.type}/${encodeURIComponent(o.name).replace(/%2F/g, '/')}` : '';
  switch (view) {
    case 'dashboard':
      return 'dashboard';
    case 'runs':
      return 'runs';
    case 'graph':
      return o ? `impact?object=${encodeURIComponent(o.type === '-' ? o.name : `${o.type}/${o.name}`)}` : 'impact';
    case 'object':
      return `object/${id}`;
    default:
      return `object/${id}?tab=${view}`;
  }
}

/** The URL `zray view` prints on its stdout when it listens. */
export function viewerUrl(stdout: string): string | undefined {
  return /zray view: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(stdout)?.[1];
}

export interface Viewer {
  url: string;
  child: ChildProcess;
}

/** Start `zray view <folder> --embed` on a free port; resolves with its URL, rejects with its error. */
export function startViewer(bin: string, folder: string, env: NodeJS.ProcessEnv, log: (l: string) => void): Promise<Viewer> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['view', folder, '--port', '0', '--embed'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let done = false;
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
      const url = viewerUrl(out);
      if (url && !done) {
        done = true;
        resolve({ url, child });
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString();
      err += s;
      for (const l of s.split(/\r?\n/)) if (l.trim()) log(l);
    });
    child.on('error', (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
    child.on('exit', (code) => {
      if (!done) {
        done = true;
        const last = err.trim().split(/\r?\n/).filter((l) => !l.startsWith('zray view: indexing')).pop();
        reject(new Error(last || `zray view stopped (${code})`));
      }
    });
  });
}

/** The webview's page: the viewer framed, nothing else (no script of its own). */
export function framePage(src: string, origin: string, nonceTitle: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${esc(origin)}; style-src 'unsafe-inline'">
<title>${esc(nonceTitle)}</title>
<style>html,body,iframe{margin:0;padding:0;border:0;width:100%;height:100%;overflow:hidden}</style>
</head><body><iframe src="${esc(src)}" title="${esc(nonceTitle)}"></iframe></body></html>`;
}
