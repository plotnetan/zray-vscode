// The end-to-end checks inside VS Code (see test/runVscode.ts). Plain asserts: the first failure fails the run.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

const DEST = 'TST_001_DEVELOPER_EN';
const PROGRAM = `/repotree-v1/${DEST}/System Library/ZLSP/Source Code Library/Programs/ZLSP_DEMO/zlsp_demo.prog.abap`;
const NEW_CLASS = `/repotree-v1/${DEST}/System Library/ZLSP/Source Code Library/Classes/ZCL_LSP_NEW/zcl_lsp_new.clas.abap`;

/** SAP's file system, as far as the test needs it: read only, a few files. */
class SapFs implements vscode.FileSystemProvider {
  private readonly files = new Map<string, Uint8Array>();
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;
  set(p: string, text: string) {
    this.files.set(p, Buffer.from(text));
  }
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }
  stat(uri: vscode.Uri): vscode.FileStat {
    const f = this.files.get(uri.path);
    if (f) return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: f.length };
    if ([...this.files.keys()].some((k) => k.startsWith(uri.path.replace(/\/$/, '') + '/'))) {
      return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    }
    throw vscode.FileSystemError.FileNotFound(uri);
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  readFile(uri: vscode.Uri): Uint8Array {
    const f = this.files.get(uri.path);
    if (!f) throw vscode.FileSystemError.FileNotFound(uri);
    return f;
  }
  createDirectory(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
  writeFile(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
  delete(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
  rename(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
}

async function until<T>(what: string, f: () => T | undefined | Promise<T | undefined>, seconds = 90): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function zray(uri: vscode.Uri): vscode.Diagnostic[] | undefined {
  const d = vscode.languages.getDiagnostics(uri).filter((x) => x.source === 'Zray');
  return d.length ? d : undefined;
}

function code(d: vscode.Diagnostic): string {
  return typeof d.code === 'object' ? String(d.code.value) : String(d.code ?? '');
}

const isParseError = (d: vscode.Diagnostic) => /^[PL]\d{4}$/.test(code(d));

function hoverText(h: vscode.Hover[]): string {
  return h
    .flatMap((x) => x.contents)
    .map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''))
    .join('\n');
}

/** A zray server is the context (ZRAY_E2E_SERVER, the request gate lab: package ZRAYL_GATE): the language server
 * pulls it at the start, and an object of the pulled code opened through SAP's tree shows the findings. */
async function serverLeg(sap: SapFs): Promise<void> {
  const cache = process.env.ZRAY_E2E_CACHE!;
  const pulled = await until('the pull of the zray server', () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(cache, '.zray', 'server-pull.json'), 'utf8')) as { generation: number; built: string };
    } catch {
      return undefined;
    }
  });
  const server = JSON.parse(fs.readFileSync(path.join(cache, 'zray.json'), 'utf8')) as { server: { url: string; landscape: string } };
  console.log(`zray server: ${server.server.url} ${server.server.landscape}, generation ${pulled.generation} built ${pulled.built}`);
  const src = path.join(cache, 'src', 'zrayl_gate', 'ZRAYL_GATE_B.abap');
  const prog = `/repotree-v1/${DEST}/System Library/ZRAYL_GATE/Source Code Library/Programs/ZRAYL_GATE_B/zrayl_gate_b.prog.abap`;
  sap.set(prog, await until('the pulled ZRAYL_GATE_B', () => (fs.existsSync(src) ? fs.readFileSync(src, 'utf8') : undefined)));
  vscode.workspace.registerFileSystemProvider('abap', sap, { isCaseSensitive: true, isReadonly: true });
  const uri = vscode.Uri.from({ scheme: 'abap', path: prog });
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  const d = await until('SEC-006 on ZRAYL_GATE_B', () => {
    const z = zray(uri);
    return z?.some((x) => code(x) === 'SEC-006') ? z : undefined;
  });
  assert.ok(!d.some(isParseError), `parse errors: ${d.map(code)}`);
  console.log(`companion on the server's code: ${d.map(code).join(' ')}`);
}

export async function run(): Promise<void> {
  const fixture = process.env.ZRAY_E2E_FIXTURE!;
  const ws = process.env.ZRAY_E2E_WS!;
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'zray');
  assert.ok(ext, 'the extension is installed');
  await ext.activate();

  // ---- standalone: a file folder
  const file = vscode.Uri.file(path.join(ws, 'src', 'zlsp_demo.prog.abap'));
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
  const fd = await until('Zray findings on a file', () => zray(file));
  assert.ok(fd.length > 0);
  console.log(`standalone: ${fd.map(code).join(' ')}`);

  // ---- companion: SAP's documents
  const sap = new SapFs();
  if (process.env.ZRAY_E2E_SERVER) {
    await serverLeg(sap);
    console.log('e2e (zray server): ok');
    return;
  }
  sap.set(PROGRAM, fs.readFileSync(path.join(fixture, 'zlsp_demo.prog.abap'), 'utf8'));
  sap.set(
    NEW_CLASS,
    'CLASS zcl_lsp_new DEFINITION PUBLIC FINAL CREATE PUBLIC.\n  PUBLIC SECTION.\n    METHODS run.\nENDCLASS.\n' +
      'CLASS zcl_lsp_new IMPLEMENTATION.\n  METHOD run.\n    DATA lv TYPE i.\n    IF ( lv EQ 0 ).\n      lv = 1.\n    ENDIF.\n  ENDMETHOD.\nENDCLASS.\n',
  );
  vscode.workspace.registerFileSystemProvider('abap', sap, { isCaseSensitive: true, isReadonly: true });
  const prog = vscode.Uri.from({ scheme: 'abap', path: PROGRAM });
  const doc = await vscode.workspace.openTextDocument(prog);
  await vscode.window.showTextDocument(doc);
  const pd = await until('Zray findings on an abap: document', () => zray(prog));
  assert.ok(!pd.some(isParseError), `parse errors: ${pd.map(code)}`);
  console.log(`companion: ${pd.map(code).join(' ')}`);

  // the hover knows the TOP include: it comes from the downloaded system, not from SAP's document
  const hover = await until('the hover of gt_mara', async () => {
    const h = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', prog, new vscode.Position(8, 34));
    const t = hoverText(h ?? []);
    return t.includes('gt_mara') ? t : undefined;
  });
  assert.match(hover, /DATA gt_mara TYPE STANDARD TABLE OF mara\./);

  // the fixes of a finding, no folder commands
  const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
    'vscode.executeCodeActionProvider',
    prog,
    new vscode.Range(9, 2, 9, 2),
  );
  const titles = (actions ?? []).map((a) => a.title);
  assert.ok(titles.some((t) => t.includes('FIX-PAREN-COND')), `${titles}`);
  assert.ok(!titles.some((t) => /log in to SAP|whole package|MCP setup/i.test(t)), `${titles}`);

  // a fix all on save (automatic) gives nothing beside SAP
  const onSave = await vscode.commands.executeCommand<vscode.CodeAction[]>(
    'vscode.executeCodeActionProvider',
    prog,
    new vscode.Range(0, 0, 0, 0),
    vscode.CodeActionKind.SourceFixAll.value,
  );
  console.log(`fix all (asked): ${(onSave ?? []).map((a) => a.title)}`);

  // an object the download does not have: analyzed on its own
  const cls = vscode.Uri.from({ scheme: 'abap', path: NEW_CLASS });
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(cls));
  const cd = await until('Zray findings on a new class', () => zray(cls));
  assert.ok(!cd.some(isParseError), `parse errors: ${cd.map(code)}`);

  // no findings for the downloaded files: only open documents
  const published = vscode.languages
    .getDiagnostics()
    .filter(([, d]) => d.some((x) => x.source === 'Zray'))
    .map(([u]) => u);
  assert.ok(
    published.every((u) => u.scheme === 'abap' || u.fsPath.toLowerCase().startsWith(ws.toLowerCase())),
    `findings outside the open documents: ${published.map((u) => u.toString())}`,
  );

  // the findings view's commands are there
  const commands = await vscode.commands.getCommands(true);
  for (const c of ['zray.download', 'zray.refetch', 'zray.findings.refresh', 'zray.restart']) assert.ok(commands.includes(c), c);
  console.log('e2e: ok');
}
