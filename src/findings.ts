// The findings view: Zray's findings and, when wanted, SAP's ATC results (docs/vscode-plan.md, D12), from the
// editor's diagnostics (vscode.languages.getDiagnostics: SAP's extension publishes ATC there with source `ATC`).
// Grouped by object, by package then object, or by rule (zray.findings.groupBy); worst first; a click opens the place.

import * as vscode from 'vscode';
import { Entry, group, Group, GroupBy } from './grouping';

const SOURCES_ZRAY = new Set(['Zray']);
const SOURCES_ATC = new Set(['ATC']);

type Found = { uri: vscode.Uri; d: vscode.Diagnostic };
type Node = { kind: 'group'; g: Group<Found> } | { kind: 'finding'; f: Found; withFile: boolean };

export class FindingsView implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly showAtc: () => boolean,
    private readonly groupBy: () => GroupBy,
  ) {}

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
    if (n?.kind === 'finding') return [];
    if (n) {
      const items = [...n.g.items].sort((a, b) => byWorst(a.item.d, b.item.d));
      return [
        ...n.g.groups.map((g): Node => ({ kind: 'group', g })),
        ...items.map((e): Node => ({ kind: 'finding', f: e.item, withFile: !n.g.doc })),
      ];
    }
    const entries: Entry<Found>[] = [];
    for (const [uri, ds] of vscode.languages.getDiagnostics()) {
      for (const d of ds.filter((x) => this.wanted(x))) {
        entries.push({ key: uri.toString(), path: uri.path, scheme: uri.scheme, rule: codeOf(d) || d.source || '', item: { uri, d } });
      }
    }
    return group(entries, this.groupBy()).map((g) => ({ kind: 'group', g }));
  }

  getTreeItem(n: Node): vscode.TreeItem {
    if (n.kind === 'group') {
      const g = n.g;
      const open = this.groupBy() !== 'rule' || g.count <= 20;
      const t = new vscode.TreeItem(g.label, open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      t.id = g.id;
      t.description = `${g.count}`;
      if (g.doc) {
        t.resourceUri = vscode.Uri.parse(g.doc);
        t.iconPath = vscode.ThemeIcon.File;
        t.tooltip = t.resourceUri.path;
      } else {
        t.iconPath = new vscode.ThemeIcon(this.groupBy() === 'package' ? 'package' : 'law');
      }
      return t;
    }
    const { uri, d } = n.f;
    const code = codeOf(d);
    const t = new vscode.TreeItem(d.message.split('\n')[0], vscode.TreeItemCollapsibleState.None);
    const where = n.withFile ? `${uri.path.split('/').pop() ?? ''}:${d.range.start.line + 1}` : `line ${d.range.start.line + 1}`;
    t.description = `${d.source === 'ATC' ? 'ATC ' : ''}${n.withFile ? '' : `${code} · `}${decodeURIComponent(where)}`;
    t.tooltip = new vscode.MarkdownString(`**${d.source ?? ''} ${code}**\n\n${d.message}`);
    t.iconPath = icon(d.severity);
    t.command = {
      command: 'vscode.open',
      title: 'Open',
      arguments: [uri, { selection: d.range } satisfies vscode.TextDocumentShowOptions],
    };
    return t;
  }
}

function codeOf(d: vscode.Diagnostic): string {
  return typeof d.code === 'object' ? String(d.code.value) : d.code !== undefined ? String(d.code) : '';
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
