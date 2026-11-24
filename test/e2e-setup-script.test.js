import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'scripts', 'e2e_setup.py');

test('scripts/e2e_setup.py automates full first-run setup and verifies all POS flows end-to-end', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'pos-py-e2e-'));
  try {
    const stdout = execFileSync(
      'python3',
      [
        SCRIPT,
        '--dir',
        workDir,
        '--shop-name',
        'Auto Spaza',
        '--owner',
        'Faizan',
        '--pin',
        '4826',
        '--passphrase',
        'fresh bread at dawn 2026',
        '--language',
        'en',
        '--verify',
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 60_000 }
    );

    assert.match(stdout, /\[PASS\] First-time setup/);
    assert.match(stdout, /\[PASS\] Categories, products & pack link/);
    assert.match(stdout, /\[PASS\] Supplier purchase invoice & stock/);
    assert.match(stdout, /\[PASS\] Break-pack stock action/);
    assert.match(stdout, /\[PASS\] Till sales, credit & English receipt/);
    assert.match(stdout, /\[PASS\] Daily, period & price-change reports/);
    assert.match(stdout, /\[PASS\] Multi-language switch \(receipt stays English\)/);
    assert.match(stdout, /\[PASS\] Cash-up & health checks/);
    assert.match(stdout, /E2E SETUP & VERIFICATION PASSED/);

    assert.ok(existsSync(join(workDir, '.env')), '.env created in target dir');
    assert.ok(existsSync(join(workDir, 'data', 'pos.db')), 'SQLite database created in target dir');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
