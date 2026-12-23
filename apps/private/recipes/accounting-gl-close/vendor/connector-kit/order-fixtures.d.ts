import type { ContractSchemas } from './generated.js';

export interface ContractOrderLineItemFixture {
  sku: string;
  handle?: string;
  quantity: number;
  unitPrice?: number;
  lineTotal?: number;
  weightGrams?: number;
  lineId?: never;
}

export interface ContractOrderFixture {
  id: string;
  orderNumber?: string;
  displayOrderNumber?: string;
  status: 'created' | 'fulfilled' | 'cancelled';
  currency: string;
  customerHash: string;
  subtotal?: number;
  shipping?: number;
  tax?: number;
  shippingLabel?: string;
  total?: number;
  lineItems?: ContractOrderLineItemFixture[];
  createdAt: string;
  fulfilledAt?: string;
  shippingStateCode?: string;
  verifiedAdultAttested?: boolean;
  [key: string]: unknown;
}

export interface TestRecipientFixture {
  name: string;
  company?: string;
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode?: string;
  country: string;
  email?: string;
  phone?: string;
}

export interface FakeStorefrontOptions {
  assignments?: Array<Record<string, unknown>>;
  orders?: Map<string, Record<string, unknown>> | Record<string, Record<string, unknown>>;
  contacts?: Map<string, Record<string, unknown>> | Record<string, Record<string, unknown>>;
  products?: Map<string, Record<string, unknown>> | Array<Record<string, unknown>>;
  carriers?: ReadonlyArray<{
    code: string;
    name: string;
    region: string;
    pactEligible: boolean;
    adultSignature: string;
    trackingHosts: readonly string[];
  }>;
  recipient?: TestRecipientFixture;
  catalogSkus?: string[] | null;
  failNext?: Record<string, number>;
  ended?: Set<string>;
  pageSize?: number;
  strictTrackingNumber?: boolean;
  trackingUrlAllowed?: ((carrier: string, url: string) => boolean) | null;
  enforceAdultSignature?: boolean;
  recordRefusedSeparately?: boolean;
  extraRoutes?: ((
    req: { method: string; path: string; body?: unknown; idempotencyKey?: string; query?: Record<string, unknown> },
    ctx: Record<string, unknown>,
  ) => unknown | Promise<unknown>) | null;
}

export interface FakeStorefrontDouble {
  call: (
    method: string,
    path: string,
    options?: { body?: unknown; idempotencyKey?: string; query?: Record<string, unknown> },
  ) => Promise<{ ok: boolean; status: number; body: Record<string, unknown>; requestId: string }>;
  assignments: Array<Record<string, unknown>>;
  orders: Map<string, Record<string, unknown>>;
  contacts: Map<string, Record<string, unknown>>;
  products: Map<string, Record<string, unknown>>;
  writes: Array<Record<string, unknown>>;
  calls: Array<Record<string, unknown>>;
  events: string[];
  optOuts: Array<Record<string, unknown>>;
  balances: Map<string, number>;
  failNext: Record<string, number>;
  ended: Set<string>;
  count: (kind: string) => number;
  ofKind: (kind: string) => Array<Record<string, unknown>>;
}

export const DEFAULT_TEST_CARRIERS: ReadonlyArray<{
  readonly code: string;
  readonly name: string;
  readonly region: string;
  readonly pactEligible: boolean;
  readonly adultSignature: string;
  readonly trackingHosts: readonly string[];
}>;
export const DEFAULT_TEST_RECIPIENT: Readonly<TestRecipientFixture>;
export function contractOrderLineItem(overrides?: Partial<ContractOrderLineItemFixture>): ContractOrderLineItemFixture;
export function contractOrder(overrides?: Partial<ContractOrderFixture>): ContractOrderFixture;
export const CONTRACT_ORDER_FIXTURES: Readonly<{
  standard: (overrides?: Partial<ContractOrderFixture>) => ContractOrderFixture;
  discounted: (overrides?: Partial<ContractOrderFixture>) => ContractOrderFixture;
  duplicateSkuMultiPrice: (overrides?: Partial<ContractOrderFixture>) => ContractOrderFixture;
  roundingRemainder: (overrides?: Partial<ContractOrderFixture>) => ContractOrderFixture;
  nonUsd: (overrides?: Partial<ContractOrderFixture>) => ContractOrderFixture;
}>;
export function fulfillmentAssignment(overrides?: Record<string, unknown>): ContractSchemas['FulfillmentAssignment'] & Record<string, unknown>;
export function createFakeStorefront(options?: FakeStorefrontOptions): FakeStorefrontDouble;
