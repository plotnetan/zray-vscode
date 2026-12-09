// Zray for VS Code (docs/vscode-plan.md in the Zray repository).
//
// Two language clients of the same binary (`zray lsp`):
// - companion: the documents of SAP's ABAP Development Tools for VS Code (`abap:` URIs). Zray adds its findings,
//   their fixes and its hover; SAP's extension keeps navigation, completion, the outline, saving and activation.
//   The code of each system Zray reads for context is a download on this computer (or the zray server's): the
//   language server gets the destination -> folder map in its initialization options.
// - standalone: abapGit folders, `zray sap pull` folders and the like (`file:` URIs), as in Zed.
//
// Fixes never run on save beside SAP's extension: the first edit of an `abap:` document locks the object in SAP.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node';
import { resolveBinary } from './binary';
import { isDownloaded, readDestinations, systemFolder } from './destinations';
import { downloadSystem } from './download';
import { contextState, describeContext, GateItem, gateItems, gatePage, hasServerFile, mcpUrl, serverConfig, serverSystem, writeServerFile } from './server';
import { FindingsView } from './findings';
import { GROUP_BYS, GroupBy } from './grouping';
import { framePage, objectOfFile, ObjectRef, startViewer, View, Viewer, viewPath } from './viewer';

const SAP_EXTENSION = 'SAPSE.adt-vscode';

/** SAP's files Zray reads (the ABAP file format): code, CDS, behavior definitions, dictionary sources. */
const SAP_PATTERN = '**/*.{abap,acds,abdl,ddic}';
const FILE_PATTERN = '**/*.{abap,ddls,asddls,bdef,asbdef,ddlx,asddlxs,dcls,asdcls,srvd,srvdsrv}';

let ctx: vscode.ExtensionContext;
let log: vscode.LogOutputChannel;
let status: vscode.StatusBarItem;
let production: vscode.StatusBarItem;
let binaryPromise: Promise<string> | undefined;
let companion: LanguageClient | undefined;
let standalone: LanguageClient | undefined;

function config() {
  return vscode.workspace.getConfiguration('zray');
}

function binary(): Promise<string> {
  binaryPromise ??= resolveBinary({
    configured: config().get<string>('binary.path', ''),
    manifestUrl: config().get<string>('manifestUrl', ''),
    storage: ctx.globalStorageUri.fsPath,
  }).then(
    (b) => {
      log.appendLine(`zray: ${b}`);
      return b;
    },
    (e: Error) => {
      binaryPromise = undefined;
      throw e;
    },
  );
  return binaryPromise;
}

function cacheDir(): string {
  const c = config().get<string>('cacheDir', '').trim();
  return c || path.join(ctx.globalStorageUri.fsPath, 'systems');
}

/** The systems with context: SAP's destinations whose system has a download here, or a folder the zray server fills. */
function systems(): { destination: string; folder: string }[] {
  return readDestinations()
    .map((d) => ({ destination: d.id, folder: systemFolder(cacheDir(), d) }))
    .filter((s) => isDownloaded(s.folder) || hasServerFile(s.folder));
}

/** The zray server's settings (zray.server.*), when set. */
function server() {
  return serverConfig((k) => config().get(k));
}

const TOKEN = 'zray.serverToken';

/** The zray server's token: VS Code's secret storage, else ZRAY_SERVER_TOKEN of VS Code's environment (as zray). */
async function serverToken(): Promise<string | undefined> {
  return (await ctx.secrets.get(TOKEN)) || process.env.ZRAY_SERVER_TOKEN?.trim() || undefined;
}

/** The environment of zray: itself, and the zray server's token. */
async function zrayEnv(bin: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env, ZRAY_SELF: bin };
  const token = await serverToken();
  if (token) env.ZRAY_SERVER_TOKEN = token;
  return env;
}

/** With a zray server: each destination's folder names it (zray lsp pulls into it). */
function prepareServerFolders(): void {
  const c = server();
  if (!c) return;
  for (const d of readDestinations()) {
    const folder = systemFolder(cacheDir(), d);
    const w = writeServerFile(folder, c, serverSystem(c, d.systemId));
    if (w === 'written') log.appendLine(`${d.id}: ${folder} is served by ${c.url}`);
    if (w === 'unreadable') log.warn(`${d.id}: ${path.join(folder, 'zray.json')} is not plain JSON: name the server there ("server": { "url", "landscape", "system" })`);
  }
}

function sapPresent(): boolean {
  return (
    vscode.extensions.getExtension(SAP_EXTENSION) !== undefined ||
    (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.scheme === 'abap')
  );
}

function fileFolders(): vscode.WorkspaceFolder[] {
  return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
}

/** Never fix all on save beside SAP's extension (an edit locks the object): only when asked. */
const noFixAllOnSave: LanguageClientOptions['middleware'] = {
  provideCodeActions: (document, range, context, token, next) => {
    const fixAll = context.only?.contains(vscode.CodeActionKind.SourceFixAll) ?? false;
    if (fixAll && context.triggerKind === vscode.CodeActionTriggerKind.Automatic) return [];
    return next(document, range, context, token);
  },
};

async function startCompanion(): Promise<void> {
  if (!config().get<boolean>('companion.enabled', true) || !sapPresent()) return;
  const bin = await binary();
  prepareServerFolders();
  const server: ServerOptions = {
    command: bin,
    args: ['lsp'],
    transport: TransportKind.stdio,
    options: { env: await zrayEnv(bin) },
  };
  const s = systems();
  const client: LanguageClientOptions = {
    documentSelector: [{ scheme: 'abap', pattern: SAP_PATTERN }],
    initializationOptions: { ...config().get<object>('lsp', {}), companion: { systems: s } },
    outputChannel: log,
    middleware: noFixAllOnSave,
  };
  companion = new LanguageClient('zray.companion', 'Zray (beside SAP)', server, client);
  await companion.start();
  log.appendLine(`companion: ${s.length ? s.map((x) => `${x.destination} -> ${x.folder}`).join(', ') : 'no system downloaded yet'}`);
}

async function startStandalone(): Promise<void> {
  if (fileFolders().length === 0) return;
  const bin = await binary();
  const server: ServerOptions = {
    command: bin,
    args: ['lsp'],
    transport: TransportKind.stdio,
    options: { env: await zrayEnv(bin) },
  };
  const client: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'abap' },
      { scheme: 'file', pattern: FILE_PATTERN },
    ],
    initializationOptions: config().get<object>('lsp', {}),
    outputChannel: log,
  };
  standalone = new LanguageClient('zray.standalone', 'Zray', server, client);
  await standalone.start();
}

async function startAll(): Promise<void> {
  try {
    await Promise.all([startCompanion(), startStandalone()]);
  } catch (e) {
    const m = (e as Error).message;
    log.appendLine(`start: ${m}`);
    void vscode.window.showErrorMessage(`Zray: ${m}`, 'Show output').then((a) => a && log.show());
  }
  updateStatus();
}

async function stopAll(): Promise<void> {
  const c = [companion, standalone];
  companion = undefined;
  standalone = undefined;
  await Promise.all(c.map((x) => x?.stop().catch(() => undefined)));
}

async function restart(): Promise<void> {
  await stopAll();
  await startAll();
}

function updateStatus(): void {
  const s = systems();
  const running = [companion && 'beside SAP', standalone && 'folders'].filter(Boolean).join(', ');
  const states = new Map(s.map((x) => [x.folder, contextState(x.folder)]));
  const names = [...new Set(s.map((x) => `${states.get(x.folder)?.source === 'server' ? '$(cloud) ' : ''}${path.basename(x.folder)}`))];
  status.text = `$(telescope) Zray${names.length ? `: ${names.join(', ')}` : ''}`;
  status.tooltip = new vscode.MarkdownString(
    `**Zray** ${running ? `(${running})` : '(not running)'}\n\n` +
      (s.length
        ? s.map((x) => `- ${x.destination}: ${describeContext(states.get(x.folder)!)}, \`${x.folder}\``).join('\n')
        : sapPresent()
          ? 'No system downloaded: the findings of each object only. [Download the system\'s code](command:zray.download)'
          : ''),
  );
  status.tooltip.isTrusted = { enabledCommands: ['zray.download'] };
  status.command = s.length ? 'zray.refetch' : sapPresent() ? 'zray.download' : 'zray.showOutput';
  status.show();
}

/** The MCP server for VS Code's agent: `zray mcp` on a downloaded system, else on the first folder. */
function registerMcp(): void {
  const lm = (vscode as unknown as { lm?: { registerMcpServerDefinitionProvider?: Function } }).lm;
  if (!lm?.registerMcpServerDefinitionProvider) return;
  const changed = new vscode.EventEmitter<void>();
  ctx.subscriptions.push(
    lm.registerMcpServerDefinitionProvider('zray.mcp', {
      onDidChangeMcpServerDefinitions: changed.event,
      provideMcpServerDefinitions: async () => {
        const defs: vscode.McpServerDefinition[] = [];
        // the company's zray server: every system of the landscape, its runtime and its tools (Streamable HTTP)
        const c = server();
        const token = await serverToken();
        if (c && token) {
          defs.push(
            new vscode.McpHttpServerDefinition(`Zray server (${c.landscape})`, vscode.Uri.parse(mcpUrl(c)), { Authorization: `Bearer ${token}` }),
          );
        }
        const folder = systems()[0]?.folder ?? fileFolders()[0]?.uri.fsPath;
        if (!folder) return defs;
        let bin: string;
        try {
          bin = await binary();
        } catch {
          return defs;
        }
        const env = await zrayEnv(bin);
        defs.push(
          new vscode.McpStdioServerDefinition('Zray', bin, ['mcp', folder], { ZRAY_SELF: bin, ...(env.ZRAY_SERVER_TOKEN ? { ZRAY_SERVER_TOKEN: env.ZRAY_SERVER_TOKEN } : {}) }),
        );
        log.appendLine(`MCP servers: ${defs.map((d) => (d instanceof vscode.McpHttpServerDefinition ? `${d.label} ${d.uri.toString()}` : `${d.label} (zray mcp ${folder})`)).join(', ')}`);
        return defs;
      },
    }) as vscode.Disposable,
    changed,
  );
  mcpChanged = () => changed.fire();
}
let mcpChanged: () => void = () => undefined;

/** ZRAY_LOG_FILE: the output channel also into a file (the end-to-end tests read it). */
function mirrorLog(channel: vscode.LogOutputChannel, file: string | undefined): void {
  if (!file) return;
  const c = channel as unknown as Record<string, (...a: unknown[]) => void>;
  for (const m of ['append', 'appendLine', 'trace', 'debug', 'info', 'warn', 'error']) {
    const orig = c[m].bind(channel);
    c[m] = (...a: unknown[]) => {
      try {
        fs.appendFileSync(file, `${m}: ${a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')}
`);
      } catch {
        /* the log is best effort */
      }
      orig(...a);
    };
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  ctx = context;
  log = vscode.window.createOutputChannel('Zray', { log: true });
  mirrorLog(log, process.env.ZRAY_LOG_FILE);
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  production = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 11);
  context.subscriptions.push(log, status, production);
  fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });

  const findings = new FindingsView(
    () => config().get<boolean>('findings.showAtc', true),
    () => {
      const g = config().get<string>('findings.groupBy', 'object');
      return (GROUP_BYS as string[]).includes(g) ? (g as GroupBy) : 'object';
    },
  );
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('zray.findings', findings),
    vscode.languages.onDidChangeDiagnostics(() => findings.refresh()),
    vscode.commands.registerCommand('zray.findings.refresh', () => findings.refresh()),
    vscode.commands.registerCommand('zray.findings.toggleAtc', async () => {
      await config().update('findings.showAtc', !config().get<boolean>('findings.showAtc', true), vscode.ConfigurationTarget.Global);
      findings.refresh();
    }),
    vscode.commands.registerCommand('zray.findings.groupBy', async () => {
      const now = config().get<string>('findings.groupBy', 'object');
      const labels: Record<GroupBy, string> = { object: 'Object', package: 'Package, then object', rule: 'Rule' };
      const pick = await vscode.window.showQuickPick(
        GROUP_BYS.map((g) => ({ label: labels[g], description: g === now ? 'now' : undefined, g })),
        { title: 'Zray: group the findings by' },
      );
      if (pick) await config().update('findings.groupBy', pick.g, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand('zray.restart', restart),
    vscode.commands.registerCommand('zray.showOutput', () => log.show()),
    vscode.commands.registerCommand('zray.download', () => download('first')),
    vscode.commands.registerCommand('zray.refetch', () => download('refetch')),
    vscode.commands.registerCommand('zray.server.setToken', async () => {
      const c = server();
      const t = await vscode.window.showInputBox({
        title: "Zray: the zray server's access token",
        prompt: c ? `A personal access token from ${c.url}/web/tokens (kept in VS Code's secret storage). Empty: remove it.` : 'Set zray.server.url and zray.server.landscape first.',
        password: true,
        ignoreFocusOut: true,
      });
      if (t === undefined) return;
      if (t.trim()) await ctx.secrets.store(TOKEN, t.trim());
      else await ctx.secrets.delete(TOKEN);
      mcpChanged();
      await restart();
    }),
    vscode.commands.registerCommand('zray.gate.show', showGate),
    vscode.commands.registerCommand('zray.view.dashboard', () => showView('dashboard')),
    vscode.commands.registerCommand('zray.view.object', () => showView('object')),
    vscode.commands.registerCommand('zray.view.diagram', () => showView('diagram')),
    vscode.commands.registerCommand('zray.view.whereUsed', () => showView('whereused')),
    vscode.commands.registerCommand('zray.view.graph', () => showView('graph')),
    vscode.commands.registerCommand('zray.view.runs', () => showView('runs')),
    vscode.window.onDidChangeActiveTextEditor(updateProductionBadge),
    vscode.workspace.onDidChangeWorkspaceFolders(restart),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('zray.binary.path') || e.affectsConfiguration('zray.manifestUrl')) binaryPromise = undefined;
      if (['zray.binary.path', 'zray.manifestUrl', 'zray.cacheDir', 'zray.companion.enabled', 'zray.lsp', 'zray.server'].some((k) => e.affectsConfiguration(k))) {
        void restart();
      }
      if (e.affectsConfiguration('zray.server')) mcpChanged();
      if (e.affectsConfiguration('zray.findings.showAtc') || e.affectsConfiguration('zray.findings.groupBy')) findings.refresh();
      if (e.affectsConfiguration('zray.productionSystems') || e.affectsConfiguration('zray.server')) updateProductionBadge();
    }),
  );
  registerMcp();
  updateProductionBadge();
  // the analysis' time in the status bar follows the language server's pulls and the refetches
  const tick = setInterval(() => status.text && updateStatus(), 60_000);
  context.subscriptions.push({ dispose: () => clearInterval(tick) });
  await startAll();
}

// ---- the views: the web viewer of a folder in a webview (Phase 4)

const viewers = new Map<string, Promise<Viewer>>();
const panels = new Map<string, vscode.WebviewPanel>();

/** The folder and the object of the active document: a SAP document's system folder, else its workspace folder. */
function activeContext(): { folder?: string; object?: ObjectRef } {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc) return { folder: systems()[0]?.folder ?? fileFolders()[0]?.uri.fsPath };
  const object = objectOfFile(doc.uri.path);
  if (doc.uri.scheme === 'abap') {
    const dest = decodeURIComponent(doc.uri.path.split('/').filter((s) => s)[1] ?? '').toLowerCase();
    const s = systems().find((x) => x.destination.toLowerCase() === dest);
    return { folder: s?.folder, object };
  }
  return { folder: vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath ?? fileFolders()[0]?.uri.fsPath, object };
}

function viewerOf(bin: string, folder: string): Promise<Viewer> {
  const key = folder.toLowerCase();
  let v = viewers.get(key);
  if (!v) {
    v = zrayEnv(bin).then((env) => startViewer(bin, folder, env, (l) => log.appendLine(`view: ${l}`)));
    viewers.set(key, v);
    v.then(
      (x) => x.child.on('exit', () => viewers.delete(key)),
      () => viewers.delete(key),
    );
  }
  return v;
}

async function showView(view: View): Promise<void> {
  const { folder, object } = activeContext();
  if (!folder) {
    const sap = vscode.window.activeTextEditor?.document.uri.scheme === 'abap';
    void vscode.window.showWarningMessage(
      sap ? "Zray: the views need the system's code: download it first." : 'Zray: open a folder or a SAP object first.',
      ...(sap ? ['Download'] : []),
    ).then((a) => a && vscode.commands.executeCommand('zray.download'));
    return;
  }
  if (!object && !['dashboard', 'runs', 'graph'].includes(view)) {
    void vscode.window.showWarningMessage('Zray: open an object (a SAP document or a file of the folder) first.');
    return;
  }
  const bin = await binary();
  let v: Viewer;
  try {
    v = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Zray: starting the viewer (indexing the folder)' },
      () => viewerOf(bin, folder),
    );
  } catch (e) {
    void vscode.window.showErrorMessage(`Zray: the viewer did not start: ${(e as Error).message}`);
    return;
  }
  const external = await vscode.env.asExternalUri(vscode.Uri.parse(v.url));
  const base = external.toString(true).replace(/\/?$/, '/');
  const src = base + viewPath(view, object);
  const key = folder.toLowerCase();
  let panel = panels.get(key);
  const title = `Zray: ${object && view !== 'dashboard' && view !== 'runs' ? object.name : path.basename(folder)}`;
  if (!panel) {
    panel = vscode.window.createWebviewPanel('zray.viewer', title, vscode.ViewColumn.Beside, {
      // the framed viewer runs its own scripts: a sandbox without scripts would pass to the frame; this page has none (its CSP)
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    panels.set(key, panel);
    panel.onDidDispose(() => panels.delete(key));
  }
  panel.title = title;
  panel.webview.html = framePage(src, new URL(base).origin, title);
  panel.reveal(vscode.ViewColumn.Beside);
}

/** The zray server's request gate: the verdicts of the landscape's released requests; one opens on the server's page. */
async function showGate(): Promise<void> {
  const c = server();
  if (!c) {
    void vscode.window.showWarningMessage('Zray: the request gate is on a zray server: set zray.server.url and zray.server.landscape.');
    return;
  }
  const token = await serverToken();
  if (!token) {
    const a = await vscode.window.showWarningMessage(`Zray: no access token for ${c.url} yet.`, 'Set token');
    if (a) await vscode.commands.executeCommand('zray.server.setToken');
    return;
  }
  let items: GateItem[];
  try {
    const r = await fetch(`${c.url}/api/gate/${encodeURIComponent(c.landscape)}?limit=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    const body = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    items = gateItems(body);
  } catch (e) {
    void vscode.window.showErrorMessage(`Zray: the request gate of ${c.url}: ${(e as Error).message}`);
    return;
  }
  if (items.length === 0) {
    void vscode.window.showInformationMessage(`Zray: no verdicts in ${c.landscape} yet.`);
    return;
  }
  const pick = await vscode.window.showQuickPick(items, {
    title: `Zray: request gate of ${c.landscape}`,
    placeHolder: 'A released request: its verdict on the server',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (pick) await vscode.env.openExternal(vscode.Uri.parse(gatePage(c, c.fallback, pick.transport)));
}

function stopViewers(): void {
  for (const v of viewers.values()) void v.then((x) => x.child.kill(), () => undefined);
  viewers.clear();
}

/** The production badge: the active SAP document's system is a production system (zray.productionSystems, or the
 * zray server's system PRD for it). */
function updateProductionBadge(): void {
  const doc = vscode.window.activeTextEditor?.document;
  let sid: string | undefined;
  if (doc?.uri.scheme === 'abap') {
    const dest = decodeURIComponent(doc.uri.path.split('/').filter((s) => s)[1] ?? '').toLowerCase();
    sid = readDestinations().find((d) => d.id.toLowerCase() === dest)?.systemId;
  }
  const c = server();
  const prd =
    !!sid &&
    (config().get<string[]>('productionSystems', []).some((x) => x.toUpperCase() === sid!.toUpperCase()) || (!!c && serverSystem(c, sid) === 'PRD'));
  if (prd) {
    production.text = `$(warning) ${sid}: production`;
    production.tooltip = `${sid} is a production system: Zray reads only; fixes are never applied on save.`;
    production.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    production.show();
  } else {
    production.hide();
  }
}

function download(ask: 'first' | 'refetch'): Promise<void> {
  return downloadSystem(
    {
      binary,
      cacheDir,
      server,
      env: zrayEnv,
      log,
      state: ctx.globalState,
      downloaded: async () => {
        stopViewers(); // the next view reads the new download
        await restart();
        mcpChanged();
      },
    },
    ask,
  );
}

export async function deactivate(): Promise<void> {
  stopViewers();
  await stopAll();
}
