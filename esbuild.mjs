// Bundles the extension (dist/extension.js) and, with --tests, the tests (out/).
import * as esbuild from 'esbuild';
import { existsSync, readdirSync } from 'node:fs';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: !production,
  minify: production,
  external: ['vscode'],
  logLevel: 'info',
};

const builds = [{ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js' }];
if (tests) {
  const unit = readdirSync('test/unit').filter((f) => f.endsWith('.test.ts')).map((f) => `test/unit/${f}`);
  builds.push({ ...common, entryPoints: unit, outdir: 'out/unit' });
  if (existsSync('test/runVscode.ts')) {
    builds.push({ ...common, entryPoints: ['test/runVscode.ts'], outfile: 'out/runVscode.js', external: ['vscode', '@vscode/test-electron'] });
    builds.push({ ...common, entryPoints: ['test/suite/index.ts'], outfile: 'out/suite/index.js' });
  }
}

if (watch) {
  for (const b of builds) (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
