import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

test('package.json points at the file that actually starts the till', () => {
  const { main, scripts } = JSON.parse(readFileSync('package.json', 'utf8'));

  assert.ok(existsSync(main), `${main} exists`);
  assert.equal(scripts.start, `node ${main}`);
});
