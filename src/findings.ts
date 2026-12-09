// The findings view: Zray's findings and, when wanted, SAP's ATC results (docs/vscode-plan.md, D12), from the
// editor's diagnostics (vscode.languages.getDiagnostics: SAP's extension publishes ATC there with source `ATC`).
// Per document, worst first; a click opens the place.

import * as vscode from 'vscode';

const SOURCES_ZRAY = new Set(['Zray']);
const SOURCES_ATC = new Set(['ATC']);

type Node = { kind: 'file'; uri: vscode.Uri; items: vscode.Diagnostic[] } | { kind: 'finding'; uri: vscode.Uri; d: vscode.Diagnostic };

export class FindingsView implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly showAtc: () => boolean) {}

  /** Refresh soon (diagnostics come in bursts). */
  refresh(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.changed.fire(undefined), 300);
  }

  private wanted(d: vscode.Diagnostic): boolean {
    const s = d.source ?? '';
    return SOURCES_ZRAY.has(s) || (this.showAtc() && SOURCES_ATC.has(s));
  }

  getChildren(n?: Node): Node[] {
    if (n?.kind === 'file') {
      return [...n.items].sort(byWorst).map((d) => ({ kind: 'finding', uri: n.uri, d }));
    }
    if (n) return [];
    const files: Node[] = [];
    for (const [uri, ds] of vscode.languages.getDiagnostics()) {
      const items = ds.filter((d) => this.wanted(d));
      if (items.length) files.push({ kind: 'file', uri, items });
    }
    return files.sort((a, b) => label(a.uri).localeCompare(label(b.uri)));
  }

  getTreeItem(n: Node): vscode.TreeItem {
    if (n.kind === 'file') {
      const t = new vscode.TreeItem(label(n.uri), vscode.TreeItemCollapsibleState.Expanded);
      t.resourceUri = n.uri;
      t.description = `${n.items.length}`;
      t.iconPath = vscode.ThemeIcon.File;
      return t;
    }
    const d = n.d;
    const code = typeof d.code === 'object' ? String(d.code.value) : d.code !== undefined ? String(d.code) : '';
    const t = new vscode.TreeItem(d.message.split('\n')[0], vscode.TreeItemCollapsibleState.None);
    t.description = `${d.source === 'ATC' ? 'ATC ' : ''}${code} · line ${d.range.start.line + 1}`;
    t.tooltip = new vscode.MarkdownString(`**${d.source ?? ''} ${code}**\n\n${d.message}`);
    t.iconPath = icon(d.severity);
    t.command = {
      command: 'vscode.open',
      title: 'Open',
      arguments: [n.uri, { selection: d.range } satisfies vscode.TextDocumentShowOptions],
    };
    return t;
  }
}

/** The object and file of a URI: the last two segments of SAP's paths (`ZCL_X/zcl_x.clas.abap`). */
function label(uri: vscode.Uri): string {
  const segs = uri.path.split('/').filter((s) => s);
  return segs.slice(-1)[0] ?? uri.toString();
}

function byWorst(a: vscode.Diagnostic, b: vscode.Diagnostic): number {
  return a.severity - b.severity || a.range.start.line - b.range.start.line;
}

function icon(s: vscode.DiagnosticSeverity): vscode.ThemeIcon {
  switch (s) {
    case vscode.DiagnosticSeverity.Error:
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('problemsErrorIcon.foreground'));
    case vscode.DiagnosticSeverity.Warning:
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    case vscode.DiagnosticSeverity.Information:
      return new vscode.ThemeIcon('info', new vscode.ThemeColor('problemsInfoIcon.foreground'));
    default:
      return new vscode.ThemeIcon('lightbulb');
  }
}
