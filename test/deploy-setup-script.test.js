import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'scripts', 'deploy_setup.py');

function run(args, workDir) {
  return execFileSync('python3', [SCRIPT, '--dir', workDir, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test('deploy_setup.py writes assisted deployment config and plans a private repo push that includes docs', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'pos-deploy-'));
  try {
    const stdout = run(
      [
        '--non-interactive',
        '--port',
        '3010',
        '--db-path',
        './data/pos.db',
        '--passphrase',
        'fresh bread at dawn 2026',
        '--skip-install',
        '--push',
        '--dry-run',
        '--repo',
        'point-of-sale',
        '--github-owner',
        'Faizanpatel10',
      ],
      workDir
    );

    assert.match(stdout, /DEPLOY CONFIG WRITTEN/);
    assert.match(stdout, /gh auth status/);
    assert.match(stdout, /gh repo create point-of-sale --private/);
    assert.match(stdout, /git push -u origin HEAD/);
    assert.match(stdout, /docs\/ is included/);
    assert.match(stdout, /\.env, data\/, and backups\/ are not pushed/);
    assert.doesNotMatch(stdout, /fresh bread at dawn 2026/);

    const envText = readFileSync(join(workDir, '.env'), 'utf8');
    assert.match(envText, /^PORT=3010$/m);
    assert.match(envText, /^DB_PATH=\.\/data\/pos\.db$/m);
    assert.match(envText, /^BACKUP_PASSPHRASE='fresh bread at dawn 2026'$/m);
    assert.equal(statSync(join(workDir, '.env')).mode & 0o777, 0o600);
    assert.ok(existsSync(join(workDir, 'data')));
    assert.ok(existsSync(join(workDir, 'backups')));
    assert.match(stdout, /finish first-run setup yourself in the browser/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('deploy_setup.py refuses a short passphrase and does not write .env', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'pos-deploy-short-'));
  try {
    assert.throws(
      () =>
        run(
          ['--non-interactive', '--passphrase', 'too-short', '--skip-install'],
          workDir
        ),
      (err) => {
        assert.equal(err.status, 2);
        assert.match(err.stderr, /at least 12 characters/);
        return true;
      }
    );
    assert.equal(existsSync(join(workDir, '.env')), false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('deploy_setup.py stops when deployment config is missing and nobody is there to answer', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'pos-deploy-missing-'));
  try {
    assert.throws(
      () => run(['--non-interactive', '--skip-install'], workDir),
      (err) => {
        assert.equal(err.status, 2);
        assert.match(err.stderr, /BACKUP_PASSPHRASE/);
        return true;
      }
    );
    assert.equal(existsSync(join(workDir, '.env')), false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
