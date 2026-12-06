// Ownership ledger for inbound stock: the SKU/location pairs THIS install has itself published to
// Storefront. Zero reconciliation (a quant Odoo deleted at zero) is limited to these pairs, because a
// Storefront mirror row carries no source: a SKU another system stocks at the same location, or one
// nobody published here, must never be zeroed just because Odoo has no quant for it.
//
// Contract: `{ durable: true, list(locationId) -> string[] (SKUs), add(locationId, skus: string[]) }`.
// Use a durable store (a database table, Redis set). A lost ledger only means nothing is reconciled to
// zero until the next sync republishes the pairs, which fails safe: it can leave a stale quantity for one
// cycle, never destroy one.
export class MemoryPublishedStockStore {
  durable = false;
  #byLocation = new Map();

  async list(locationId) {
    return [...(this.#byLocation.get(locationId) ?? [])];
  }

  async add(locationId, skus) {
    const set = this.#byLocation.get(locationId) ?? new Set();
    for (const sku of skus) set.add(sku);
    this.#byLocation.set(locationId, set);
  }
}

export const isPublishedStockStore = (store) => typeof store?.list === 'function' && typeof store?.add === 'function';
