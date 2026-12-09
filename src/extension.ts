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
import { FindingsView } from './findings';

const SAP_EXTENSION = 'SAPSE.adt-vscode';

/** SAP's files Zray reads (the ABAP file format): code, CDS, behavior definitions, dictionary sources. */
const SAP_PATTERN = '**/*.{abap,acds,abdl,ddic}';
const FILE_PATTERN = '**/*.{abap,ddls,asddls,bdef,asbdef,ddlx,asddlxs,dcls,asdcls,srvd,srvdsrv}';

let ctx: vscode.ExtensionContext;
let log: vscode.LogOutputChannel;
let status: vscode.StatusBarItem;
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

/** The downloaded systems: SAP's destinations whose system has a folder here. */
function systems(): { destination: string; folder: string }[] {
  return readDestinations()
    .map((d) => ({ destination: d.id, folder: systemFolder(cacheDir(), d) }))
    .filter((s) => isDownloaded(s.folder));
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
  const server: ServerOptions = {
    command: bin,
    args: ['lsp'],
    transport: TransportKind.stdio,
    options: { env: { ...process.env, ZRAY_SELF: bin } },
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
    options: { env: { ...process.env, ZRAY_SELF: bin } },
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
  status.text = `$(telescope) Zray${s.length ? `: ${[...new Set(s.map((x) => path.basename(x.folder)))].join(', ')}` : ''}`;
  status.tooltip = new vscode.MarkdownString(
    `**Zray** ${running ? `(${running})` : '(not running)'}\n\n` +
      (s.length
        ? s.map((x) => `- ${x.destination}: \`${x.folder}\``).join('\n')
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
        const folder = systems()[0]?.folder ?? fileFolders()[0]?.uri.fsPath;
        if (!folder) return [];
        let bin: string;
        try {
          bin = await binary();
        } catch {
          return [];
        }
        return [new vscode.McpStdioServerDefinition('Zray', bin, ['mcp', folder], { ZRAY_SELF: bin })];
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
  context.subscriptions.push(log, status);
  fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });

  const findings = new FindingsView(() => config().get<boolean>('findings.showAtc', true));
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('zray.findings', findings),
    vscode.languages.onDidChangeDiagnostics(() => findings.refresh()),
    vscode.commands.registerCommand('zray.findings.refresh', () => findings.refresh()),
    vscode.commands.registerCommand('zray.findings.toggleAtc', async () => {
      await config().update('findings.showAtc', !config().get<boolean>('findings.showAtc', true), vscode.ConfigurationTarget.Global);
      findings.refresh();
    }),
    vscode.commands.registerCommand('zray.restart', restart),
    vscode.commands.registerCommand('zray.showOutput', () => log.show()),
    vscode.commands.registerCommand('zray.download', () => download('first')),
    vscode.commands.registerCommand('zray.refetch', () => download('refetch')),
    vscode.workspace.onDidChangeWorkspaceFolders(restart),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('zray.binary.path') || e.affectsConfiguration('zray.manifestUrl')) binaryPromise = undefined;
      if (['zray.binary.path', 'zray.manifestUrl', 'zray.cacheDir', 'zray.companion.enabled', 'zray.lsp'].some((k) => e.affectsConfiguration(k))) {
        void restart();
      }
      if (e.affectsConfiguration('zray.findings.showAtc')) findings.refresh();
    }),
  );
  registerMcp();
  await startAll();
}

function download(ask: 'first' | 'refetch'): Promise<void> {
  return downloadSystem(
    {
      binary,
      cacheDir,
      log,
      state: ctx.globalState,
      downloaded: async () => {
        await restart();
        mcpChanged();
      },
    },
    ask,
  );
}

export async function deactivate(): Promise<void> {
  await stopAll();
}
