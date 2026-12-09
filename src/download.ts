// Downloading a system's code for the cross-object findings (docs/vscode-plan.md: D4, D6, D11, D13): the customer
// code of the system (Z* / Y*) with Zray's extraction (`zray sap extract`, the fetcher classes in $TMP of a
// development system), into a folder per system and client on this computer, then a package analysis of it
// (`<folder>/.zray/run`) that the language server reads. On demand only; again: delta (the code and the object list)
// or full (everything).
//
// The connection is SAP's destination (D5): its user and client, the ADT address found from the application server
// and system number (`zray sap find-url`), asked once only when none answers. The password is asked here, checked
// and kept by zray in the operating system's credential store (`zray sap login --password-stdin`); the extension
// never stores it.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Destination, isDownloaded, readDestinations, systemFolder, sysArgs } from './destinations';
import { describeEvent, runZray } from './run';
import { pullArgs, ServerConfig, serverSystem, writeServerFile } from './server';

/** The items of a delta refetch: the system, the object list, the sources, CDS. */
export const DELTA_ITEMS = 'sys,obj,src,cds';

export interface DownloadHost {
  binary(): Promise<string>;
  cacheDir(): string;
  /** The zray server's settings, when set: the code comes from its store instead of the system */
  server(): ServerConfig | undefined;
  /** zray's environment (with the server's token) */
  env(bin: string): Promise<NodeJS.ProcessEnv>;
  log: vscode.OutputChannel;
  state: vscode.Memento;
  /** The downloads changed: the language server starts again with the new folders */
  downloaded(): Promise<void>;
}

/** Choose a destination: the one of the active SAP document, the only one, or the user's pick. */
export async function pickDestination(prompt: string): Promise<Destination | undefined> {
  const all = readDestinations();
  if (all.length === 0) {
    void vscode.window.showWarningMessage(
      "Zray: SAP's ABAP Development Tools for VS Code has no destination yet (add one there first, or open an abapGit folder).",
    );
    return undefined;
  }
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active?.scheme === 'abap') {
    const id = decodeURIComponent(active.path.split('/').filter((s) => s)[1] ?? '');
    const d = all.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (d) return d;
  }
  if (all.length === 1) return all[0];
  const pick = await vscode.window.showQuickPick(
    all.map((d) => ({ label: d.id, description: `${d.systemId} client ${d.client}, ${d.user}`, d })),
    { placeHolder: prompt },
  );
  return pick?.d;
}

/** The ADT address of a destination: its own (HTTP), the one found before, a search of its ports, else asked. */
async function adtUrl(host: DownloadHost, bin: string, d: Destination, token: vscode.CancellationToken): Promise<string | undefined> {
  if (d.url) return d.url;
  const key = `adtUrl:${d.systemId}:${d.client}`;
  const known = host.state.get<string>(key);
  if (known) return known;
  if (d.host && d.systemNumber) {
    const r = await runZray(bin, ['sap', 'find-url', '--host', d.host, '--sysnr', d.systemNumber, '--json'], { cancel: token });
    try {
      const j = JSON.parse(r.stdout) as { url: string | null; candidates: { url: string; trusted: boolean; adt: boolean }[] };
      host.log.appendLine(`ADT address of ${d.id}: ${JSON.stringify(j)}`);
      if (j.url) {
        const c = j.candidates.find((x) => x.url === j.url);
        if (c && c.url.startsWith('https:') && !c.trusted) {
          host.log.appendLine(`${c.url}: the certificate is not trusted by this computer`);
        }
        await host.state.update(key, j.url);
        return j.url;
      }
    } catch {
      host.log.appendLine(`find-url: ${r.stderr}`);
    }
  }
  const typed = await vscode.window.showInputBox({
    title: `Zray: the ADT address of ${d.systemId}`,
    prompt: `No ADT service answered on ${d.host ?? 'the destination'} (system number ${d.systemNumber ?? '?'}). The address SAP GUI or Eclipse ADT uses for HTTP:`,
    placeHolder: 'https://host:44300',
    ignoreFocusOut: true,
    validateInput: (v) => (/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(v.trim()) ? undefined : 'http(s)://host:port'),
  });
  if (!typed) return undefined;
  const url = typed.trim().replace(/\/$/, '');
  await host.state.update(key, url);
  return url;
}

/** Connect once (`zray sap test`); without a stored password, or a wrong one: ask, check and store it. */
async function ensureLogin(host: DownloadHost, bin: string, d: Destination, sys: string[], token: vscode.CancellationToken): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const t = await runZray(bin, ['sap', 'test', ...sys], { cancel: token });
    if (t.code === 0) return true;
    const needsPassword = /no password for|HTTP 401|refused the user or password/.test(t.stderr);
    if (!needsPassword || d.sso || attempt === 3) {
      host.log.appendLine(t.stderr);
      void vscode.window.showErrorMessage(`Zray: cannot connect to ${d.systemId}: ${lastLine(t.stderr)}`);
      return false;
    }
    const pw = await vscode.window.showInputBox({
      title: `Zray: password of ${d.user} in ${d.systemId} client ${d.client}`,
      prompt:
        attempt === 0
          ? 'Kept by Zray in the operating system\'s credential store (SAP\'s extension keeps its own).'
          : 'SAP refused the password: again.',
      password: true,
      ignoreFocusOut: true,
    });
    if (!pw) return false;
    const l = await runZray(bin, ['sap', 'login', '--password-stdin', ...sys], { stdin: pw, cancel: token });
    if (l.code !== 0) host.log.appendLine(l.stderr);
  }
  return false;
}

/** Pull a system's code and the server's last analysis from the zray server (`zray server-pull`): nothing is asked
 * of SAP. Only changed files are fetched, so it is always a delta. */
async function pullSystem(host: DownloadHost, srv: ServerConfig, d: Destination): Promise<void> {
  const folder = systemFolder(host.cacheDir(), d);
  const system = serverSystem(srv, d.systemId);
  if (writeServerFile(folder, srv, system) === 'unreadable') {
    void vscode.window.showWarningMessage(`Zray: ${path.join(folder, 'zray.json')} is not plain JSON: name the zray server there ("server": { "url", "landscape", "system" }).`);
  }
  const bin = await host.binary();
  const env = await host.env(bin);
  if (!env.ZRAY_SERVER_TOKEN) {
    const a = await vscode.window.showWarningMessage(
      `Zray: no access token for ${srv.url} yet (get one at ${srv.url}/web/tokens).`,
      'Set token',
    );
    if (a) await vscode.commands.executeCommand('zray.server.setToken');
    return;
  }
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Zray: ${d.systemId} from ${srv.url}`, cancellable: true },
    async (progress, token) => {
      progress.report({ message: `pulling ${srv.landscape} / ${system}` });
      const args = pullArgs(srv, system, folder);
      host.log.appendLine(`zray ${args.join(' ')}`);
      const started = Date.now();
      const r = await runZray(bin, args, { cancel: token, env, onLine: (l) => host.log.appendLine(l) });
      if (token.isCancellationRequested) return;
      if (r.code !== 0) {
        const msg = /401|403|token/i.test(r.stderr) ? 'the server refused the token' : lastLine(r.stderr);
        void vscode.window.showErrorMessage(`Zray: the pull of ${d.systemId} failed: ${msg}`, 'Show output').then((a) => {
          if (a) host.log.show();
        });
        return;
      }
      host.log.appendLine(`${d.systemId}: pulled ${lastLine(r.stdout)} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
      await host.downloaded();
      void vscode.window.showInformationMessage(`Zray: ${d.systemId} is up to date with ${srv.url}.`);
    },
  );
}

function lastLine(s: string): string {
  return s.trim().split(/\r?\n/).pop() ?? s;
}

/** Download (or refetch) the code of a destination's system. */
export async function downloadSystem(host: DownloadHost, ask: 'first' | 'refetch'): Promise<void> {
  const d = await pickDestination(ask === 'first' ? 'The system to download' : 'The system to refetch');
  if (!d) return;
  const srv = host.server();
  if (srv) return pullSystem(host, srv, d);
  if (d.protocol !== 'rfc' && !d.url) {
    void vscode.window.showWarningMessage(`Zray: ${d.id} is not an on-premise system; downloading its code is not supported yet.`);
    return;
  }
  const folder = systemFolder(host.cacheDir(), d);
  let items: string | undefined;
  if (isDownloaded(folder)) {
    const pick = await vscode.window.showQuickPick(
      [
        { label: 'Delta', description: 'the code and the object list again (minutes)', items: DELTA_ITEMS },
        { label: 'Full', description: 'everything again: dictionary, texts, where-used, ... (longer)', items: undefined as string | undefined },
      ],
      { title: `Zray: refetch ${d.systemId} client ${d.client}`, placeHolder: 'Delta or full?' },
    );
    if (!pick) return;
    items = pick.items;
  } else {
    const ok = await vscode.window.showWarningMessage(
      `Zray downloads the customer code of ${d.systemId} client ${d.client} (Z*, Y*) to this computer. ` +
        'It installs its read classes (ZCL_FETCHER_*) as local objects ($TMP) of the system: a development system only, never production.',
      { modal: true },
      'Download',
    );
    if (ok !== 'Download') return;
  }
  const bin = await host.binary();
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Zray: ${d.systemId} client ${d.client}`, cancellable: true },
    async (progress, token) => {
      progress.report({ message: 'connecting' });
      const url = await adtUrl(host, bin, d, token);
      if (!url || token.isCancellationRequested) return;
      const sys = sysArgs(d, url);
      if (!(await ensureLogin(host, bin, d, sys, token)) || token.isCancellationRequested) return;
      fs.mkdirSync(folder, { recursive: true });
      const args = ['sap', 'extract', '--out', folder, '--progress-json', ...sys];
      if (items) args.push('--items', items);
      host.log.appendLine(`zray ${args.join(' ')}`);
      const started = Date.now();
      const r = await runZray(bin, args, {
        cancel: token,
        onEvent: (e) => {
          const m = describeEvent(e);
          if (m) progress.report({ message: m });
        },
        onLine: (l) => host.log.appendLine(l),
      });
      if (token.isCancellationRequested) {
        void vscode.window.showInformationMessage('Zray: download stopped (a refetch continues from what is there).');
        return;
      }
      if (r.code !== 0) {
        void vscode.window.showErrorMessage(`Zray: the download of ${d.systemId} failed: ${lastLine(r.stderr)}`, 'Show output').then((a) => {
          if (a) host.log.show();
        });
        return;
      }
      progress.report({ message: 'analyzing across objects' });
      const run = path.join(folder, '.zray', 'run');
      const a = await runZray(bin, ['analyze', folder, '--corpus', d.systemId, '--out', run], {
        cancel: token,
        onLine: (l) => host.log.appendLine(l),
      });
      if (a.code !== 0) {
        host.log.appendLine(`analyze: ${a.stderr}`);
        void vscode.window.showWarningMessage(
          `Zray: ${d.systemId} is downloaded; its analysis across objects failed (${lastLine(a.stderr)}). The findings of each object work.`,
        );
      }
      const minutes = ((Date.now() - started) / 60000).toFixed(1);
      host.log.appendLine(`${d.systemId} client ${d.client}: downloaded to ${folder} in ${minutes} min`);
      await host.downloaded();
      void vscode.window.showInformationMessage(`Zray: ${d.systemId} client ${d.client} is downloaded (${minutes} min).`);
    },
  );
}
