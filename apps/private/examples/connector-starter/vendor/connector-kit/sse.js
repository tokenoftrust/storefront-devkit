import { TransportError } from './errors.js';

const DEFAULTS = { maxBytes: 8 * 1024 * 1024, maxEventBytes: 64 * 1024, maxEvents: 1000, maxDurationMs: 30_000 };
const CEILINGS = { maxBytes: 64 * 1024 * 1024, maxEventBytes: 1024 * 1024, maxEvents: 1_000_000, maxDurationMs: 3_600_000 };
const failure = (code) => new TransportError({ code });

/**
 * Parse a caller-provided SSE response; this does not fetch, retry or reconnect.
 * Only blank-line-terminated events with data are emitted. An incomplete event at
 * EOF is discarded. `id` persists across events; the default event is `message`.
 *
 * Bounds are positive safe integers with defaults of 8 MiB total input, 64 KiB
 * per event, 1000 events and 30 seconds. Their respective ceilings are 64 MiB,
 * 1 MiB, 1,000,000 events and 1 hour. Total input counts every received byte
 * before decoding. Event size counts non-line-ending bytes between blank lines,
 * including comments, ignored fields and incomplete lines, before decoding.
 * Exceeding a cap throws a TransportError with code `sse_max_bytes`,
 * `sse_max_event_bytes`, `sse_max_events` or `sse_timeout`.
 *
 * The duration starts on first iteration and includes consumer pauses. Abort,
 * timeout, failure and consumer break cancel the body and release the reader.
 * Cancellation is initiated but its underlying source promise is not awaited:
 * an unresponsive source must not defeat the duration bound.
 *
 * @param {Response} response An unconsumed response with text/event-stream content type.
 * @param {{maxBytes?: number, maxEventBytes?: number, maxEvents?: number, maxDurationMs?: number, signal?: AbortSignal}} [options]
 * @returns {AsyncGenerator<{data: string, event: string, id: string}, void, unknown>}
 */
export async function* parseSse(response, options = {}) {
  let reader;
  let timer;
  let signal;
  let abortListener;
  let stopped;
  let cancelled = false;

  function cleanup() {
    clearTimeout(timer);
    if (abortListener) {
      signal.removeEventListener('abort', abortListener);
      abortListener = undefined;
    }
  }

  function cancel() {
    if (cancelled) return;
    cancelled = true;
    // Neither cancellation errors nor read errors may expose remote prose.
    try {
      const pending = reader ? reader.cancel() : response?.body?.cancel();
      Promise.resolve(pending).catch(() => {});
    } catch { /* A previously consumed/locked response cannot be cancelled here. */ }
    try { reader?.releaseLock(); } catch { /* Preserve the original failure. */ }
  }

  function stop(code) {
    if (!stopped) {
      stopped = failure(code);
      cleanup();
      cancel();
    }
  }

  try {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw failure('sse_invalid_options');
    }
    const limits = {};
    for (const name of Object.keys(DEFAULTS)) {
      const value = options[name] === undefined ? DEFAULTS[name] : options[name];
      if (!Number.isSafeInteger(value) || value <= 0 || value > CEILINGS[name]) {
        throw failure('sse_invalid_options');
      }
      limits[name] = value;
    }
    signal = options.signal;
    if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
      throw failure('sse_invalid_options');
    }
    if (!response?.body || typeof response.headers?.get !== 'function' || response.body.locked || response.bodyUsed) {
      throw failure('sse_invalid_response');
    }
    if (response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'text/event-stream') {
      throw failure('sse_content_type');
    }
    try { reader = response.body.getReader(); } catch { throw failure('sse_invalid_response'); }
    if (signal?.aborted) throw failure('sse_aborted');

    const deadline = performance.now() + limits.maxDurationMs;
    timer = setTimeout(() => stop('sse_timeout'), limits.maxDurationMs);
    if (signal) {
      abortListener = () => stop('sse_aborted');
      signal.addEventListener('abort', abortListener, { once: true });
    }
    function check() {
      if (!stopped && performance.now() >= deadline) stop('sse_timeout');
      if (stopped) throw stopped;
    }

    // A bounded raw-byte line buffer handles split UTF-8 code points without
    // converting an arbitrarily large chunk or using character counts as bytes.
    const line = new Uint8Array(limits.maxEventBytes);
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    let lineLength = 0;
    let eventBytes = 0;
    let totalBytes = 0;
    let events = 0;
    let firstLine = true;
    let skipLf = false;
    let data = [];
    let event = '';
    let id = '';

    function finishLine() {
      let text = decoder.decode(line.subarray(0, lineLength));
      lineLength = 0;
      if (firstLine) {
        if (text.startsWith('\uFEFF')) text = text.slice(1);
        firstLine = false;
      }
      if (text === '') {
        const result = data.length ? { data: data.join('\n'), event: event || 'message', id } : undefined;
        data = [];
        event = '';
        eventBytes = 0;
        return result;
      }
      if (text[0] === ':') return;
      const colon = text.indexOf(':');
      const field = colon < 0 ? text : text.slice(0, colon);
      let value = colon < 0 ? '' : text.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') data.push(value);
      else if (field === 'event') event = value;
      else if (field === 'id' && !value.includes('\0')) id = value;
    }

    while (true) {
      check();
      let next;
      try {
        // cancel() closes pending reads immediately even when the underlying
        // source's cancellation promise never settles. Avoid racing every read
        // against one long-lived promise, which accumulates handlers on empty
        // chunks until the deadline.
        next = await reader.read();
      } catch {
        check();
        throw failure('sse_read_failed');
      }
      check();
      if (next.done) return;
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array)) throw failure('sse_read_failed');
      totalBytes += chunk.byteLength;
      if (totalBytes > limits.maxBytes) throw failure('sse_max_bytes');
      for (let offset = 0; offset < chunk.byteLength; offset++) {
        // Check monotonic time even if a hostile source keeps read() immediately
        // ready and never gives the timer task a chance to execute.
        if ((offset & 1023) === 0) check();
        const byte = chunk[offset];
        if (skipLf) {
          skipLf = false;
          if (byte === 10) continue;
        }
        if (byte === 10 || byte === 13) {
          skipLf = byte === 13;
          const value = finishLine();
          if (value) {
            if (++events > limits.maxEvents) throw failure('sse_max_events');
            check();
            yield value;
            check();
          }
        } else {
          if (++eventBytes > limits.maxEventBytes) throw failure('sse_max_event_bytes');
          line[lineLength++] = byte;
        }
      }
    }
  } finally {
    cleanup();
    cancel();
  }
}
