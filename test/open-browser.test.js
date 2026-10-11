import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterTillBind, openTillBrowser } from '../src/lib/open-browser.js';

test('the till page is opened at the loopback address, not a blank tab', () => {
  const calls = [];
  const spawnFn = (command, args, options) => {
    calls.push({ command, args, options });
    return { unref() {} };
  };

  openTillBrowser(3000, spawnFn);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'cmd');
  assert.deepEqual(calls[0].args, ['/c', 'start', '', 'http://127.0.0.1:3000']);
});

test('a second start still opens the browser when asked', () => {
  const opened = [];
  const logs = [];
  const shouldExit = afterTillBind(null, 3000, {
    openBrowser: true,
    open: (port) => opened.push(port),
    log: (line) => logs.push(line),
  });

  assert.equal(shouldExit, true);
  assert.deepEqual(opened, [3000]);
  assert.match(logs[0], /already running/);
});

test('the first start opens the browser when asked', () => {
  const opened = [];
  const shouldExit = afterTillBind({ listening: true }, 3000, {
    openBrowser: true,
    open: (port) => opened.push(port),
    log() {},
  });

  assert.equal(shouldExit, false);
  assert.deepEqual(opened, [3000]);
});

test('npm run dev does not open a browser', () => {
  const opened = [];
  afterTillBind({ listening: true }, 3000, {
    openBrowser: false,
    open: (port) => opened.push(port),
    log() {},
  });

  assert.deepEqual(opened, []);
});
