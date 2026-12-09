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
