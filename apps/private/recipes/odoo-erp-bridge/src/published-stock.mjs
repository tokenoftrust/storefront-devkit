// Ownership ledger for inbound stock: the SKU/location pairs THIS install has itself published to
// Storefront. Zero reconciliation (a quant Odoo deleted at zero) is limited to these pairs, because a
// Storefront mirror row carries no source: a SKU another system stocks at the same location, or one
// nobody published here, must never be zeroed just because Odoo has no quant for it.
//
// Each entry is `{ sku, state: 'pending' | 'owned', onHand, observedAt }`:
//   pending  an intent written BEFORE the levels PUT. It proves nothing yet: the PUT may have been
//            rejected (entry removed at once) or its outcome may be unknown (timeout, 5xx).
//   owned    Storefront accepted the PUT.
// A pending entry is promoted only on an accepted PUT, or on a later sync when the Storefront mirror
// proves our write (exactly the intended balance, as of our observation or later); otherwise removed.
//
// Contract: `{ durable: true, list(locationId) -> entry[], put(locationId, entry[]) (upsert by sku),
// remove(locationId, skus[]) }`. Use a durable store (a database table, Redis hash). A lost ledger fails
// safe: nothing is reconciled to zero until the next sync republishes the pairs, so at worst a stale
// quantity survives a cycle; it can never destroy stock this install did not publish.
export class MemoryPublishedStockStore {
  durable = false;
  #byLocation = new Map();

  async list(locationId) {
    return [...(this.#byLocation.get(locationId)?.values() ?? [])].map((e) => ({ ...e }));
  }

  async put(locationId, entries) {
    const map = this.#byLocation.get(locationId) ?? new Map();
    for (const e of entries) map.set(e.sku, { ...e });
    this.#byLocation.set(locationId, map);
  }

  async remove(locationId, skus) {
    const map = this.#byLocation.get(locationId);
    if (map) for (const sku of skus) map.delete(sku);
  }
}

export const isPublishedStockStore = (store) => ['list', 'put', 'remove'].every((fn) => typeof store?.[fn] === 'function');
