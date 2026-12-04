import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseSse } from '../src/sse.js';
import { TransportError } from '../src/errors.js';

const encoder = new TextEncoder();
function source(chunks = [], { idle = false, contentType = 'text/event-stream', cancel } = {}) {
  let cancelled = 0;
  let reads = 0;
  const body = new ReadableStream({
    pull(controller) {
      reads++;
      if (chunks.length) {
        const chunk = chunks.shift();
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      } else if (!idle) controller.close();
    },
    cancel() { cancelled++; return cancel?.(); },
  }, { highWaterMark: 0 });
  return {
    response: new Response(body, { headers: { 'Content-Type': contentType } }),
    get cancelled() { return cancelled; },
    get reads() { return reads; },
  };
}
async function collect(response, options) {
  const events = [];
  for await (const event of parseSse(response, options)) events.push(event);
  return events;
}
const codeIs = (code) => (error) => {
  assert.ok(error instanceof TransportError);
  assert.equal(error.code, code);
  assert.equal(error.message, `transport:${code}`);
  assert.equal(error.cause, undefined);
  return true;
};

test('SSE parses chunked UTF-8, all line endings, comments, data, event and persistent id', async () => {
  const bytes = encoder.encode('\uFEFF: comment\r\nid: cursor-1\revent: update\ndata: café\r\ndata: 😀\r\n\r\n' +
    'event: ignored\r\n\r\ndata\nid: bad\0value\nunknown: discarded\n\n' +
    'id:\ndata: final\n\ndata: incomplete');
  const input = source([...bytes].map((byte) => new Uint8Array([byte])));
  assert.deepEqual(await collect(input.response), [
    { data: 'café\n😀', event: 'update', id: 'cursor-1' },
    { data: '', event: 'message', id: 'cursor-1' },
    { data: 'final', event: 'message', id: '' },
  ]);
  assert.equal(input.response.body.locked, false);
});

test('SSE preserves later BOMs, removes just one field-value space, and drops EOF fragments', async () => {
  const input = source(['data:  spaced\ndata:\uFEFFkept\n\ndata: dropped\n']);
  assert.deepEqual(await collect(input.response), [{ data: ' spaced\n\uFEFFkept', event: 'message', id: '' }]);
});

test('SSE dispatches a CR-delimited event without waiting for another chunk', async () => {
  const input = source(['data: ready\r\r'], { idle: true });
  const iterator = parseSse(input.response, { maxDurationMs: 100 });
  assert.deepEqual((await iterator.next()).value, { data: 'ready', event: 'message', id: '' });
  await iterator.return();
  assert.equal(input.cancelled, 1);
});

test('SSE total-byte cap rejects an oversized chunk before yielding from it', async () => {
  const input = source(['data: x\n\n'.repeat(100)]);
  const iterator = parseSse(input.response, { maxBytes: 20 });
  await assert.rejects(iterator.next(), codeIs('sse_max_bytes'));
  assert.equal(input.cancelled, 1);
  assert.equal(input.reads, 1);
  assert.equal(input.response.body.locked, false);
});

test('SSE total cap counts UTF-8 bytes across chunks and blank/comment-only frames', async () => {
  for (const chunks of [[': 😀\n\n', ': 😀\n\n'], ['\n'.repeat(9), '\n'.repeat(9)]]) {
    const input = source(chunks);
    await assert.rejects(collect(input.response, { maxBytes: 10 }), codeIs('sse_max_bytes'));
    assert.equal(input.cancelled, 1);
  }
});

test('SSE endless comment frames terminate at the total byte cap', async () => {
  let cancelled = 0;
  let reads = 0;
  const body = new ReadableStream({
    pull(controller) { reads++; controller.enqueue(encoder.encode(':\n\n')); },
    cancel() { cancelled++; },
  }, { highWaterMark: 0 });
  const response = new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  await assert.rejects(collect(response, { maxBytes: 30 }), codeIs('sse_max_bytes'));
  assert.equal(reads, 11);
  assert.equal(cancelled, 1);
});

test('SSE duration bounds a continuously ready empty-byte source', { timeout: 1000 }, async () => {
  let cancelled = 0;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array()); },
    cancel() { cancelled++; },
  }, { highWaterMark: 0 });
  const response = new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  await assert.rejects(collect(response, { maxDurationMs: 15 }), codeIs('sse_timeout'));
  assert.equal(cancelled, 1);
  assert.equal(body.locked, false);
});

test('SSE event cap includes unterminated lines, comments, unknown fields and raw UTF-8 bytes', async () => {
  for (const chunks of [
    ['data: ', 'x'.repeat(20)],
    [': comment\n'.repeat(4)],
    ['ignored: '.repeat(4)],
    [encoder.encode('data: 😀').subarray(0, 8), encoder.encode('data: 😀').subarray(8)],
  ]) {
    const input = source(chunks, { idle: true });
    await assert.rejects(collect(input.response, { maxEventBytes: 9 }), codeIs('sse_max_event_bytes'));
    assert.equal(input.cancelled, 1);
    assert.equal(input.response.body.locked, false);
  }
});

test('SSE event-byte cap resets only at a blank line and excludes line-ending bytes', async () => {
  for (const ending of ['\n', '\r', '\r\n']) {
    const input = source([`data: 😀${ending}${ending}`.repeat(2)]);
    assert.equal((await collect(input.response, { maxEventBytes: 10 })).length, 2);
  }
});

test('SSE many events in one chunk never exceed the event-count cap', async () => {
  const input = source(['data: x\n\n'.repeat(100)]);
  const events = [];
  await assert.rejects(async () => {
    for await (const event of parseSse(input.response, { maxEvents: 2 })) events.push(event);
  }, codeIs('sse_max_events'));
  assert.equal(events.length, 2);
  assert.equal(input.cancelled, 1);
});

test('SSE idle reads time out and cancellation cannot hold the timeout open', { timeout: 1000 }, async () => {
  const input = source([], { idle: true, cancel: () => new Promise(() => {}) });
  await assert.rejects(collect(input.response, { maxDurationMs: 15 }), codeIs('sse_timeout'));
  assert.equal(input.cancelled, 1);
  assert.equal(input.response.body.locked, false);
});

test('SSE deadline cancels even when consumer pauses after an event', { timeout: 1000 }, async () => {
  const input = source(['data: x\n\n'], { idle: true });
  const iterator = parseSse(input.response, { maxDurationMs: 15 });
  await iterator.next();
  await delay(30);
  assert.equal(input.cancelled, 1);
  assert.equal(input.response.body.locked, false);
  await assert.rejects(iterator.next(), codeIs('sse_timeout'));
});

test('SSE abort interrupts an idle read without exposing the abort reason', async () => {
  const input = source([], { idle: true });
  const controller = new AbortController();
  const result = collect(input.response, { signal: controller.signal });
  controller.abort(new Error('private remote detail'));
  await assert.rejects(result, codeIs('sse_aborted'));
  assert.equal(input.cancelled, 1);
  assert.equal(input.response.body.locked, false);
});

test('SSE pre-aborted signals cancel without reading', async () => {
  const input = source(['data: x\n\n']);
  await assert.rejects(collect(input.response, { signal: AbortSignal.abort() }), codeIs('sse_aborted'));
  assert.equal(input.reads, 0);
  assert.equal(input.cancelled, 1);
});

test('SSE consumer break cancels, unlocks and removes its abort listener', async () => {
  const input = source(['data: x\n\n', 'data: y\n\n'], { idle: true });
  const controller = new AbortController();
  const signal = controller.signal;
  let listeners = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => { listeners++; return add(...args); };
  signal.removeEventListener = (...args) => { listeners--; return remove(...args); };
  for await (const event of parseSse(input.response, { signal })) {
    assert.equal(event.data, 'x');
    break;
  }
  assert.equal(input.cancelled, 1);
  assert.equal(input.reads, 1);
  assert.equal(input.response.body.locked, false);
  assert.equal(listeners, 0);
});

test('SSE rejects and cancels wrong media types without reading remote text', async () => {
  for (const contentType of ['application/json', 'text/event-stream-bogus', 'text/plain']) {
    const input = source(['private remote detail'], { contentType });
    await assert.rejects(collect(input.response), codeIs('sse_content_type'));
    assert.equal(input.cancelled, 1);
    assert.equal(input.reads, 0);
  }
  assert.equal((await collect(source(['data: x\n\n'], {
    contentType: 'Text/Event-Stream; charset=utf-8',
  }).response)).length, 1);
});

test('SSE rejects invalid numeric caps instead of losing its bounds', async () => {
  for (const option of ['maxBytes', 'maxEventBytes', 'maxEvents', 'maxDurationMs']) {
    for (const value of [NaN, Infinity, -Infinity, 0, -1, 1.5, '10', null, Number.MAX_SAFE_INTEGER]) {
      const input = source([], { idle: true });
      await assert.rejects(collect(input.response, { [option]: value }), codeIs('sse_invalid_options'));
      assert.equal(input.cancelled, 1, `${option}: ${value}`);
      assert.equal(input.reads, 0);
    }
  }
});

test('SSE read failures are stable and do not retain remote exception text', async () => {
  const body = new ReadableStream({ pull() { throw new Error('private remote detail'); } });
  await assert.rejects(collect(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })),
    codeIs('sse_read_failed'));
  assert.equal(body.locked, false);
});
