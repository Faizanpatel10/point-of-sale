import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/server.js';

test('GET /health returns 200 and { ok: true }', async () => {
  const server = createApp().listen(0);
  await once(server, 'listening');

  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });

  server.close();
  await once(server, 'close');
});
