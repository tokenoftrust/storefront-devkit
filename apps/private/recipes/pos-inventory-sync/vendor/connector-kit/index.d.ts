import type { ApiNamespaces, ContractSchemas } from './generated.js';
export type { ApiNamespaces, ContractSchemas, ContractOperations } from './generated.js';

/** Planned projection and app-owned extension wire types, generated from the contract. */
export type FieldsQuery = ContractSchemas['FieldsQuery'];
export type AdditionalData = ContractSchemas['AdditionalData'];
export type AdditionalDataValue = ContractSchemas['AdditionalDataValue'];
export function createNamespaces(api: Pick<ApiClient, 'request'>): ApiNamespaces;

export interface SseOptions {
  maxBytes?: number;
  maxEventBytes?: number;
  maxEvents?: number;
  maxDurationMs?: number;
  signal?: AbortSignal;
}
export interface SseEvent { data: string; event: string; id: string; }
/** Bounded SSE response parser; cancellation closes the body on abort, failure or consumer break. */
export function parseSse(response: Response, options?: SseOptions): AsyncGenerator<SseEvent, void, unknown>;

export const KIT_VERSION: string;
export const CONTRACT_VERSION: 'private-apps@1.8';

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  maxRetryAfterMs: number;
}

export const DEFAULT_RETRY_POLICY: Readonly<RetryPolicy>;
export const RETRYABLE_STATUS: Set<number>;
export function parseRetryAfter(value: string | null | undefined, nowMs?: number): number | undefined;

export const CLIENT_ASSERTION_TYPE: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
export const CLIENT_AUTH_METHODS: readonly ['client_secret_basic', 'client_secret_post', 'private_key_jwt'];
export const MAX_ASSERTION_LIFETIME_SECONDS: 300;

type ClientAuthMethod = typeof CLIENT_AUTH_METHODS[number];
type Jwk = JsonWebKey & { kid?: string };

interface StoreOptions {
  origin: string;
  /** Store slug on a shared host. Omit when the slug is already in origin. */
  tenant?: string;
  /** Stage is selected by the host; this option guards client configuration. */
  stage?: 'preview' | 'publication';
  /** Bare preview origin override. Requires stage: 'preview'; tenant is preserved. */
  previewOrigin?: string;
}

export type ConnectorAuthClientOptions = StoreOptions & {
  clientId: string;
  keyId?: string;
  refreshSkewSeconds?: number;
  assertionLifetimeSeconds?: number;
  retry?: Partial<RetryPolicy>;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  randomId?: () => string;
} & (
  | { method?: 'client_secret_basic' | 'client_secret_post'; clientSecret: string; privateKey?: never }
  | { method?: 'private_key_jwt'; clientSecret?: never; privateKey: CryptoKey | Jwk }
);

export interface AccessToken {
  accessToken: string;
  issuedAt: number;
  expiresAt: number;
  scope: string[];
}

export class ConnectorAuthClient {
  constructor(options: ConnectorAuthClientOptions);
  readonly origin: string;
  readonly tokenEndpoint: string;
  readonly stage?: 'preview' | 'publication';
  clientId: string;
  method: ClientAuthMethod;
  getAccessToken(options?: { forceRefresh?: boolean }): Promise<string>;
  getToken(options?: { forceRefresh?: boolean }): Promise<AccessToken>;
  invalidate(accessToken?: string): void;
  createClientAssertion(): Promise<string>;
}

export type ConnectorErrorKind = 'api' | 'auth' | 'transport';

export interface ConnectorErrorFields {
  code: string;
  status?: number;
  requestId?: string;
  diagnosticRef?: string;
  retryable?: boolean;
  retryAfterMs?: number;
  holds?: string[];
  field?: string;
  index?: number;
  reasons?: string[];
  idempotencyKey?: string;
  cause?: unknown;
}

export class ConnectorError extends Error implements ConnectorErrorFields {
  constructor(fields: ConnectorErrorFields & { kind: ConnectorErrorKind });
  kind: ConnectorErrorKind;
  code: string;
  status?: number;
  requestId?: string;
  diagnosticRef?: string;
  retryable: boolean;
  retryAfterMs?: number;
  holds?: string[];
  field?: string;
  index?: number;
  reasons?: string[];
  idempotencyKey?: string;
  cause?: unknown;
  toJSON(): Omit<ConnectorErrorFields, 'cause'> & { kind: ConnectorErrorKind; retryable: boolean };
}

export class ApiError extends ConnectorError {
  constructor(fields: ConnectorErrorFields);
  kind: 'api';
}

export class AuthError extends ConnectorError {
  constructor(fields: ConnectorErrorFields);
  kind: 'auth';
}

export class TransportError extends ConnectorError {
  constructor(fields: ConnectorErrorFields);
  kind: 'transport';
}

export function safeCode(value: unknown): string;

export interface ApiClientOptions extends StoreOptions {
  auth: { getAccessToken(): Promise<string>; invalidate?(token: string): void };
  retry?: Partial<RetryPolicy>;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; error: ConnectorError }) => void;
}

export interface ApiReadOptions {
  query?: Record<string, unknown>;
  traceparent?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ApiWriteOptions extends ApiReadOptions {
  idempotencyKey?: string;
}

export interface ApiRequest extends ApiWriteOptions {
  method: string;
  path: string;
  body?: unknown;
}

export interface ApiResponse<Body = unknown> {
  status: number;
  body: Body;
  headers: Headers;
  requestId?: string;
  diagnosticRef?: string;
  idempotencyKey?: string;
}

export interface PaginationOptions {
  query?: Record<string, unknown>;
  limit?: number;
  updatedSince?: string | Date;
  cursor?: string;
  itemsKey?: string;
  maxPages?: number;
  signal?: AbortSignal;
}

export interface ApiPage<Item = unknown, Body = unknown> {
  items: Item[];
  nextCursor?: string;
  truncated: boolean;
  body: Body;
  requestId?: string;
}

export class ApiClient {
  constructor(options: ApiClientOptions);
  readonly origin: string;
  readonly stage?: 'preview' | 'publication';
  readonly commerce: ApiNamespaces['commerce'];
  readonly catalog: ApiNamespaces['catalog'];
  readonly apps: ApiNamespaces['apps'];
  readonly exports: ApiNamespaces['exports'];
  readonly attribution: ApiNamespaces['attribution'];
  url(path: string, query?: Record<string, unknown>): string;
  request<Body = unknown>(request: ApiRequest): Promise<ApiResponse<Body>>;
  get<Body = unknown>(path: string, options?: ApiReadOptions): Promise<ApiResponse<Body>>;
  delete<Body = unknown>(path: string, options?: ApiWriteOptions): Promise<ApiResponse<Body>>;
  post<Body = unknown>(path: string, body: unknown, options?: ApiWriteOptions): Promise<ApiResponse<Body>>;
  put<Body = unknown>(path: string, body: unknown, options?: ApiWriteOptions): Promise<ApiResponse<Body>>;
  patch<Body = unknown>(path: string, body: unknown, options?: ApiWriteOptions): Promise<ApiResponse<Body>>;
  pages<Item = unknown, Body = unknown>(path: string, options?: PaginationOptions): AsyncGenerator<ApiPage<Item, Body>, void, unknown>;
  items<Item = unknown>(path: string, options?: PaginationOptions): AsyncGenerator<Item, void, unknown>;
  collect<Item = unknown>(path: string, options?: PaginationOptions): Promise<{ items: Item[]; truncated: boolean; pages: number }>;
}

export function newIdempotencyKey(prefix?: string): string;
export function deriveIdempotencyKey(prefix: string, ...parts: unknown[]): Promise<string>;

export const METADATA_PATH: '/.well-known/tot-app-authorization-metadata';
export const TOKEN_PATH: '/api/apps/oauth/token';
export const API_PREFIX: '/api/apps/v1';

export interface SigningKeys {
  resolveSigningKey(keyid: string): Promise<CryptoKey | null>;
}

export interface AuthorizationMetadataOptions {
  /** Bare storefront origin, including for stores on a shared host. */
  origin: string;
  fetch?: typeof fetch;
  now?: () => number;
  minRefreshIntervalMs?: number;
}

export interface AuthorizationMetadataDocument {
  /** The unvalidated endpoint from the metadata document. */
  tokenEndpoint: unknown;
  authMethods: unknown[];
  keys: Map<string, CryptoKey>;
  expiresAt: number;
}

export class AuthorizationMetadata implements SigningKeys {
  constructor(options: AuthorizationMetadataOptions);
  origin: string;
  url: string;
  load(force?: boolean): Promise<AuthorizationMetadataDocument>;
  tokenEndpoint(): Promise<string>;
  resolveSigningKey(keyid: string): Promise<CryptoKey | null>;
}

export class StaticSigningKeys implements SigningKeys {
  constructor(jwks: { keys: readonly Jwk[] });
  resolveSigningKey(keyid: string): Promise<CryptoKey | null>;
}

export function importWebhookSigningKey(jwk: unknown): Promise<{ kid: string; key: CryptoKey } | null>;
export function normalizeOrigin(origin: string): string;

export const EVENT_TYPE_PREFIX: 'com.tokenoftrust.storefront.';
export const DEFAULT_MAX_BODY_BYTES: number;
export const WEBHOOK_REFUSALS: Readonly<{
  method_not_allowed: 405;
  body_too_large: 413;
  digest_missing: 400;
  digest_malformed: 400;
  digest_unsupported: 400;
  digest_mismatch: 400;
  signature_missing: 401;
  signature_malformed: 401;
  signature_coverage: 401;
  unsupported_alg: 401;
  signature_expired: 401;
  unknown_key: 401;
  signature_invalid: 401;
  body_not_json: 400;
  envelope_invalid: 400;
  tenant_mismatch: 403;
  replayed_event: 200;
}>;

type WebhookRefusalCode = keyof typeof WEBHOOK_REFUSALS;
type WebhookRefusal = {
  [Code in WebhookRefusalCode]: { ok: false; status: typeof WEBHOOK_REFUSALS[Code]; code: Code };
}[WebhookRefusalCode];
type RawBody = ArrayBuffer | ArrayBufferView | string;
type HeaderValue = string | readonly string[] | null | undefined;
type WebhookHeaders = Headers | Record<string, HeaderValue> | readonly (readonly [string, HeaderValue])[];

export interface WebhookEvent<Data extends object = Record<string, unknown>> {
  specversion: '1.0';
  id: string;
  source: string;
  type: `${typeof EVENT_TYPE_PREFIX}${string}`;
  time: string;
  datacontenttype: 'application/json';
  tenantid: string;
  appinstallid: string;
  dataschemaversion: '1';
  retrycount?: number;
  totrequestid?: string;
  traceparent?: string;
  data: Data;
}

export interface SeenEventStore {
  claim(key: string, ttlSeconds: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

export class MemorySeenEventStore implements SeenEventStore {
  constructor(options?: { maxEntries?: number; now?: () => number });
  claim(key: string, ttlSeconds: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

export interface WebhookReceiverOptions {
  endpoint: string;
  keys: SigningKeys;
  tenant?: string;
  appInstallId?: string;
  seenEvents?: SeenEventStore;
  maxAgeSeconds?: number;
  maxClockSkewSeconds?: number;
  replayTtlSeconds?: number;
  maxBodyBytes?: number;
  now?: () => number;
}

export interface WebhookDelivery {
  method: string;
  headers: WebhookHeaders;
  body: RawBody;
}

export interface WebhookContext {
  keyid: string;
  created: number;
}

type WebhookHandler = (event: WebhookEvent, context: WebhookContext) => unknown;

export type WebhookVerification = (WebhookContext & { ok: true; event: WebhookEvent; replayKey: string }) | WebhookRefusal;
export type WebhookReceiveResult =
  | { status: 202; body: { accepted: true; duplicate?: never }; error?: never }
  | { status: 200; body: { accepted: true; duplicate: true }; error?: never }
  | { status: 400 | 401 | 403 | 405 | 413; body: { accepted: false; code: Exclude<WebhookRefusalCode, 'replayed_event'> }; error?: never }
  | { status: 500; body: { accepted: false; code: 'handler_failed' }; error: unknown };

export class WebhookReceiver {
  constructor(options: WebhookReceiverOptions);
  endpoint: string;
  tenant?: string;
  appInstallId?: string;
  verify(delivery: WebhookDelivery): Promise<WebhookVerification>;
  release(replayKey: string): Promise<void>;
  receive(delivery: WebhookDelivery, onEvent: WebhookHandler): Promise<WebhookReceiveResult>;
  handleRequest(request: Request, onEvent: WebhookHandler): Promise<Response>;
}

export function normalizeHeaders(headers?: WebhookHeaders | null): Record<string, string>;

export const SIGNATURE_LABEL: 'sig1';
export const SIGNATURE_ALG: 'rsa-v1_5-sha256';
export const ED25519_SIGNATURE_ALG: 'ed25519';
export const SIGNATURE_ALGORITHMS: readonly ['rsa-v1_5-sha256', 'ed25519'];
export const REQUIRED_COMPONENTS: readonly ['@method', '@target-uri', 'content-digest'];

type VerificationFailure<Code> = { ok: false; code: Code; reason: string };
type SignatureRefusalCode = Extract<WebhookRefusalCode, `signature_${string}` | 'unsupported_alg' | 'unknown_key'>;
type WebhookSignatureAlgorithm = typeof SIGNATURE_ALGORITHMS[number];

export function contentDigestFor(body: RawBody): Promise<string>;
export function verifyContentDigest(
  headerValue: string | null | undefined,
  body: RawBody,
): Promise<{ ok: true } | VerificationFailure<Extract<WebhookRefusalCode, `digest_${string}`>>>;
export function verifyMessageSignature(input: {
  method: string;
  targetUri: string;
  headers: Record<string, string>;
  resolveKey: (keyid: string) => Promise<CryptoKey | null>;
  now?: number;
  maxAgeSeconds?: number;
  maxClockSkewSeconds?: number;
}): Promise<
  | (WebhookContext & { ok: true; label: typeof SIGNATURE_LABEL; alg: WebhookSignatureAlgorithm })
  | VerificationFailure<SignatureRefusalCode>
>;

export interface RateLimiterOptions {
  requestsPerMinute: number;
  burst?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RateLimiterWrapOptions {
  /** Return a delay in seconds, or undefined to use the standard headers. */
  parseResetSeconds?: (response: Response) => number | undefined;
}

export interface RateLimiter {
  acquire(): Promise<void>;
  /** Pace the fetch and return its response without retrying. */
  wrap<Args extends unknown[], Result extends Response>(
    fetchFn: (...args: Args) => Promise<Result> | Result,
    options?: RateLimiterWrapOptions,
  ): (...args: Args) => Promise<Result>;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter;

// Payload shapes from apps/private/contract/openapi.yaml and asyncapi.yaml.

export type CarrierCode =
  | 'UPS' | 'FEDEX' | 'USPS' | 'DHL' | 'ONTRAC' | 'LSO'
  | 'BETTER_TRUCKS' | 'GLS_US' | 'SPEE_DEE' | 'STAT_OVERNIGHT';
type FulfillmentStage = 'preview' | 'publication';
type AdultSignature = 'accepted' | 'refused' | 'absent';

export interface AssignmentLine {
  sku: string;
  quantity: number;
}

export interface AssignmentReadLine extends AssignmentLine {
  lineId: string;
  locationId: string;
  shipped: number;
  cancelled: number;
  remaining: number;
}

/** One reconciliation row from GET /fulfillment/assignments. */
export interface Assignment {
  assignmentId: string;
  orderId: string;
  stage: FulfillmentStage;
  eventVersion: number;
  assignedAt: string;
  purchaseId: string;
  lineItems: AssignmentLine[];
  locationId: string;
  allowedCarriers: CarrierCode[];
  adultSignatureRequired: boolean;
  lines: AssignmentReadLine[];
}

export interface FulfillmentAssignmentList {
  assignments: Assignment[];
  nextCursor?: string;
}

/** The data payload for fulfillment.assignment.created and fulfillment.assignment.updated. */
export interface FulfillmentAssignmentData {
  assignmentId: string;
  orderId: string;
  stage: FulfillmentStage;
  state: 'active' | 'held' | 'cancelled';
  eventVersion: number;
  occurredAt: string;
}

interface EvidenceBase {
  assignmentId: string;
  purchaseId: string;
  expectedVersion?: number;
}

interface PurchasedLabel {
  carrier: CarrierCode;
  service: string;
  trackingNumber: string;
  trackingUrl: string;
  adultSignature: AdultSignature;
}

export type ShipmentEvidence = EvidenceBase & (
  | ({ kind: 'label-outcome'; outcome: 'purchased' } & PurchasedLabel)
  | ({ kind: 'label-outcome'; outcome: 'unknown' | 'voided' } & Partial<PurchasedLabel>)
  | { kind: 'label-voided' }
  | { kind: 'handoff'; carrier: CarrierCode }
);

export interface AssignmentShipmentWrite {
  lines: AssignmentLine[];
  carrier: string;
  service?: string;
  trackingNumber: string;
  trackingUrl?: string;
  adultSignature?: AdultSignature;
}

export interface AssignmentExceptionWrite {
  lines: AssignmentLine[];
  code: 'vendor_rejected' | 'backordered' | 'out_of_stock' | 'damaged' | 'address_undeliverable' | 'carrier_refused' | 'other';
  note?: string;
}

export interface InventoryLocationWrite {
  name: string;
  kind: 'warehouse' | '3pl' | 'dropship_vendor' | 'retail';
  isFulfillable?: boolean;
  status?: 'active' | 'archived';
}

export interface InventoryMovementBatchWrite {
  items: {
    sku: string;
    locationId?: string;
    quantityDelta: number;
    reason: 'received' | 'picked' | 'restock' | 'cycle_count' | 'damaged' | 'transfer' | 'adjustment';
  }[];
}

/** OpenAPI InventoryLevelsWrite, sent to PUT /inventory/levels. */
export interface InventoryLevelBatchWrite {
  items: {
    sku: string;
    locationId?: string;
    onHand: number;
    observedAt: string;
  }[];
}

/** The sales-velocity snapshot within the GET /reports response. */
export interface SalesVelocityReport {
  id: string;
  generatedAt: string;
  title?: string;
  format?: 'json' | 'csv';
  downloadUrl?: string;
  window?: { days: number; from: string; to: string };
  skus?: {
    sku: string;
    soldUnits: number;
    unsoldUnits: number;
    velocityPerDay: number;
    daysOfCover: number | null;
  }[];
}

export interface ReportList {
  reports: SalesVelocityReport[];
  availableReports: ReportAvailability[];
}

// Private Apps 1.8.0 additions. All money is integer minor units unless a field says otherwise.

type CurrencyCode = string;
type IsoDateTime = string;

export interface ReportAvailability {
  id: string;
  title: string;
  requiredScopes: string[];
  formats: ('json' | 'csv')[];
}

export type ReportId =
  | 'sales-velocity' | 'excise-by-state' | 'sales-tax-summary'
  | 'compliance-audit-summary' | 'margin-and-refunds-by-sku' | 'attribution-roi';

export interface ReportWindow {
  days: number;
  from: IsoDateTime;
  to: IsoDateTime;
}

export interface ComplianceAuditSummary {
  totalOrders: number;
  verifiedAdultCount: number;
  stepUpCount: number;
  holdsByReason: Record<string, number>;
  restrictedStateBlocksByState: Record<string, number>;
  pactEligibleShipments: number;
  adultSignatureConfirmedCount: number;
  disputeCount: number;
  disputeRateBps: number;
}

/** GET /reports/{reportId} (format=json). `rows` keys are the report's CSV columns. */
export interface Report {
  id: string;
  title: string;
  generatedAt: IsoDateTime;
  format: 'json';
  window: ReportWindow;
  skus?: Record<string, unknown>[];
  summary?: ComplianceAuditSummary;
  rows?: Record<string, string | number | null>[];
}

export interface ReportReadQuery {
  from?: string | Date;
  to?: string | Date;
  windowDays?: number;
  format?: 'json' | 'csv';
}

export interface ReportListQuery {
  windowDays?: number;
}

export interface AccountingAmountLine {
  code: string;
  amountMinor: number;
}

export type AccountingEntryKind = 'sale' | 'refund' | 'dispute' | 'dispute_reversal';
export type AccountingTargetSystem = 'qbo' | 'xero' | 'netsuite' | 'other';

export interface AccountingEntry {
  entryId: string;
  entryKind: AccountingEntryKind;
  orderId: string;
  refundId?: string;
  disputeId?: string;
  currency: CurrencyCode;
  netMerchandiseMinor: number;
  shippingMinor: number;
  complianceFeesMinor: number;
  salesTaxMinor: number;
  exciseTaxMinor: number;
  totalMinor: number;
  complianceFees: AccountingAmountLine[];
  salesTaxLines: AccountingAmountLine[];
  exciseTaxLines: AccountingAmountLine[];
  balancingCheckPassed: boolean;
  occurredAt: IsoDateTime;
  recordedAt: IsoDateTime;
  postedStatus: 'posted' | 'unposted';
  externalAccountingRef: string | null;
  targetSystem: AccountingTargetSystem | null;
}

/** GET /orders/{id}/financial-breakdown. Totals and currency are null when entries mix currencies. */
export interface OrderFinancialBreakdown {
  orderId: string;
  currency: CurrencyCode | null;
  netMerchandiseMinor: number | null;
  shippingMinor: number | null;
  complianceFeesMinor: number | null;
  salesTaxMinor: number | null;
  exciseTaxMinor: number | null;
  totalMinor: number | null;
  refundedMinor: number | null;
  balancingCheckPassed: boolean;
  entries: AccountingEntry[];
}

export interface AccountingFeedPage {
  limit: number;
  nextCursor: string | null;
}

export interface AccountingEntryList {
  entries: AccountingEntry[];
  page: AccountingFeedPage;
}

export interface AccountingEntryListQuery {
  cursor?: string;
  updatedSince?: string | Date;
  entryType?: 'order' | 'refund' | 'dispute';
  postedStatus?: 'posted' | 'unposted';
  /** 1..200, default 50. */
  limit?: number;
}

export interface AccountingSettlement {
  settlementId: string;
  currency: CurrencyCode;
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
  entryCount: number;
  settledAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface AccountingSettlementList {
  settlements: AccountingSettlement[];
  page: AccountingFeedPage;
}

export interface AccountingSettlementListQuery {
  cursor?: string;
  updatedSince?: string | Date;
  /** 1..200, default 50. */
  limit?: number;
}

export interface AccountingExternalRefWrite {
  /** 1..128 characters of letters, digits and `._:-`. */
  externalAccountingRef: string;
  targetSystem: AccountingTargetSystem;
}

export interface AccountingExternalRefReceipt {
  entryId: string;
  externalAccountingRef: string;
  targetSystem: AccountingTargetSystem;
  recordedAt: IsoDateTime;
}

export interface OrderAttributionClick {
  clickId: string | null;
  affiliateRef: string | null;
  sub1: string | null;
  sub2: string | null;
}

/** GET /orders/{id}/attribution-context. */
export interface OrderAttributionContext {
  orderId: string;
  status: 'paid' | 'cancelled' | 'refunded';
  currency: string;
  customerHash: string;
  isFirstOrderForInstall: boolean;
  commissionableSubtotalMinor: number;
  excludedExciseMinor: number;
  excludedSalesTaxMinor: number;
  excludedShippingAndFeesMinor: number;
  lineItems: { sku: string; handle?: string; quantity: number; commissionableLineMinor: number }[];
  click: OrderAttributionClick | null;
  paidAt: IsoDateTime;
}

export type ExportDataset =
  | 'orders_financial' | 'order_lines' | 'refunds' | 'settlements' | 'catalog_products'
  | 'inventory_movements' | 'stocktakes' | 'purchase_orders' | 'attributions' | 'compliance_audit_events';
export type ExportFormat = 'ndjson' | 'csv';
export type ExportErrorCode = 'timeout' | 'source_unavailable' | 'row_limit_exceeded';

export interface ExportJobCreate {
  dataset: ExportDataset;
  format: ExportFormat;
  compression?: 'gzip' | 'none';
  from?: string;
  /** Must be after `from`. */
  to?: string;
  updatedSince?: string;
}

export interface ExportJobAccepted {
  exportId: string;
  dataset: ExportDataset;
  format: ExportFormat;
  status: 'queued';
  schemaVersion: '1';
  createdAt: IsoDateTime;
}

export interface ExportJobPart {
  part: number;
  byteSize: number;
  sha256Digest: string;
}

/** Job metadata. Never carries a URL or a storage key. */
export interface ExportJob {
  exportId: string;
  dataset: ExportDataset;
  format: ExportFormat;
  compression: 'gzip' | 'none';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'expired';
  schemaVersion: '1';
  from?: string | null;
  to?: string | null;
  updatedSince?: string | null;
  createdAt: IsoDateTime;
  startedAt?: string | null;
  completedAt?: string | null;
  expiresAt?: string | null;
  rowCount?: number | null;
  byteSize?: number | null;
  sha256Digest?: string | null;
  watermarkMaxUpdatedAt?: string | null;
  errorCode?: ExportErrorCode | null;
  parts: ExportJobPart[];
}

export interface ExportJobList {
  exports: ExportJob[];
}

export interface ExportListQuery {
  /** 1..50, default 50. */
  limit?: number;
}

/** GET /exports/{exportId}/download: a 15-minute presigned link for one part. */
export interface ExportDownload {
  url: string;
  expiresAt: IsoDateTime;
  sha256Digest: string;
}

export interface ExportDownloadQuery {
  /** Zero-based part index, default 0. */
  part?: number;
}

export type ExportRefusalCode =
  | 'bad_request' | 'scope_denied' | 'entitlement_required' | 'install_inactive' | 'not_found'
  | 'idempotency_conflict' | 'export_not_ready' | 'export_expired' | 'rate_limited' | 'unconfigured';

export type AttributionCodeSuspendReason =
  | 'fda_claim_violation' | 'youth_targeting' | 'missing_warning' | 'fraud_suspected' | 'partner_terminated';

export interface AttributionRecord {
  attributionId: string;
  orderId: string;
  campaign?: string;
  referralCode?: string;
  commission?: { amount?: number; currency?: string };
  recordedAt: IsoDateTime;
}

export interface AttributionList {
  attributions: AttributionRecord[];
  nextCursor?: string;
}

export interface AttributionListQuery {
  /** 1..100, default 50. */
  limit?: number;
  cursor?: string;
}

export interface AttributionCodeSuspend {
  reason: AttributionCodeSuspendReason;
  /** An https URL; shown to the store owner only. */
  evidenceUrl?: string;
  /** 1..500 characters; shown to the store owner only. */
  note?: string;
}

export interface AttributionCodeSuspension {
  code: string;
  reason: AttributionCodeSuspendReason;
  suspendedAt: IsoDateTime;
}

export type MarketingConsentState = 'subscribed' | 'unsubscribed' | 'none';

export interface CustomerMarketingConsent {
  customerHash: string;
  emailConsent: MarketingConsentState;
  smsConsent: MarketingConsentState;
  updatedAt?: IsoDateTime;
}

/** One opted-in customer's contact. A value is present only while its channel is `subscribed`. */
export interface MarketingContact {
  customerHash: string;
  email?: string;
  phoneE164?: string;
  emailConsent: MarketingConsentState;
  smsConsent: MarketingConsentState;
  emailOptInAt?: IsoDateTime;
  smsOptInAt?: IsoDateTime;
}

export interface MarketingOptOutWrite {
  channel: 'email' | 'sms' | 'all';
  reason: 'unsubscribe' | 'hard_bounce' | 'spam_complaint' | 'carrier_stop';
  occurredAt: string;
}

/** Closed refusal body of the /customers/* routes. */
export interface CustomerRefusal {
  code: string;
  error: string;
}

/** Closed refusal body of the /exports routes. */
export interface ExportRefusal {
  code: ExportRefusalCode;
  error: string;
}

/**
 * Every 1.8.0 operation by OpenAPI operationId: HTTP method, path under /api/apps/v1, required
 * scope, and request and response shapes. `idempotent: true` means the Idempotency-Key header is
 * required (ApiClient generates one when omitted).
 */
export interface PrivateAppsV18Operations {
  getOrderAttributionContext: {
    method: 'GET'; path: '/orders/{id}/attribution-context'; scope: 'attribution:read';
    query: never; body: never; response: OrderAttributionContext; idempotent: false;
  };
  getOrderFinancialBreakdown: {
    method: 'GET'; path: '/orders/{id}/financial-breakdown'; scope: 'accounting:read-ledger';
    query: never; body: never; response: OrderFinancialBreakdown; idempotent: false;
  };
  listAccountingEntries: {
    method: 'GET'; path: '/accounting/entries'; scope: 'accounting:read-ledger';
    query: AccountingEntryListQuery; body: never; response: AccountingEntryList; idempotent: false;
  };
  writeAccountingEntryExternalRef: {
    method: 'POST'; path: '/accounting/entries/{entryId}/external-ref'; scope: 'accounting:write-ref';
    query: never; body: AccountingExternalRefWrite; response: AccountingExternalRefReceipt; idempotent: true;
  };
  listAccountingSettlements: {
    method: 'GET'; path: '/accounting/settlements'; scope: 'accounting:read-ledger';
    query: AccountingSettlementListQuery; body: never; response: AccountingSettlementList; idempotent: false;
  };
  getReport: {
    method: 'GET'; path: '/reports/{reportId}'; scope: 'reports:read';
    query: ReportReadQuery; body: never; response: Report | string; idempotent: false;
  };
  createExport: {
    method: 'POST'; path: '/exports'; scope: 'exports:create';
    query: never; body: ExportJobCreate; response: ExportJobAccepted; idempotent: true;
  };
  listExports: {
    method: 'GET'; path: '/exports'; scope: 'exports:read';
    query: ExportListQuery; body: never; response: ExportJobList; idempotent: false;
  };
  getExport: {
    method: 'GET'; path: '/exports/{exportId}'; scope: 'exports:read';
    query: never; body: never; response: ExportJob; idempotent: false;
  };
  downloadExport: {
    method: 'GET'; path: '/exports/{exportId}/download'; scope: 'exports:read';
    query: ExportDownloadQuery; body: never; response: ExportDownload; idempotent: false;
  };
  listAttributions: {
    method: 'GET'; path: '/attribution'; scope: 'attribution:read';
    query: AttributionListQuery; body: never; response: AttributionList; idempotent: false;
  };
  suspendAttributionCode: {
    method: 'POST'; path: '/attribution/codes/{code}/suspend'; scope: 'attribution:manage-codes';
    query: never; body: AttributionCodeSuspend; response: AttributionCodeSuspension; idempotent: true;
  };
  readCustomerMarketingConsent: {
    method: 'GET'; path: '/customers/{customerHash}/consent'; scope: 'customers:read-minimal';
    query: never; body: never; response: CustomerMarketingConsent; idempotent: false;
  };
  readCustomerMarketingContact: {
    method: 'GET'; path: '/customers/{customerHash}/marketing-contact'; scope: 'customers:read-marketing-contact';
    query: never; body: never; response: MarketingContact; idempotent: false;
  };
  writeCustomerMarketingOptOut: {
    method: 'POST'; path: '/customers/{customerHash}/marketing-opt-out'; scope: 'customers:write-marketing-consent';
    query: never; body: MarketingOptOutWrite; response: CustomerMarketingConsent; idempotent: true;
  };
}

// Webhook event data (asyncapi.yaml). Event names omit EVENT_TYPE_PREFIX.

/** order.invoiced. Closed payload; major units for money. */
export interface OrderInvoicedData {
  orderId: string;
  invoiceNumber: string;
  quoteId?: string;
  settlementMode: 'net_terms' | 'offline_transfer' | 'foxy_pay_link';
  netTermsDays?: number;
  dueAt?: IsoDateTime;
  currency: CurrencyCode;
  subtotal: number;
  total: number;
  lineItems: { sku: string; handle?: string; quantity: number; lineTotal?: number }[];
  issuedAt: IsoDateTime;
}

/** invoice.settled (there is no order.settled event). */
export interface InvoiceSettledData {
  orderId: string;
  invoiceNumber: string;
  settlementMode: 'net_terms' | 'offline_transfer' | 'foxy_pay_link';
  currency: CurrencyCode;
  total: number;
  settledAt: IsoDateTime;
}

export interface OrderRefundedData {
  orderId: string;
  refundId: string;
  currency: CurrencyCode;
  amountMinor: number;
  occurredAt: IsoDateTime;
}

export interface OrderDisputedData {
  orderId: string;
  disputeId: string;
  status: 'opened' | 'won';
  currency: CurrencyCode;
  amountMinor: number;
  occurredAt: IsoDateTime;
}

/** grossMinor - feeMinor = netMinor. */
export interface SettlementRecordedData {
  settlementId: string;
  currency: CurrencyCode;
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
  entryCount: number;
  settledAt: IsoDateTime;
}

export interface CatalogProductUpdateData {
  handle: string;
}

export interface CustomerMarketingConsentUpdatedData {
  customerHash: string;
  marketingConsent: boolean;
  updatedAt?: IsoDateTime;
}

export interface AttributionFinalizedData {
  attributionId: string;
  orderId: string;
  campaign?: string;
}

export interface CheckoutAbandonedData {
  checkoutId: string;
  currency: CurrencyCode;
  subtotalMinor: number;
  lineCount: number;
  abandonedAt: IsoDateTime;
}

/** Never carries a download URL: pull one with downloadExport. */
export interface ExportCompletedData {
  exportId: string;
  dataset: ExportDataset;
  format: ExportFormat;
  schemaVersion: '1';
  rowCount: number;
  byteSize: number;
  sha256Digest: string;
  watermarkMaxUpdatedAt?: IsoDateTime;
  partCount: number;
  expiresAt: IsoDateTime;
  completedAt: IsoDateTime;
}

export interface ExportFailedData {
  exportId: string;
  dataset: ExportDataset;
  errorCode: ExportErrorCode;
  failedAt: IsoDateTime;
}

/** Event name (without EVENT_TYPE_PREFIX) to its data payload, for the events typed here. */
export interface WebhookEventDataMap {
  'catalog.product.updated': CatalogProductUpdateData;
  'order.invoiced': OrderInvoicedData;
  'order.refunded': OrderRefundedData;
  'order.disputed': OrderDisputedData;
  'invoice.settled': InvoiceSettledData;
  'settlement.recorded': SettlementRecordedData;
  'customer.marketing_consent.updated': CustomerMarketingConsentUpdatedData;
  'attribution.finalized': AttributionFinalizedData;
  'checkout.abandoned': CheckoutAbandonedData;
  'export.completed': ExportCompletedData;
  'export.failed': ExportFailedData;
  'fulfillment.assignment.created': FulfillmentAssignmentData;
  'fulfillment.assignment.updated': FulfillmentAssignmentData;
}

export type TypedWebhookEventName = keyof WebhookEventDataMap;

/** A WebhookEvent narrowed to one named event and its data payload. */
export type TypedWebhookEvent<Name extends TypedWebhookEventName = TypedWebhookEventName> = {
  [N in Name]: Omit<WebhookEvent<WebhookEventDataMap[N] & object>, 'type'> & { type: `${typeof EVENT_TYPE_PREFIX}${N}` };
}[Name];

// ---------------------------------------------------------------------------
// Hosted Cloudflare Workers + Durable Objects Runtime (`hosted-worker/`)
// ---------------------------------------------------------------------------

export function lookupOwn<T = unknown>(map: Record<string, T> | null | undefined, key: string): T | undefined;
export function toOwnMap<T = unknown>(source: Record<string, T> | Iterable<readonly [string, T]> | null | undefined): Record<string, T>;

export interface SafeFetchOptions {
  fetchImpl?: typeof fetch;
  allowedOrigins?: readonly string[];
  allowLoopbackHttp?: boolean;
  timeoutMs?: number;
}
export function safeFetch(url: string | URL, init?: RequestInit, options?: SafeFetchOptions): Promise<Response>;

export function scrubForLog(value: unknown, maxDepth?: number): unknown;

export interface SafeErrorSummary {
  code: string;
  status?: number;
  requestId?: string;
  diagnosticRef?: string;
}
export function safeErrorSummary(err: unknown): SafeErrorSummary;
export function createSafeError(err: unknown, fallbackCode?: string): Error & { code: string; status?: number; requestId?: string; diagnosticRef?: string };

export interface StructuredLogRecord {
  at: string;
  event: string;
  service: string;
  appId: string | null;
  env: string;
  tenantId: string | null;
  installId: string | null;
  requestId: string | null;
  durationMs: number | null;
  outcome: string | null;
  errorCode: string | null;
  [extra: string]: unknown;
}

export interface StructuredLogger {
  log(event: string, fields?: Record<string, unknown>): StructuredLogRecord;
  error(event: string, err: unknown, fields?: Record<string, unknown>): StructuredLogRecord;
}

export interface StructuredLoggerOptions {
  service?: string;
  appId?: string | null;
  env?: string;
  now?: () => number;
  write?: (line: string) => void;
}
export function createStructuredLogger(options?: StructuredLoggerOptions): StructuredLogger;

export const USAGE_ANALYTICS_BINDING: 'APP_USAGE_ANALYTICS';
export const USAGE_ANALYTICS_DATASET: 'storefront_hosted_app_usage';
export const DEFAULT_COST_CENTER: 'storefront-hosted-apps';
export const DEFAULT_OWNER_TEAM: 'storefront-platform';

export interface AnalyticsEngineDatasetBinding {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

export interface UsageDataPointInput {
  tenantId?: string | null;
  appSlug?: string;
  workerEnv?: string;
  routeOrEvent?: string;
  outcome?: string;
  providerStatus?: string | number | null;
  durationMs?: number;
  providerCalls?: number;
  bytesProcessed?: number;
  errorCount?: number;
}

export interface UsageDataPoint {
  indexes: [string];
  blobs: [string, string, string, string, string];
  doubles: [number, number, number, number];
}

export function hasUsageAnalytics(env: Record<string, unknown> | null | undefined): boolean;
export function buildUsageDataPoint(input?: UsageDataPointInput): UsageDataPoint;
export function writeUsageDataPoint(env: Record<string, unknown> | null | undefined, point: UsageDataPointInput): boolean;

export function createFifoQueue(): <T>(fn: () => Promise<T> | T) => Promise<T>;

export interface DurableObjectSqlCursor {
  toArray(): Record<string, unknown>[];
  rowsWritten?: number;
}

export interface DurableObjectSqlStorage {
  exec(query: string, ...bindings: unknown[]): DurableObjectSqlCursor;
}

export interface DoStateStore {
  readonly backend: 'durable-object-sqlite';
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  claim(key: string, expiresAtMs: number, nowMs?: number): Promise<boolean>;
  delete(key: string): Promise<void>;
  entries<T = unknown>(prefix?: string): Promise<Array<[string, T]>>;
}

export function createDoStateStore(sql: DurableObjectSqlStorage, options?: { now?: () => number }): DoStateStore;
export function createSeenEventsStore(
  store: Pick<DoStateStore, 'get' | 'set' | 'delete'> & Partial<Pick<DoStateStore, 'claim'>>,
  options?: { now?: () => number },
): { claim(key: string, ttlSeconds: number): Promise<boolean>; release(key: string): Promise<void> };

export const DEFAULT_PROVIDER_CREDENTIALS_PATH: string;

export interface PublicSigningJwk {
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
  kid?: string;
  use: 'sig';
  alg?: string;
}

export interface WorkerSigningConfig {
  privateKey: Jwk | null;
  keyId?: string;
  publicJwks: { keys: PublicSigningJwk[] };
}

export function derivePublicJwk(jwk: Jwk, fallbackKid?: string): PublicSigningJwk;
export function verifySigningKeyReady(
  privateKey: Jwk | null | undefined,
  publicJwks?: { keys: PublicSigningJwk[] },
  keyId?: string,
): Promise<boolean>;
export function resolveWorkerSigningConfig(env?: Record<string, unknown>): WorkerSigningConfig;
export function refusalBody(err: ApiError): { code: string; holds?: string[]; field?: string; index?: number; reasons?: string[] };

export interface WorkerTotClient {
  auth: ConnectorAuthClient;
  api: ApiClient;
  call(
    method: string,
    path: string,
    options?: { query?: Record<string, unknown>; body?: unknown; idempotencyKey?: string },
  ): Promise<
    | { ok: true; status: number; body: unknown; requestId?: string }
    | { ok: false; status?: number; body: ReturnType<typeof refusalBody>; requestId?: string; retryAfterMs?: number }
  >;
  keys: AuthorizationMetadata;
  receiver(): WebhookReceiver;
}

export function createWorkerTot(options: {
  origin: string;
  metadataOrigin?: string;
  tenant: string;
  clientId: string;
  privateKey: CryptoKey | Jwk;
  keyId?: string;
  webhookEndpoint?: string;
  installId?: string;
  seenEvents?: { claim(key: string, ttlSeconds: number): Promise<boolean>; release(key: string): Promise<void> };
  fetchImpl?: typeof fetch;
}): WorkerTotClient;

export interface HydratedProviderCredentials {
  loaded: boolean;
  reason?: string;
  status?: number;
  provider?: string;
  credentialSource?: string;
  schemaVersion?: number;
  keyVersion?: number;
  sharedTestProvisioned?: boolean;
  credentials: Record<string, string>;
  config: Record<string, unknown>;
  updatedAt?: string | null;
}

export function fetchProviderCredentials(options: {
  origin: string;
  tenant: string;
  auth: Pick<ConnectorAuthClient, 'getToken'>;
  provider: string;
  credentialsPath?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  allowLoopbackHttp?: boolean;
}): Promise<HydratedProviderCredentials>;

export interface InstallMeta {
  storefrontOrigin?: string;
  tenantId?: string;
  env?: 'test' | 'production' | string;
  installId?: string;
  clientId?: string;
  webhookEndpoint?: string;
  updatedAt?: string;
}

export interface HostedInstallAdapter<TRuntime = Record<string, unknown>> {
  service?: string;
  appSlug?: string;
  appId?: string;
  provider?: string;
  seenEventTtlSeconds?: number;
  createRuntime?: (ctx: {
    meta: InstallMeta;
    env: Record<string, unknown>;
    tot: WorkerTotClient;
    hydrated: HydratedProviderCredentials;
    store: DoStateStore;
    fetchImpl: typeof fetch;
    now: () => number;
    logger: StructuredLogger;
    options: { forceRefresh?: boolean; forTestConnection?: boolean };
  }) => Promise<TRuntime> | TRuntime;
  onWebhook?: (ctx: {
    event: Record<string, unknown>;
    meta: InstallMeta;
    runtime: TRuntime;
    tot: WorkerTotClient;
    hydrated: HydratedProviderCredentials;
    store: DoStateStore;
    env: Record<string, unknown>;
    logger: StructuredLogger;
  }) => Promise<{ providerCalls?: number; providerStatus?: string | number } | void> | { providerCalls?: number; providerStatus?: string | number } | void;
  testConnection?: (ctx: {
    meta: InstallMeta;
    runtime: TRuntime;
    tot: WorkerTotClient;
    hydrated: HydratedProviderCredentials;
    store: DoStateStore;
    env: Record<string, unknown>;
    logger: StructuredLogger;
  }) => Promise<{
    ok?: boolean;
    code?: string;
    status?: number;
    error?: string;
    providerCalls?: number;
    providerStatus?: string | number;
    providerSummary?: Record<string, unknown>;
  }>;
  onAlarm?: (ctx: {
    meta: InstallMeta;
    runtime: TRuntime;
    tot: WorkerTotClient;
    hydrated: HydratedProviderCredentials;
    store: DoStateStore;
    env: Record<string, unknown>;
    logger: StructuredLogger;
  }) => Promise<{ providerCalls?: number; providerStatus?: string | number } | void>;
  nextAlarmAt?: (ctx: {
    meta: InstallMeta;
    runtime: TRuntime;
    store: DoStateStore;
    now: () => number;
  }) => Promise<number | null | undefined> | number | null | undefined;
  getStatusDetails?: (ctx: {
    meta: InstallMeta;
    store: DoStateStore;
    env: Record<string, unknown>;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onInternalRequest?: (
    request: Request,
    helpers: {
      doInstance: HostedInstallDO;
      store: DoStateStore;
      env: Record<string, unknown>;
      logger: StructuredLogger;
      now: () => number;
      loadMeta(): Promise<InstallMeta | null>;
      getRuntime(meta: InstallMeta, opts?: { forceRefresh?: boolean; forTestConnection?: boolean }): Promise<Record<string, unknown>>;
      scheduleAlarmIfNeeded(meta: InstallMeta, runtime: unknown): Promise<void>;
      writeUsage(point: UsageDataPointInput): boolean;
    },
  ) => Promise<Response | null | undefined> | Response | null | undefined;
}

export class HostedInstallDO {
  constructor(
    ctx: { storage: { sql: DurableObjectSqlStorage; setAlarm?: (at: number) => Promise<void> } },
    env?: Record<string, unknown>,
    adapter?: HostedInstallAdapter,
    deps?: { fetchImpl?: typeof fetch; now?: () => number; credentialTtlMs?: number; logger?: StructuredLogger; logWrite?: (line: string) => void },
  );
  readonly stateStore: DoStateStore;
  readonly logger: StructuredLogger;
  enqueue: <T>(fn: () => Promise<T> | T) => Promise<T>;
  loadMeta(): Promise<InstallMeta | null>;
  saveMeta(patch: Partial<InstallMeta>): Promise<InstallMeta>;
  invalidateRuntime(): void;
  fetch(request: Request): Promise<Response>;
  alarm(): Promise<void>;
}

export function createInstallDurableObject<TRuntime = Record<string, unknown>>(
  adapter: HostedInstallAdapter<TRuntime>,
): new (
  ctx: { storage: { sql: DurableObjectSqlStorage; setAlarm?: (at: number) => Promise<void> } },
  env?: Record<string, unknown>,
  deps?: { fetchImpl?: typeof fetch; now?: () => number; credentialTtlMs?: number; logger?: StructuredLogger; logWrite?: (line: string) => void },
) => HostedInstallDO;

export const DEFAULT_ALLOWED_ORIGINS: readonly string[];
export function allowedStorefrontOrigins(env?: Record<string, unknown>): string[];
export function resolveAllowedOrigin(candidate: string | null | undefined, env?: Record<string, unknown>): string | null;
export function normalizeInstallEnv(candidate: unknown, fallback?: string): 'test' | 'production' | null;
export function doNameForInstall(input: { storefrontOrigin: string; tenantId: string; env: 'test' | 'production'; installId: string }): string;

export interface HostedWorkerOptions {
  service?: string;
  appId?: string;
  version?: string;
  doBinding?: string;
  maxBodyBytes?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logWrite?: (line: string) => void;
  onCustomRoute?: (
    request: Request,
    env: Record<string, unknown>,
    helpers: {
      url: URL;
      pathname: string;
      ctx: unknown;
      logger: StructuredLogger;
      now: () => number;
      resolveAllowedOrigin(candidate: string | null | undefined): string | null;
      doNameForInstall: typeof doNameForInstall;
      readBoundedBytes(request: Request, maxBytes?: number): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; code: string }>;
      writeUsage(point: UsageDataPointInput): boolean;
    },
  ) => Promise<Response | null | undefined> | Response | null | undefined;
  onScheduled?: (
    event: { cron?: string; scheduledTime?: number },
    env: Record<string, unknown>,
    ctx: unknown,
    helpers: { logger: StructuredLogger; now: () => number },
  ) => Promise<void> | void;
}

export function createHostedWorker(options?: HostedWorkerOptions): {
  fetch(request: Request, env?: Record<string, unknown>, ctx?: unknown): Promise<Response>;
  scheduled(event: { cron?: string; scheduledTime?: number }, env?: Record<string, unknown>, ctx?: unknown): Promise<void>;
};

// Hosted-app continuous delivery (CD) edge-safe helpers.

export const DIGEST_RE: RegExp;
export const COMPATIBILITY_DATE_RE: RegExp;
export const DO_BINDING_NAME_RE: RegExp;
export const DO_CLASS_NAME_RE: RegExp;
export const MIGRATION_TAG_RE: RegExp;
export const ENTRY_PATH_RE: RegExp;
export const ALLOWED_BUNDLE_EXTENSIONS: readonly [
  '.mjs',
  '.js',
  '.cjs',
  '.wasm',
  '.json',
  '.txt',
  '.bin',
  '.html',
  '.css',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ico',
  '.map',
];
export const FORBIDDEN_ARTIFACT_BASENAMES: readonly string[];
export const FORBIDDEN_INFRA_KEYS: readonly string[];

export interface HostedArtifactEntry {
  path: string;
  bytes: Uint8Array | string;
}

export interface HostedArtifactFileRecord {
  path: string;
  size: number;
  sha256: string;
}

export interface HostedReleaseDigests {
  snapshotDigest?: string;
  manifestDigest: string;
  scopesDigest: string;
  infraDigest: string;
}

export interface HostedReleaseDigestsResult {
  snapshotDigest: string;
  manifestDigest: string;
  scopesDigest: string;
  infraDigest: string;
  manifest: Record<string, unknown>;
  infraDescriptor: Record<string, unknown>;
  normalizedScopes: string[];
  files: HostedArtifactFileRecord[];
}

export interface HostedDurableObjectBinding {
  name: string;
  class_name: string;
}

export interface HostedDurableObjectMigration {
  tag: string;
  new_sqlite_classes?: string[];
  new_classes?: string[];
  deleted_classes?: string[];
  renamed_classes?: Array<{ from: string; to: string }>;
}

export interface HostedInfraDescriptor {
  main?: string;
  compatibility_date?: string;
  compatibility_flags?: string[];
  workers_dev?: true;
  durable_objects?: {
    bindings: HostedDurableObjectBinding[];
  };
  migrations?: HostedDurableObjectMigration[];
}

export interface ValidatedHostedInfraDescriptor {
  main: string;
  compatibility_date: string;
  compatibility_flags: string[];
  workers_dev: true;
  durable_objects: {
    bindings: HostedDurableObjectBinding[];
  };
  migrations: Array<{
    tag: string;
    new_sqlite_classes?: string[];
    new_classes?: string[];
  }>;
}

export type HostedDurableObjectDeclaration = string | HostedDurableObjectBinding;

export interface ValidateInfraDescriptorOptions {
  manifest?: {
    durableObjects?: HostedDurableObjectDeclaration[];
    durable_objects?: HostedDurableObjectDeclaration[];
    [key: string]: unknown;
  } | null;
  durableObjects?: HostedDurableObjectDeclaration[];
  durable_objects?: HostedDurableObjectDeclaration[];
  allowedDurableObjects?: Iterable<HostedDurableObjectDeclaration>;
  allowDestructiveMigrations?: boolean;
  [key: string]: unknown;
}

export type LocalCdReleaseChangedDigestField = 'manifestDigest' | 'scopesDigest' | 'infraDigest';

export interface LocalCdReleaseDiffReason {
  code: string;
  message: string;
}

export interface LocalCdReleaseDiffVerdict {
  scope: 'local-digest-only';
  eligible: boolean;
  changedDigests: LocalCdReleaseChangedDigestField[];
  reasons: LocalCdReleaseDiffReason[];
  requiresLeadApproval: boolean;
}

export function canonicalizeJson(value: unknown): string;
export function computeCanonicalDigest(input: unknown): Promise<string>;
export function validateRelativeArtifactPath(relPath: string): string;
export function validateArtifactFilePath(relPath: string): { kind: 'metadata' | 'bundle'; relPath: string };
export function computeHostedReleaseDigestsFromEntries(
  entries: Iterable<HostedArtifactEntry>,
): Promise<HostedReleaseDigestsResult>;
export function findDestructiveDoMigrations(infraDescriptor: unknown): string[];
export function validateInfraDescriptor(
  descriptor: HostedInfraDescriptor | Record<string, unknown>,
  manifestOrOptions?: ValidateInfraDescriptorOptions | null,
): ValidatedHostedInfraDescriptor;
export function evaluateLocalCdReleaseDiff(
  previousDigests: HostedReleaseDigests,
  nextDigests: HostedReleaseDigests,
  options?: { infraDescriptor?: HostedInfraDescriptor | Record<string, unknown> | null },
): LocalCdReleaseDiffVerdict;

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
