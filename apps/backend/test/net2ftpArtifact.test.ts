import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifyNet2FtpArtifact, type Net2FtpArtifactMetadata } from '../src/net2ftpArtifact.js';

const pinned: Net2FtpArtifactMetadata = {
  version: '1.4b',
  sha256: '5bce714d5d189f3a533bc5bab52ddea4e7fb5b792e1777b29e27fa34f54d0a12',
  allowedServers: ['sftp'],
  allowedPorts: [2222],
  archiveExtraction: false,
};

test('Net2FTP artifact accepts only the audited pinned release and policy', () => {
  assert.equal(verifyNet2FtpArtifact(pinned), true);
  assert.equal(verifyNet2FtpArtifact({ ...pinned, sha256: '0'.repeat(64) }), false);
  assert.equal(verifyNet2FtpArtifact({ ...pinned, version: '1.4' }), false);
  assert.equal(verifyNet2FtpArtifact({ ...pinned, allowedServers: ['ALL'] }), false);
  assert.equal(verifyNet2FtpArtifact({ ...pinned, allowedPorts: [21, 2222] }), false);
  assert.equal(verifyNet2FtpArtifact({ ...pinned, archiveExtraction: true }), false);
});

test('Net2FTP image policy is non-root, single-target, and disables extraction', async () => {
  const [dockerfile, settings, auth, entrypoint, bootstrap] = await Promise.all([
    readFile(new URL('../../../docker/net2ftp/Dockerfile', import.meta.url), 'utf8'),
    readFile(new URL('../../../docker/net2ftp/settings.inc.php', import.meta.url), 'utf8'),
    readFile(new URL('../../../docker/net2ftp/settings_authorizations.inc.php', import.meta.url), 'utf8'),
    readFile(new URL('../../../docker/net2ftp/entrypoint.sh', import.meta.url), 'utf8'),
    readFile(new URL('../../../docker/net2ftp/bootstrap.php', import.meta.url), 'utf8'),
  ]);
  assert.match(dockerfile, /USER\s+www-data/i);
  assert.doesNotMatch(dockerfile, /docker\.sock|--privileged|USER\s+root/i);
  assert.doesNotMatch(dockerfile + settings + auth + entrypoint, /unsafe-inline|unsafe-eval|\bALL\b/);
  assert.match(auth, /allowed_ftpservers.*zh-sftp/s);
  assert.match(auth, /allowed_ftpserverport.*2222/s);
  assert.match(settings, /functionuse_unzip.*no/s);
  assert.match(settings, /functionuse_zip.*no/s);
  assert.match(entrypoint, /PHP_SESSION_SAVE_PATH|php-sessions/);
  assert.match(settings, /default_language.*pl/);
  assert.match(bootstrap, /\$_POST\['language'\]\s*=\s*'pl'/);
});
