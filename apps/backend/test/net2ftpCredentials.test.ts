import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNet2FtpCredential, createNet2FtpNetworks, createNet2FtpSecret, net2FtpNetworkNames } from '../src/net2ftpCredentials.js';

const id = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

test('Net2FTP credential is random, high entropy, and unique', () => {
  const first = createNet2FtpCredential();
  const second = createNet2FtpCredential();
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
});

test('Net2FTP secret is provisioned without chown and existing credentials are never overwritten', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zsti-net2ftp-secret-'));
  try {
    await createNet2FtpSecret(id, root);
    const directory = join(root, id), file = join(directory, 'sftp-password');
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal((await stat(file)).mode & 0o777, 0o444);
    const content = await readFile(file, 'utf8');
    assert.match(content, /^[A-Za-z0-9_-]{43}\n$/);
    await assert.rejects(() => createNet2FtpSecret(id, root), (error: any) => error.code === 'EEXIST');
    assert.equal(await readFile(file, 'utf8'), content);
    await assert.rejects(() => createNet2FtpSecret('../escape', root), /Invalid project id/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Net2FTP networks require a UUID and use project-scoped internal names', async () => {
  assert.deepEqual(net2FtpNetworkNames(id), {
    privateName: `zh-n2f-${id}`,
    ingressName: `zh-n2f-in-${id}`,
  });
  const calls: any[] = [];
  const api = {
    getNetwork(name: string) {
      return { inspect: async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }); } };
    },
    createNetwork: async (spec: any) => { calls.push(spec); return {}; },
  };
  const names = await createNet2FtpNetworks(id, api as any);
  assert.deepEqual(names, net2FtpNetworkNames(id));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((n) => n.Internal === true));
  assert.equal(calls[0].Labels['zawertun.project'], id);
  assert.equal(calls[0].Labels['zawertun.net2ftp'], 'private');
  assert.equal(calls[1].Labels['zawertun.net2ftp'], 'ingress');
  await assert.rejects(() => createNet2FtpNetworks('../../etc', api as any), /Invalid project id/);
  assert.equal(calls.length, 2);
});
