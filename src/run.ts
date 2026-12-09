// Running zray: arguments only (no shell), an optional line on standard input (a password: never an argument,
// never logged), the JSON progress lines of stderr as events.

import { spawn } from 'node:child_process';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  stdin?: string;
  /** Each JSON line of stderr (`--progress-json`) */
  onEvent?: (e: Record<string, unknown>) => void;
  /** Each other line of stderr */
  onLine?: (line: string) => void;
  /** Kills the process when it fires */
  cancel?: { onCancellationRequested(f: () => void): unknown };
  env?: NodeJS.ProcessEnv;
}

export function runZray(bin: string, args: string[], o: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: { ...process.env, ...o.env, ZRAY_SELF: bin },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let partial = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
      partial += d;
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() ?? '';
      for (const l of lines) line(l);
    });
    const line = (l: string) => {
      const t = l.trim();
      if (!t) return;
      if (t.startsWith('{') && o.onEvent) {
        try {
          o.onEvent(JSON.parse(t) as Record<string, unknown>);
          return;
        } catch {
          /* not JSON after all */
        }
      }
      o.onLine?.(t);
    };
    o.cancel?.onCancellationRequested(() => child.kill());
    child.on('error', reject);
    child.on('close', (code) => {
      if (partial) line(partial);
      resolve({ code: code ?? -1, stdout, stderr });
    });
    if (o.stdin !== undefined) child.stdin.write(o.stdin + '\n');
    child.stdin.end();
  });
}

/** A progress event of `zray sap extract --progress-json` as one line: `{"item","table","rows","of"}` per page,
 *  `{"item","status","rows","seconds"}` per item and round. */
export function describeEvent(e: Record<string, unknown>): string | undefined {
  const item = typeof e.item === 'string' ? e.item.toUpperCase() : undefined;
  if (!item) return undefined;
  if (typeof e.status === 'string') {
    const rows = typeof e.rows === 'number' ? `, ${e.rows.toLocaleString('en-US')} rows` : '';
    return `${item}: ${e.status}${rows}`;
  }
  if (typeof e.table === 'string') {
    const of = typeof e.of === 'number' && e.of > 0 ? ` of ${e.of.toLocaleString('en-US')}` : '';
    const rows = typeof e.rows === 'number' ? ` ${e.rows.toLocaleString('en-US')}${of}` : '';
    return `${item}: ${e.table}${rows}`;
  }
  return undefined;
}
