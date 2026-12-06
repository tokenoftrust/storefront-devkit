// Closed error type for the bridge. `message` is always a short fixed code-style string plus an
// optional already-redacted detail; it never carries request bodies, credentials or customer data.
export class BridgeError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'BridgeError';
    this.code = code;
  }
}
