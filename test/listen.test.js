import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { listenLoopback } from '../src/lib/listen.js';

test('the till binds loopback, not the shop wifi', async () => {
  const server = await listenLoopback(express(), 0);
  try {
    assert.equal(server.address().address, '127.0.0.1');
  } finally {
    server.close();
    await once(server, 'close');
  }
});

test('a second start when the till is already up is not a crash', async () => {
  const first = await listenLoopback(express(), 0);
  const port = first.address().port;

  try {
    const second = await listenLoopback(express(), port);
    assert.equal(second, null, 'the first process keeps the port');
  } finally {
    first.close();
    await once(first, 'close');
  }
});
