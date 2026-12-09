// The extension in a real VS Code (@vscode/test-electron), driven through the API only (never keystrokes: an edit of
// an `abap:` document would lock the object in SAP).
//
// Without SAP: the suite serves an `abap:` file system with SAP's URI layout itself; SAP's destinations file is in
// a test home folder; the "downloaded" system is the Zray LSP fixture. The zray binary: ZRAY_BIN, else the debug
// build of the Zray repository beside this one.
//
// ZRAY_E2E_SERVER="<url> <landscape> <system>": a running zray server is the system's context instead (its token, if
// it needs one, in ZRAY_SERVER_TOKEN): the language server pulls it, and the suite checks the pulled code beside SAP.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

/** The settings of ZRAY_E2E_SERVER: SAP's system TST is the server's `<system>`. */
function serverSettings(): Record<string, unknown> {
  const [url, landscape, system] = (process.env.ZRAY_E2E_SERVER ?? '').split(/\s+/).filter(Boolean);
  if (!url) return {};
  if (!landscape || !system) throw new Error('ZRAY_E2E_SERVER="<url> <landscape> <system>"');
  return { 'zray.server.url': url, 'zray.server.landscape': landscape, 'zray.server.systems': { TST: system } };
}

async function main(): Promise<void> {
  const repo = path.resolve(__dirname, '..');
  const zrayRepo = process.env.ZRAY_REPO ?? path.resolve(repo, '..', 'zray');
  const bin = process.env.ZRAY_BIN ?? path.join(zrayRepo, 'target', 'debug', process.platform === 'win32' ? 'zray.exe' : 'zray');
  const fixture = path.join(zrayRepo, 'tests', 'fixtures', 'lsp');
  if (!fs.existsSync(bin) || !fs.existsSync(fixture)) throw new Error(`needs ${bin} and ${fixture} (set ZRAY_BIN / ZRAY_REPO)`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zray-vscode-e2e-'));
  const copy = (to: string) => {
    fs.cpSync(path.join(fixture, 'src'), path.join(to, 'src'), { recursive: true });
    fs.copyFileSync(path.join(fixture, 'indexed-ddic.json'), path.join(to, 'indexed-ddic.json'));
  };
  // SAP's destination
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.adtls'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.adtls', 'destinations.json'),
    JSON.stringify({
      formatVersion: '1.0',
      destinations: [
        {
          id: 'TST_001_DEVELOPER_EN',
          protocol: 'rfc',
          properties: { systemId: 'TST', applicationServer: 'localhost', systemNumber: '99', client: '001', language: 'EN', user: 'DEVELOPER' },
        },
      ],
    }),
  );
  // the system's download
  const cache = path.join(root, 'cache');
  copy(path.join(cache, 'TST-001'));
  fs.mkdirSync(path.join(cache, 'TST-001', '.sap'));
  // an abapGit-like folder (standalone)
  const ws = path.join(root, 'ws');
  copy(ws);
  const workspace = path.join(root, 'test.code-workspace');
  fs.writeFileSync(
    workspace,
    JSON.stringify({ folders: [{ path: ws }, { uri: 'abap:/repotree-v1/TST_001_DEVELOPER_EN', name: 'TST (SAP)' }] }),
  );
  const userData = path.join(root, 'user');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.writeFileSync(
    path.join(userData, 'User', 'settings.json'),
    JSON.stringify({
      'security.workspace.trust.enabled': false,
      'zray.binary.path': bin,
      'zray.manifestUrl': '',
      'zray.cacheDir': cache,
      'zray.lsp': { release: 758 },
      ...serverSettings(),
    }),
  );
  try {
    await runTests({
      // VSCODE_EXE: an installed VS Code (no download); else test-electron downloads the stable one
      vscodeExecutablePath: process.env.VSCODE_EXE || undefined,
      extensionDevelopmentPath: repo,
      extensionTestsPath: path.join(__dirname, 'suite', 'index.js'),
      launchArgs: [workspace, '--user-data-dir', userData, '--disable-extensions', '--skip-welcome', '--skip-release-notes'],
      extensionTestsEnv: {
        ZRAY_LOG_FILE: path.join(root, 'zray.log'),
        USERPROFILE: home,
        HOME: home,
        ZRAY_E2E_FIXTURE: path.join(fixture, 'src'),
        ZRAY_E2E_WS: ws,
        ZRAY_E2E_CACHE: path.join(cache, 'TST-001'),
        ZRAY_E2E_SERVER: process.env.ZRAY_E2E_SERVER ?? '',
      },
    });
  } catch (e) {
    const log = path.join(root, 'zray.log');
    if (fs.existsSync(log)) console.error(`---- the extension's log
${fs.readFileSync(log, 'utf8')}`);
    throw e;
  } finally {
    if (!process.env.ZRAY_E2E_KEEP) fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
