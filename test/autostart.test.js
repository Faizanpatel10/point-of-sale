import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { autostartFiles } from '../scripts/install-autostart.mjs';

const ROOT = join(import.meta.dirname, '..');

test('the shop start script opens from this folder and asks the browser to follow', () => {
  const cmd = readFileSync(join(ROOT, 'scripts', 'start-till.cmd'), 'utf8');

  assert.match(cmd, /cd \/d "%~dp0\.\."/);
  assert.match(cmd, /OPEN_BROWSER=1/);
  assert.match(cmd, /node src\\server\.js/);
});

test('start-pos.cmd at the top of the folder is the one thing to double-click', () => {
  const cmd = readFileSync(join(ROOT, 'start-pos.cmd'), 'utf8');

  assert.ok(cmd.includes('cd /d "%~dp0"'), 'works from any folder it is launched from');
  assert.ok(cmd.includes('where node'), 'says so when Node.js is not installed');
  assert.ok(cmd.includes('if not exist node_modules'), 'first run fetches what the till needs');
  assert.ok(cmd.includes('npm install --omit=dev'), 'only what the till runs, not the test tools');
  assert.ok(cmd.includes('call scripts\\start-till.cmd'), 'starts the till the same way autostart does');
  assert.ok(cmd.includes('pause'), 'a failure stays on screen long enough to read');
});

test('installing autostart drops a logon script in this user Startup folder', () => {
  const startupDir = join('C:', 'Users', 'till', 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const startCmd = join(ROOT, 'scripts', 'start-till.cmd');
  const files = autostartFiles({ startCmd, startupDir });

  assert.equal(files.wrapperPath, join(startupDir, 'Spaza POS.cmd'));
  assert.match(files.wrapper, /^@echo off/m);
  assert.ok(files.wrapper.includes(`call "${startCmd}"`), 'the wrapper runs the shop start script');
});
