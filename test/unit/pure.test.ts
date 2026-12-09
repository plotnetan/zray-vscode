// The parts without VS Code: node --test.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { binaryName, download, newestLocal, platformKey, sha256 } from '../../src/binary';
import { destinationOfPath, parseDestinations, systemFolder, sysArgs } from '../../src/destinations';
import { describeEvent } from '../../src/run';
import { extractFromZip, listZip } from '../../src/unzip';
import { contextState, describeContext, gateItems, gatePage, hasServerFile, mcpUrl, pullArgs, serverConfig, serverSystem, writeServerFile } from '../../src/server';
import { framePage, objectOfFile, viewerUrl, viewPath } from '../../src/viewer';
import { group, packageOf } from '../../src/grouping';

test('findings view: the package of a document, groups by object, package and rule', () => {
  const sap = '/repotree-v1/A4H_001_DEVELOPER_EN/System%20Library/Z_BADI_CHECK/Source%20Code%20Library/Programs/Z_BADI_CHECK/z_badi_check.prog.abap';
  assert.equal(packageOf(sap, 'abap'), 'Z_BADI_CHECK');
  assert.equal(packageOf('/repotree-v1/D/Local%20Objects/Programs/ZX/zx.prog.abap', 'abap'), '$TMP');
  assert.equal(packageOf('/c:/sys/A4H-001/src/Z_FLIGHT_REF_PREP/ZCL_E1_TRN====CM001.abap', 'file'), 'Z_FLIGHT_REF_PREP');
  assert.equal(packageOf('/c:/repo/zpkg/zcl_x.clas.abap', 'file'), 'ZPKG');
  const e = (key: string, path: string, rule: string) => ({ key, path, scheme: 'abap', rule, item: rule });
  const entries = [
    e('a', sap, 'CONV-007'),
    e('a', sap, 'DEAD-002'),
    e('b', '/repotree-v1/D/System%20Library/Z_FLIGHT_REF_PREP/Source%20Code%20Library/Classes/ZCL_E1_TRN/zcl_e1_trn.clas.abap', 'CONV-007'),
  ];
  const byObject = group(entries, 'object');
  assert.deepEqual(byObject.map((g) => [g.label, g.count]), [['CLAS ZCL_E1_TRN', 1], ['PROG Z_BADI_CHECK', 2]]);
  const byPackage = group(entries, 'package');
  assert.deepEqual(byPackage.map((g) => [g.label, g.count, g.groups.map((x) => x.label)]), [
    ['Z_BADI_CHECK', 2, ['PROG Z_BADI_CHECK']],
    ['Z_FLIGHT_REF_PREP', 1, ['CLAS ZCL_E1_TRN']],
  ]);
  const byRule = group(entries, 'rule');
  assert.deepEqual(byRule.map((g) => [g.label, g.count, g.items.length]), [['CONV-007', 2, 2], ['DEAD-002', 1, 1]]);
  assert.equal(new Set([...byObject, ...byPackage, ...byPackage.flatMap((g) => g.groups), ...byRule].map((g) => g.id)).size, 8, 'ids are unique');
});

/** SAP's destinations file as its wizard writes it (Phase 0, A4H). */
const A4H = JSON.stringify({
  formatVersion: '1.0',
  destinations: [
    {
      id: 'A4H_001_DEVELOPER_EN',
      protocol: 'rfc',
      properties: {
        systemId: 'A4H',
        ssoEnabled: 'false',
        applicationServer: 'localhost',
        systemNumber: '00',
        client: '001',
        language: 'EN',
        user: 'DEVELOPER',
        sncType: '0',
      },
    },
    { id: 'BTP_TRIAL', protocol: 'http', properties: { url: 'https://x.abap.eu10.hana.ondemand.com', ssoEnabled: 'true' } },
    { nothing: true },
  ],
});

test('SAP destinations', () => {
  const d = parseDestinations(A4H);
  assert.equal(d.length, 2);
  assert.deepEqual(
    { ...d[0] },
    {
      id: 'A4H_001_DEVELOPER_EN',
      protocol: 'rfc',
      systemId: 'A4H',
      client: '001',
      user: 'DEVELOPER',
      language: 'EN',
      host: 'localhost',
      systemNumber: '00',
      url: undefined,
      sso: false,
    },
  );
  assert.equal(d[1].systemId, 'BTP');
  assert.equal(d[1].url, 'https://x.abap.eu10.hana.ondemand.com');
  assert.equal(d[1].sso, true);
  assert.deepEqual(parseDestinations('not json'), []);
  assert.deepEqual(parseDestinations('{}'), []);
});

test('folder and options of a system', () => {
  const [a4h, btp] = parseDestinations(A4H);
  assert.equal(systemFolder('/c', a4h), path.join('/c', 'A4H-001'));
  assert.equal(systemFolder('/c', btp), path.join('/c', 'BTP-000'));
  assert.deepEqual(sysArgs(a4h, 'http://localhost:50000'), ['--url', 'http://localhost:50000', '--client', '001', '--user', 'DEVELOPER']);
  assert.deepEqual(sysArgs(btp, btp.url!).slice(-2), ['--logon', 'kerberos']);
  assert.equal(destinationOfPath('/repotree-v1/A4H_001_DEVELOPER_EN/System%20Library/Z/x.prog.abap'), 'A4H_001_DEVELOPER_EN');
  assert.equal(destinationOfPath('/repotree-v1'), undefined);
});

test('progress events', () => {
  assert.equal(describeEvent({ item: 'src', status: 'done', rows: 12345, seconds: 3 }), 'SRC: done, 12,345 rows');
  assert.equal(describeEvent({ item: 'ddic', table: 'DD03L', rows: 5000, of: 120000 }), 'DDIC: DD03L 5,000 of 120,000');
  assert.equal(describeEvent({ nothing: 1 }), undefined);
});

/** A zip of files, stored or deflated (the test's own writer). */
function zip(files: { name: string; data: Buffer; deflate: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const body = f.deflate ? zlib.deflateRawSync(f.data) : f.data;
    const name = Buffer.from(f.name);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(f.deflate ? 8 : 0, 8);
    l.writeUInt32LE(body.length, 18);
    l.writeUInt32LE(f.data.length, 22);
    l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(f.deflate ? 8 : 0, 10);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(l, name, body);
    centrals.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const central = Buffer.concat(centrals);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(files.length, 8);
  e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(central.length, 12);
  e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, e]);
}

test('zip reader', () => {
  const big = Buffer.from('zray '.repeat(10000));
  const z = zip([
    { name: 'README.txt', data: Buffer.from('hello'), deflate: false },
    { name: 'zray-0.2.0/zray.exe', data: big, deflate: true },
  ]);
  assert.deepEqual(listZip(z), ['README.txt', 'zray-0.2.0/zray.exe']);
  assert.equal(extractFromZip(z, 'README.txt')!.toString(), 'hello');
  assert.ok(extractFromZip(z, 'zray.exe')!.equals(big));
  assert.equal(extractFromZip(z, 'other'), undefined);
  assert.throws(() => listZip(Buffer.from('not a zip at all, not at all')));
});

test('download: checked against its SHA-256, older versions removed, a mismatch removed', async () => {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'zray-vscode-'));
  const bin = Buffer.from('#!/bin/sh\necho zray\n');
  const key = platformKey();
  const served: Record<string, Buffer> = {
    'https://r/zray.zip': zip([{ name: binaryName(), data: bin, deflate: true }]),
  };
  const manifest = (version: string, sha: string) =>
    Buffer.from(JSON.stringify({ version, platforms: { [key]: { url: 'https://r/zray.zip', sha256: sha, binary: binaryName() } } }));
  const get = (m: Buffer) => async (url: string) => {
    if (url === 'https://r/manifest.json') return m;
    const b = served[url];
    if (!b) throw new Error(`404 ${url}`);
    return b;
  };
  fs.mkdirSync(path.join(storage, 'zray-0.0.9'));
  const p = await download(storage, 'https://r/manifest.json', get(manifest('0.1.0', sha256(bin))));
  assert.equal(p, path.join(storage, 'zray-0.1.0', binaryName()));
  assert.ok(fs.readFileSync(p).equals(bin));
  assert.ok(!fs.existsSync(path.join(storage, 'zray-0.0.9')), 'older versions are removed');
  assert.equal(newestLocal(storage), p);

  await assert.rejects(download(storage, 'https://r/manifest.json', get(manifest('0.2.0', 'ab'.repeat(32)))), /does not match its SHA-256/);
  assert.ok(!fs.existsSync(path.join(storage, 'zray-0.2.0')), 'a mismatch is removed');
  assert.equal(newestLocal(storage), p, 'the version before stays');
  await assert.rejects(download(storage, 'https://r/manifest.json', get(Buffer.from('{"version":"1"}'))), /no Zray release/);
  fs.rmSync(storage, { recursive: true, force: true });
});

test('server: settings, system per SAP system, zray.json without the token', () => {
  const s: Record<string, unknown> = { 'server.url': 'https://z.example/', 'server.landscape': 'ERP', 'server.systems': { q01: 'QAS' } };
  const c = serverConfig((k) => s[k]);
  assert.ok(c);
  assert.equal(c.url, 'https://z.example');
  assert.equal(serverSystem(c, 'Q01'), 'QAS');
  assert.equal(serverSystem(c, 'D01'), 'DEV');
  assert.equal(serverConfig((k) => (k === 'server.url' ? 'https://z' : undefined)), undefined, 'no landscape: none');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zray-srv-'));
  fs.writeFileSync(path.join(dir, 'zray.json'), JSON.stringify({ enabledRules: ['X'], server: { token: 'secret', everyMinutes: 10 } }));
  assert.equal(hasServerFile(dir), true);
  assert.equal(writeServerFile(dir, c, 'QAS'), 'written');
  assert.equal(writeServerFile(dir, c, 'QAS'), 'same');
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'zray.json'), 'utf8'));
  assert.deepEqual(j.enabledRules, ['X']);
  assert.deepEqual(j.server, { everyMinutes: 10, url: 'https://z.example', landscape: 'ERP', system: 'QAS' });
  assert.equal(hasServerFile(fs.mkdtempSync(path.join(os.tmpdir(), 'zray-srv-'))), false);
  const commented = fs.mkdtempSync(path.join(os.tmpdir(), 'zray-srv-'));
  const mine = '// mine\n{ "enabledRules": [] }\n';
  fs.writeFileSync(path.join(commented, 'zray.json'), mine);
  assert.equal(writeServerFile(commented, c, 'DEV'), 'unreadable');
  assert.equal(fs.readFileSync(path.join(commented, 'zray.json'), 'utf8'), mine, 'left alone');
  const g = gateItems({ results: [{ transport: 'A4HK900123', verdict: 'fail', text: 'Fix pricing', owner: 'DEV1', released: '20261209 101500', titles: ['2 new high findings', 'GOV-004'] }] });
  assert.equal(g.length, 1);
  assert.equal(g[0].label, '$(error) A4HK900123');
  assert.equal(g[0].description, 'FAIL · Fix pricing · DEV1 · 2026-12-09 10:15');
  assert.equal(gateItems({ results: [{ transport: 'T', verdict: 'pass', text: 'x', owner: '***', released: '20261208 160003' }] })[0].description, 'PASS · x · 2026-12-08 16:00');
  assert.equal(g[0].detail, '2 new high findings; GOV-004');
  assert.deepEqual(gateItems({ error: 'x' }), []);
  assert.equal(gatePage(c, 'DEV', 'A4HK900123'), 'https://z.example/web/ERP/DEV/view/landscape?tab=gate&request=A4HK900123&land=ERP');
  assert.equal(mcpUrl(c), 'https://z.example/mcp/ERP');
  // the context of a folder: the server's, a download's, or none; with the analysis' time
  assert.deepEqual(contextState(dir), { source: 'server', analyzed: undefined, url: 'https://z.example' });
  // after a pull: the server's generation and when the server built it, not when the pull wrote the run
  fs.mkdirSync(path.join(dir, '.zray', 'run'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.zray', 'run', 'files.jsonl'), '');
  fs.writeFileSync(path.join(dir, '.zray', 'server-pull.json'), JSON.stringify({ generation: 3, built: '2026-12-08T16:01:46Z' }));
  assert.equal(describeContext(contextState(dir)), 'zray server https://z.example, generation 3 (analysis 2026-12-08 16:01 UTC)');
  fs.rmSync(path.join(dir, '.zray'), { recursive: true });
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'zray-dl-'));
  assert.equal(describeContext(contextState(dl)), 'nothing downloaded');
  fs.mkdirSync(path.join(dl, '.zray', 'run'), { recursive: true });
  fs.writeFileSync(path.join(dl, '.zray', 'run', 'files.jsonl'), '');
  const t = new Date('2026-12-09T10:15:00Z');
  fs.utimesSync(path.join(dl, '.zray', 'run', 'files.jsonl'), t, t);
  assert.equal(describeContext(contextState(dl)), 'download (analysis 2026-12-09 10:15 UTC)');
  const a = pullArgs(c, 'QAS', dir);
  assert.deepEqual(a.slice(0, 7), ['server-pull', '--server', 'https://z.example', '--landscape', 'ERP', '--system', 'QAS']);
  assert.ok(!a.some((x) => x.includes('secret')));
});

test('viewer: the object of a file name, the address of a view, the URL zray view prints', () => {
  assert.deepEqual(objectOfFile('/x/zcl_create_dmo_packages.clas.abap'), { type: 'CLAS', name: 'ZCL_CREATE_DMO_PACKAGES' });
  assert.deepEqual(objectOfFile('(acme)zr_x.prog.abap'), { type: 'PROG', name: '/ACME/ZR_X' });
  assert.deepEqual(objectOfFile('zi_x.ddls.acds'), { type: 'DDLS', name: 'ZI_X' });
  assert.deepEqual(objectOfFile('zcl_x.clas.locals_imp.abap'), { type: 'CLAS', name: 'ZCL_X' });
  assert.deepEqual(objectOfFile('C:/s/src/P/ZCL_X=========CM001.abap'), { type: '-', name: 'ZCL_X' });
  assert.deepEqual(objectOfFile('Z_BADI_CHECK.abap'), { type: '-', name: 'Z_BADI_CHECK' });
  const o = { type: 'CLAS', name: '/ACME/CL_X' };
  assert.equal(viewPath('diagram', o), 'object/CLAS//ACME/CL_X?tab=diagram');
  assert.equal(viewPath('object', o), 'object/CLAS//ACME/CL_X');
  assert.equal(viewPath('graph', o), 'impact?object=CLAS%2F%2FACME%2FCL_X');
  assert.equal(viewPath('runs'), 'runs');
  assert.equal(viewerUrl('zray view: http://127.0.0.1:61234/\n'), 'http://127.0.0.1:61234/');
  assert.equal(viewerUrl('zray view: indexing'), undefined);
  const page = framePage('http://127.0.0.1:1/object/CLAS/X?a=1&b="', 'http://127.0.0.1:1', 'Zray: X');
  assert.ok(page.includes("frame-src http://127.0.0.1:1;") && page.includes('&amp;b=&quot;') && !page.includes('<script'));
});
