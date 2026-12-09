// The findings view's grouping (docs/vscode-plan.md, Phase 4): by object (the document), by package then object, or
// by rule. No vscode import: the tests run it under plain node.

import { objectOfFile } from './viewer';

export type GroupBy = 'object' | 'package' | 'rule';

export const GROUP_BYS: GroupBy[] = ['object', 'package', 'rule'];

/** The package of a document, from its path:
 * - SAP's tree: `/repotree-v1/<destination>/System Library/<PACKAGE>/Source Code Library/...`
 *   (`Local Objects` for `$TMP`);
 * - a download or a `zray sap pull` folder: `.../src/<PACKAGE>/<file>`;
 * - an abapGit folder: the folder holding the file. */
export function packageOf(path: string, scheme: string): string {
  const segs = path.split('/').filter((s) => s).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  if (scheme === 'abap') {
    const lib = segs.indexOf('System Library');
    if (lib >= 0 && segs[lib + 1]) return segs[lib + 1].toUpperCase();
    if (segs.some((s) => /^local objects/i.test(s))) return '$TMP';
    return segs[1] ?? '';
  }
  const src = segs.lastIndexOf('src');
  if (src >= 0 && src + 2 < segs.length) return segs[src + 1].toUpperCase();
  return (segs[segs.length - 2] ?? '').toUpperCase();
}

/** The name of a document's object (for the tree), else its file name. */
export function objectLabel(path: string): string {
  const file = path.split('/').filter((s) => s).pop() ?? path;
  const o = objectOfFile(decodeURIComponent(file));
  return o ? (o.type === '-' ? o.name : `${o.type} ${o.name}`) : file;
}

export interface Entry<D> {
  key: string; // the document
  path: string;
  scheme: string;
  rule: string;
  item: D;
}

export interface Group<D> {
  id: string;
  label: string;
  /** a document's group: its key, to open it */
  doc?: string;
  groups: Group<D>[];
  items: Entry<D>[];
  count: number;
}

/** The tree of entries: groups sorted by name (rules: by count, most first), each with the entries of its documents. */
export function group<D>(entries: Entry<D>[], by: GroupBy): Group<D>[] {
  const byDoc = (es: Entry<D>[], prefix: string): Group<D>[] => {
    const m = new Map<string, Entry<D>[]>();
    for (const e of es) m.set(e.key, [...(m.get(e.key) ?? []), e]);
    return [...m.entries()]
      .map(([key, items]) => ({ id: `${prefix}doc:${key}`, label: objectLabel(items[0].path), doc: key, groups: [], items, count: items.length }))
      .sort((a, b) => a.label.localeCompare(b.label));
  };
  if (by === 'object') return byDoc(entries, '');
  const m = new Map<string, Entry<D>[]>();
  for (const e of entries) {
    const k = by === 'package' ? packageOf(e.path, e.scheme) || '(no package)' : e.rule || '(no rule)';
    m.set(k, [...(m.get(k) ?? []), e]);
  }
  const groups = [...m.entries()].map(([k, es]) => ({
    id: `${by}:${k}`,
    label: k,
    groups: by === 'package' ? byDoc(es, `${by}:${k}/`) : [],
    items: by === 'rule' ? es : [],
    count: es.length,
  }));
  return by === 'rule'
    ? groups.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    : groups.sort((a, b) => a.label.localeCompare(b.label));
}
