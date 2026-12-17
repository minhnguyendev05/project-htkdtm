/*
 * Live API adapter layer replacing static demo mocks with real FastAPI /api/v1 calls.
 * Preserves the exact exported signatures consumed across frontend pages.
 */
/*Phía frontend gọi API backend để lấy thông tin dashboard và guest token cần thiết trước khi nhúng Superset. */

import { apiRequest, nullableNum, num } from '@/lib/http';
import type {
  AuditLog,
  Category,
  Channel,
  ChannelFee,
  ChannelListing,
  ClosedLoopSummary,
  Competitor,
  CompetitorPrice,
  CompetitorStats,
  DashboardSummary,
  ExecutionRun,
  Explanation,
  InventoryBalance,
  ModelRunItem,
  ModelRunSummary,
  PageMeta,
  Paged,
  PricingJob,
  PricingRule,
  PricingSchedule,
  PricingSimulateResult,
  Product,
  Recommendation,
  Role,
  Supplier,
  User,
} from '@/types/domain';
import {
  COLLECTED_COMPETITOR_META,
  type CollectedCompetitorPrice,
  type CollectedMeta,
} from './collected';

/** BUSINESS_RULES §5 — retry is bounded, default 3. */
export const MAX_ATTEMPTS = 3;
/** BUSINESS_RULES §6 — no automatic change larger than 20% without review. */
export const MAX_PRICE_CHANGE_PCT = 0.2;

function defaultMeta(total = 0, page = 1, pageSize = 10): PageMeta {
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

function mapProduct(raw: Record<string, unknown>): Product {
  const cb = (raw.costBreakdown as Record<string, unknown> | undefined) ?? {};
  return {
    id: String(raw.id),
    skuCode: String(raw.skuCode),
    name: String(raw.name),
    variantName: (raw.variantName as string | null) ?? null,
    brand: (raw.brand as string | null) ?? null,
    modelCode: (raw.modelCode as string | null) ?? null,
    categoryId: String(raw.categoryId),
    categoryName: String(raw.categoryName ?? ''),
    unit: String(raw.unit ?? 'Cái'),
    currentPrice: num(raw.currentPrice),
    unitCost: num(raw.unitCost),
    costBreakdown: {
      purchase: num(cb.purchase),
      inbound: num(cb.inbound),
      packaging: num(cb.packaging),
      other: num(cb.other),
    },
    supplierId: (raw.supplierId as string | null) ?? null,
    supplierName: (raw.supplierName as string | null) ?? null,
    availableQty: nullableNum(raw.availableQty),
    status: (raw.status as Product['status']) ?? 'ACTIVE',
    updatedAt: String(raw.updatedAt ?? ''),
  };
}

function mapRecommendation(raw: Record<string, unknown>): Recommendation {
  const rawExp = (raw.explanation as Record<string, unknown> | undefined) ?? {};
  const rawConstraints = (rawExp.constraints as Record<string, unknown> | undefined) ?? {};
  const explanation: Explanation = {
    summary: String(rawExp.summary ?? ''),
    factors: Array.isArray(rawExp.factors)
      ? (rawExp.factors as Explanation['factors'])
      : [],
    constraints: {
      floorPassed: Boolean(rawConstraints.floorPassed ?? true),
      maxChangePassed: Boolean(rawConstraints.maxChangePassed ?? true),
      competitorFresh: Boolean(rawConstraints.competitorFresh ?? false),
    },
    dataQuality: (rawExp.dataQuality as Explanation['dataQuality']) ?? 'MEDIUM',
  };

  return {
    id: String(raw.id),
    skuId: String(raw.skuId),
    skuCode: String(raw.skuCode),
    productName: String(raw.productName),
    channelId: String(raw.channelId),
    channelName: String(raw.channelName),
    status: raw.status as Recommendation['status'],
    currentPrice: num(raw.currentPrice),
    floorPrice: num(raw.floorPrice),
    recommendedPrice: num(raw.recommendedPrice),
    expectedProfitPerUnit: num(raw.expectedProfitPerUnit),
    expectedMargin: num(raw.expectedMargin),
    unitCost: num(raw.unitCost),
    channelFeeRate: num(raw.channelFeeRate),
    competitorMedian: nullableNum(raw.competitorMedian),
    targetMargin: num(raw.targetMargin),
    dataQuality: (raw.dataQuality as Recommendation['dataQuality']) ?? 'MEDIUM',
    algorithmType: (raw.algorithmType as Recommendation['algorithmType']) ?? 'RULE_BASED',
    algorithmVersion: String(raw.algorithmVersion ?? ''),
    explanation,
    createdBy: String(raw.createdBy ?? ''),
    createdAt: String(raw.createdAt ?? ''),
    expiresAt: String(raw.expiresAt ?? ''),
  };
}

function mapListing(raw: Record<string, unknown>): ChannelListing {
  return {
    id: String(raw.id),
    skuId: String(raw.skuId),
    skuCode: String(raw.skuCode),
    productName: String(raw.productName),
    channelId: String(raw.channelId),
    channelName: String(raw.channelName),
    externalListingId: String(raw.externalListingId),
    externalSku: String(raw.externalSku),
    currentPrice: num(raw.currentPrice),
    syncStatus: raw.syncStatus as ChannelListing['syncStatus'],
    lastSyncedAt: (raw.lastSyncedAt as string | null) ?? null,
  };
}

function mapCompetitorPrice(raw: Record<string, unknown>): CompetitorPrice {
  const compName = String(raw.competitorName ?? '');
  const rawTitle = raw.rawTitle ? String(raw.rawTitle).trim() : null;
  const baseName = String(raw.productName ?? '').trim();
  return {
    id: String(raw.id),
    skuId: String(raw.productId ?? ''),
    skuCode: raw.skuCode ? String(raw.skuCode) : '—',
    productName: rawTitle || baseName,
    competitorId: compName,
    competitorName: compName,
    marketplaceCode: String(raw.marketplaceCode ?? ''),
    listedPrice: num(raw.listedPrice),
    effectivePrice: nullableNum(raw.effectivePrice),
    sourceType: (raw.sourceType as CompetitorPrice['sourceType']) ?? 'API',
    sourceName: String(raw.sourceName ?? ''),
    sourceUrl: (raw.sourceUrl as string | null) ?? null,
    externalItemId: (raw.externalItemId as string | null) ?? null,
    rawTitle,
    soldCount: nullableNum(raw.soldCount),
    rating: nullableNum(raw.rating),
    shopRating: nullableNum(raw.shopRating),
    matchStatus: raw.matchStatus ? String(raw.matchStatus) : undefined,
    fakeSaleWarning: Boolean(raw.fakeSaleWarning),
    verdict: (raw.verdict as string | null) ?? null,
    observedAt: String(raw.observedAt ?? ''),
    confidence: num(raw.confidence, 1),
    isOutlier: Boolean(raw.isOutlier),
  };
}

function mapExecution(raw: Record<string, unknown>): ExecutionRun {
  return {
    id: String(raw.id),
    skuCode: String(raw.skuCode),
    channelName: String(raw.channelName),
    mode: (raw.mode as ExecutionRun['mode']) ?? 'SIMULATED',
    requestedPrice: num(raw.requestedPrice),
    previousPrice: num(raw.previousPrice),
    status: raw.status as ExecutionRun['status'],
    attempts: num(raw.attempts, 1),
    errorCode: (raw.errorCode as string | null) ?? null,
    idempotencyKey: String(raw.idempotencyKey),
    createdAt: String(raw.createdAt ?? ''),
    updatedAt: String(raw.updatedAt ?? ''),
  };
}

/* --- Auth ---------------------------------------------------------------- */

export interface LoginResult {
  user: User;
  token: string;
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const res = await apiRequest<{ token: string; user: User }>('/auth/login', {
    method: 'POST',
    auth: false,
    body: { email: email.trim(), password },
  });
  return {
    token: res.data.token,
    user: res.data.user,
  };
}

/* --- Dashboard ----------------------------------------------------------- */

export async function getDashboard(): Promise<DashboardSummary> {
  const res = await apiRequest<Record<string, unknown>>('/dashboard');
  const d = res.data;
  const trend = Array.isArray(d.revenueTrend)
    ? (d.revenueTrend as Record<string, unknown>[]).map((pt) => ({
        date: String(pt.date),
        revenue: num(pt.revenue),
        profit: num(pt.profit),
      }))
    : [];
  const byChannel = Array.isArray(d.profitByChannel)
    ? (d.profitByChannel as Record<string, unknown>[]).map((c) => ({
        channel: String(c.channel),
        profit: num(c.profit),
      }))
    : [];
  const vsComp = Array.isArray(d.priceVsCompetitor)
    ? (d.priceVsCompetitor as Record<string, unknown>[]).map((b) => ({
        bucket: String(b.bucket),
        count: num(b.count),
      }))
    : [];

  return {
    revenue: num(d.revenue),
    grossProfit: num(d.grossProfit),
    margin: num(d.margin),
    skusBelowFloor: num(d.skusBelowFloor),
    lowStockCount: num(d.lowStockCount),
    pendingApprovals: num(d.pendingApprovals),
    revenueTrend: trend,
    profitByChannel: byChannel,
    priceVsCompetitor: vsComp,
  };
}

/* --- ERP Catalog --------------------------------------------------------- */

export async function listCategories(): Promise<Category[]> {
  const res = await apiRequest<Category[]>('/categories');
  return res.data;
}

export async function listProducts(params: {
  q?: string;
  categoryId?: string;
  supplierId?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}): Promise<Paged<Product>> {
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/products', {
    params: {
      q: params.q,
      categoryId: params.categoryId,
      supplierId: params.supplierId,
      status: params.status,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 10,
    },
  });
  return {
    data: res.data.map(mapProduct),
    meta: res.meta ?? defaultMeta(res.data.length, params.page, params.pageSize),
  };
}

export interface ProductDetail {
  product: Product;
  inventory: InventoryBalance | null;
  recommendations: Recommendation[];
  listings: ChannelListing[];
}

export async function getProductDetail(id: string): Promise<ProductDetail | null> {
  try {
    const res = await apiRequest<{
      product: Record<string, unknown>;
      inventory: InventoryBalance | null;
      recommendations: Record<string, unknown>[];
      listings: Record<string, unknown>[];
    }>(`/products/${id}`);
    return {
      product: mapProduct(res.data.product),
      inventory: res.data.inventory,
      recommendations: res.data.recommendations.map(mapRecommendation),
      listings: res.data.listings.map(mapListing),
    };
  } catch {
    return null;
  }
}

export async function listSuppliers(): Promise<Supplier[]> {
  const res = await apiRequest<Supplier[]>('/suppliers');
  return res.data;
}

export async function createProduct(body: {
  skuCode: string;
  name: string;
  variantName?: string | null;
  brand?: string | null;
  modelCode?: string | null;
  categoryId: string;
  primarySupplierId?: string | null;
  unit?: string;
  currentPrice: number;
  purchaseCost?: number;
  inboundCost?: number;
  packagingCost?: number;
  otherCost?: number;
  onHandQty?: number;
  reorderPoint?: number;
}): Promise<Product> {
  const res = await apiRequest<Record<string, unknown>>('/products', {
    method: 'POST',
    body,
  });
  return mapProduct(res.data);
}

export async function updateProduct(
  productId: string,
  body: {
    name?: string;
    variantName?: string | null;
    brand?: string | null;
    modelCode?: string | null;
    categoryId?: string;
    primarySupplierId?: string | null;
    unit?: string;
    currentPrice?: number;
    status?: Product['status'];
  },
): Promise<Product> {
  const res = await apiRequest<Record<string, unknown>>(`/products/${productId}`, {
    method: 'PATCH',
    body,
  });
  return mapProduct(res.data);
}

export async function updateProductCosts(
  productId: string,
  body: {
    purchaseCost: number;
    inboundCost: number;
    packagingCost: number;
    otherCost: number;
  },
): Promise<Product> {
  const res = await apiRequest<Record<string, unknown>>(`/products/${productId}/costs`, {
    method: 'PATCH',
    body,
  });
  return mapProduct(res.data);
}

export async function createSupplier(body: {
  supplierCode: string;
  name: string;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  leadTimeDays?: number;
  status?: Supplier['status'];
}): Promise<Supplier> {
  const res = await apiRequest<Supplier>('/suppliers', {
    method: 'POST',
    body,
  });
  return res.data;
}

export async function updateSupplier(
  supplierId: string,
  body: {
    name?: string;
    contactName?: string | null;
    email?: string | null;
    phone?: string | null;
    leadTimeDays?: number;
    status?: Supplier['status'];
  },
): Promise<Supplier> {
  const res = await apiRequest<Supplier>(`/suppliers/${supplierId}`, {
    method: 'PATCH',
    body,
  });
  return res.data;
}

export async function listInventory(q = ''): Promise<InventoryBalance[]> {
  const res = await apiRequest<InventoryBalance[]>('/inventory', {
    params: { q: q.trim() || undefined, pageSize: 200 },
  });
  return res.data;
}

export async function updateInventory(
  productId: string,
  body: {
    warehouseName?: string;
    onHandQty?: number;
    reservedQty?: number;
    reorderPoint?: number;
    daysOfSupply?: number;
  },
): Promise<InventoryBalance> {
  const res = await apiRequest<InventoryBalance>(`/inventory/${productId}`, {
    method: 'PATCH',
    body,
  });
  return res.data;
}

/* --- Channels ------------------------------------------------------------ */

export async function listChannels(): Promise<Channel[]> {
  const res = await apiRequest<Record<string, unknown>[]>('/channels');
  return res.data.map((ch) => ({
    id: String(ch.id),
    code: ch.code as Channel['code'],
    name: String(ch.name),
    integrationMode: ch.integrationMode as Channel['integrationMode'],
    connectionStatus: ch.connectionStatus as Channel['connectionStatus'],
    isActive: Boolean(ch.isActive),
    listingCount: num(ch.listingCount),
    feeRate: num(ch.feeRate),
  }));
}

export interface ConnectionTest {
  ok: boolean;
  mode: Channel['integrationMode'];
  message: string;
  checkedAt: string;
}

export async function testChannelConnection(channelId: string): Promise<ConnectionTest> {
  const res = await apiRequest<ConnectionTest>(`/channels/${channelId}/test-connection`, {
    method: 'POST',
  });
  return res.data;
}

export async function listChannelListings(params: {
  q?: string;
  channelId?: string;
  syncStatus?: string;
  page?: number;
  pageSize?: number;
}): Promise<Paged<ChannelListing>> {
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/channel-listings', {
    params: {
      q: params.q,
      channelId: params.channelId,
      syncStatus: params.syncStatus,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 10,
    },
  });
  return {
    data: res.data.map(mapListing),
    meta: res.meta ?? defaultMeta(res.data.length, params.page, params.pageSize),
  };
}

export async function createChannelListing(body: {
  productId: string;
  channelId: string;
  externalListingId: string;
  externalSku: string;
  externalUrl?: string | null;
  currentPrice: number;
  syncStatus?: ChannelListing['syncStatus'];
}): Promise<ChannelListing> {
  const res = await apiRequest<Record<string, unknown>>('/channel-listings', {
    method: 'POST',
    body,
  });
  return mapListing(res.data);
}

export async function updateChannelListing(
  listingId: string,
  body: {
    externalListingId?: string;
    externalSku?: string;
    externalUrl?: string | null;
    currentPrice?: number;
    syncStatus?: ChannelListing['syncStatus'];
  },
): Promise<ChannelListing> {
  const res = await apiRequest<Record<string, unknown>>(`/channel-listings/${listingId}`, {
    method: 'PATCH',
    body,
  });
  return mapListing(res.data);
}

function mapChannelFee(f: Record<string, unknown>): ChannelFee {
  return {
    channelId: String(f.channelId),
    channelName: String(f.channelName),
    totalRate: num(f.totalRate),
    effectiveFrom: String(f.effectiveFrom),
    source: String(f.source),
    components: Array.isArray(f.components)
      ? (f.components as Record<string, unknown>[]).map((c) => ({
          name: String(c.name),
          type: (c.type as 'PERCENT' | 'FIXED') ?? 'PERCENT',
          value: num(c.value),
          verified: Boolean(c.verified),
        }))
      : [],
  };
}

export async function listChannelFees(): Promise<ChannelFee[]> {
  const res = await apiRequest<Record<string, unknown>[]>('/channel-fees');
  return res.data.map(mapChannelFee);
}

export async function updateChannelFees(
  channelId: string,
  body: {
    platformFeeRate: number;
    paymentFeeRate: number;
    serviceFeeRate: number;
    source?: string;
  },
): Promise<ChannelFee> {
  const res = await apiRequest<Record<string, unknown>>(`/channels/${channelId}/fees`, {
    method: 'PATCH',
    body,
  });
  return mapChannelFee(res.data);
}

/* --- Competitors & Crawled Data ------------------------------------------ */

export async function listCompetitors(params: {
  q?: string;
  marketplace?: string;
  status?: 'TRACKING' | 'PAUSED' | '';
  page?: number;
  pageSize?: number;
} = {}): Promise<Paged<Competitor>> {
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 15;
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/competitors', {
    params: {
      q: params.q?.trim() || undefined,
      marketplaceCode: params.marketplace || undefined,
      status: params.status || undefined,
      page,
      pageSize,
    },
  });
  const mapped: Competitor[] = res.data.map((c) => ({
    id: String(c.id),
    name: String(c.name),
    marketplaceCode: String(c.marketplaceCode ?? ''),
    storeUrl: String(c.storeUrl ?? '#'),
    status: (c.status as Competitor['status']) ?? 'PAUSED',
    listingCount: nullableNum(c.listingCount) ?? undefined,
    shopRating: nullableNum(c.shopRating),
  }));
  return {
    data: mapped,
    meta: res.meta ?? defaultMeta(mapped.length, page, pageSize),
  };
}

export async function getCompetitorStats(): Promise<CompetitorStats> {
  const res = await apiRequest<Record<string, unknown>>('/competitor-prices/stats');
  const d = res.data;
  return {
    total: num(d.total),
    matchedCount: num(d.matchedCount),
    needsReviewCount: num(d.needsReviewCount),
    rejectedCount: num(d.rejectedCount),
    outlierCount: num(d.outlierCount),
    fakeSaleCount: num(d.fakeSaleCount),
    staleCount: num(d.staleCount),
    marketplaceCounts: (d.marketplaceCounts as Record<string, number>) ?? {},
    latestObservedAt: (d.latestObservedAt as string | null) ?? null,
  };
}

export async function runCrawler(body: {
  adapterName: 'tiki' | 'lazada' | 'retail_html' | 'giarevn' | 'price_history';
  keyword?: string;
  limit?: number;
  url?: string;
  productUrl?: string;
  productId?: string;
  skuCode?: string;
}): Promise<{ taskId: string; adapterName: string; status: string }> {
  const res = await apiRequest<{ taskId: string; adapterName: string; status: string }>(
    '/crawler/run',
    {
      method: 'POST',
      body,
    },
  );
  return res.data;
}

export async function listCompetitorPrices(params: {
  q?: string;
  marketplace?: string;
  sourceType?: string;
  matchStatus?: string;
  staleOnly?: boolean;
  page?: number;
  pageSize?: number;
}): Promise<Paged<CompetitorPrice>> {
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/competitor-prices', {
    params: {
      q: params.q?.trim() || undefined,
      marketplaceCode: params.marketplace || undefined,
      sourceType: params.sourceType || undefined,
      matchStatus: params.matchStatus || undefined,
      staleOnly: params.staleOnly ? true : undefined,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 10,
    },
  });

  const mapped = res.data.map(mapCompetitorPrice);
  return {
    data: mapped,
    meta: res.meta ?? defaultMeta(mapped.length, params.page, params.pageSize),
  };
}

/* --- Recommendations & Approvals ----------------------------------------- */

export async function listRecommendations(params: {
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<Paged<Recommendation>> {
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/recommendations', {
    params: {
      status: params.status,
      q: params.q,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 10,
    },
  });
  return {
    data: res.data.map(mapRecommendation),
    meta: res.meta ?? defaultMeta(res.data.length, params.page, params.pageSize),
  };
}

export async function getRecommendation(id: string): Promise<Recommendation | null> {
  try {
    const res = await apiRequest<Record<string, unknown>>(`/recommendations/${id}`);
    return mapRecommendation(res.data);
  } catch {
    return null;
  }
}

export async function updateRecommendationStatus(
  id: string,
  status: Recommendation['status'],
  reason?: string,
  adjustedPrice?: number,
): Promise<void> {
  if (status === 'PENDING_APPROVAL') {
    await apiRequest(`/recommendations/${id}/submit`, { method: 'POST' });
    return;
  }
  if (status === 'APPROVED') {
    const body: Record<string, unknown> = {};
    if (reason) body.reason = reason;
    if (adjustedPrice !== undefined && Number.isFinite(adjustedPrice) && adjustedPrice > 0) {
      body.adjustedPrice = adjustedPrice;
    }
    await apiRequest(`/recommendations/${id}/approve`, {
      method: 'POST',
      body,
    });
    return;
  }
  if (status === 'REJECTED') {
    await apiRequest(`/recommendations/${id}/reject`, {
      method: 'POST',
      body: { reason: reason || 'Từ chối từ giao diện quản trị.' },
    });
    return;
  }
  throw new Error(`Trạng thái ${status} không được hỗ trợ cập nhật trực tiếp.`);
}

export async function syncApprovedRecommendation(id: string): Promise<ExecutionRun> {
  const res = await apiRequest<Record<string, unknown>>(`/executions/from-recommendation/${id}`, {
    method: 'POST',
    body: { executeImmediately: true },
  });
  return mapExecution(res.data);
}

/* --- Pricing Rules ------------------------------------------------------- */

export async function listRules(): Promise<PricingRule[]> {
  const res = await apiRequest<Record<string, unknown>[]>('/pricing-rules');
  return res.data.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    ruleType: r.ruleType as PricingRule['ruleType'],
    priority: num(r.priority),
    scopeLabel: String(r.scopeLabel),
    categoryId: (r.categoryId as string | null) ?? null,
    channelId: (r.channelId as string | null) ?? null,
    minMargin: num(r.minMargin),
    maxPriceChangePct: num(r.maxPriceChangePct),
    approvalRequired: Boolean(r.approvalRequired),
    status: r.status as PricingRule['status'],
    startsAt: String(r.startsAt),
    endsAt: (r.endsAt as string | null) ?? null,
  }));
}

export async function createRule(body: {
  name: string;
  ruleType: PricingRule['ruleType'];
  priority: number;
  scopeLabel: string;
  categoryId?: string | null;
  channelId?: string | null;
  minMargin: number;
  maxPriceChangePct: number;
  approvalRequired: boolean;
  status: PricingRule['status'];
  startsAt: string;
  endsAt?: string | null;
}): Promise<PricingRule> {
  const res = await apiRequest<Record<string, unknown>>('/pricing-rules', {
    method: 'POST',
    body,
  });
  const r = res.data;
  return {
    id: String(r.id),
    name: String(r.name),
    ruleType: r.ruleType as PricingRule['ruleType'],
    priority: num(r.priority),
    scopeLabel: String(r.scopeLabel),
    categoryId: (r.categoryId as string | null) ?? null,
    channelId: (r.channelId as string | null) ?? null,
    minMargin: num(r.minMargin),
    maxPriceChangePct: num(r.maxPriceChangePct),
    approvalRequired: Boolean(r.approvalRequired),
    status: r.status as PricingRule['status'],
    startsAt: String(r.startsAt),
    endsAt: (r.endsAt as string | null) ?? null,
  };
}

export async function updateRule(
  id: string,
  body: {
    name?: string;
    ruleType?: PricingRule['ruleType'];
    priority?: number;
    scopeLabel?: string;
    minMargin?: number;
    maxPriceChangePct?: number;
    approvalRequired?: boolean;
    status?: PricingRule['status'];
  },
): Promise<void> {
  await apiRequest(`/pricing-rules/${id}`, {
    method: 'PATCH',
    body,
  });
}

export async function setRuleStatus(
  id: string,
  status: PricingRule['status'],
): Promise<void> {
  await apiRequest(`/pricing-rules/${id}/status`, {
    method: 'POST',
    body: { status },
  });
}

/* --- Executions & Simulator ---------------------------------------------- */

export async function listExecutions(params: {
  status?: string;
  page?: number;
  pageSize?: number;
}): Promise<Paged<ExecutionRun>> {
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/executions', {
    params: {
      status: params.status,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 10,
    },
  });
  return {
    data: res.data.map(mapExecution),
    meta: res.meta ?? defaultMeta(res.data.length, params.page, params.pageSize),
  };
}

export async function retryExecution(id: string): Promise<void> {
  await apiRequest(`/executions/${id}/retry`, { method: 'POST' });
}

export async function cancelExecution(id: string): Promise<void> {
  await apiRequest(`/executions/${id}/cancel`, { method: 'POST' });
}

/* --- Audit Logs & Users -------------------------------------------------- */

export async function listAuditLogs(page = 1, pageSize = 10): Promise<Paged<AuditLog>> {
  const res = await apiRequest<AuditLog[], PageMeta>('/audit-logs', {
    params: { page, pageSize },
  });
  return {
    data: res.data,
    meta: res.meta ?? defaultMeta(res.data.length, page, pageSize),
  };
}

export async function listUsers(): Promise<User[]> {
  const res = await apiRequest<User[]>('/users', { params: { pageSize: 100 } });
  return res.data;
}

export async function createUser(body: {
  email: string;
  fullName: string;
  password: string;
  role: Role;
}): Promise<User> {
  const res = await apiRequest<User>('/users', {
    method: 'POST',
    body,
  });
  return res.data;
}

export async function updateUser(
  userId: string,
  body: {
    fullName?: string;
    role?: Role;
    isActive?: boolean;
  },
): Promise<User> {
  const res = await apiRequest<User>(`/users/${userId}`, {
    method: 'PATCH',
    body,
  });
  return res.data;
}

/* --- AI / ML Lab, Digital Twin & Closed-Loop Evaluation ------------------ */

function mapModelRun(r: Record<string, unknown>): ModelRunItem {
  return {
    id: String(r.id),
    modelName: String(r.modelName),
    modelVersion: String(r.modelVersion),
    algorithmType: String(r.algorithmType),
    featureColumnsJson: Array.isArray(r.featureColumnsJson)
      ? (r.featureColumnsJson as string[])
      : [],
    trainSamples: num(r.trainSamples),
    testSamples: num(r.testSamples),
    mae: num(r.mae),
    rmse: num(r.rmse),
    artifactPath: (r.artifactPath as string | null) ?? null,
    trainedAt: String(r.trainedAt ?? ''),
  };
}

export async function getModelRunsSummary(): Promise<ModelRunSummary> {
  const res = await apiRequest<Record<string, unknown>>('/pricing/model-runs/summary');
  const d = res.data;
  return {
    bestModelName: (d.bestModelName as string | null) ?? null,
    bestAlgorithmType: (d.bestAlgorithmType as string | null) ?? null,
    rmseImprovementPct: nullableNum(d.rmseImprovementPct),
    latestRuns: Array.isArray(d.latestRuns)
      ? (d.latestRuns as Record<string, unknown>[]).map(mapModelRun)
      : [],
  };
}

export async function listModelRuns(pageSize = 20): Promise<ModelRunItem[]> {
  const res = await apiRequest<Record<string, unknown>[]>('/pricing/model-runs', {
    params: { page: 1, pageSize },
  });
  return res.data.map(mapModelRun);
}

export async function trainModelRuns(body: {
  productId?: string;
  channelId?: string;
  splitRatio?: number;
} = {}): Promise<ModelRunItem[]> {
  const res = await apiRequest<Record<string, unknown>[]>('/pricing/model-runs/train', {
    method: 'POST',
    body,
  });
  return res.data.map(mapModelRun);
}

export async function simulatePricing(body: {
  skuId: string;
  channelId: string;
  targetMargin: number;
  elasticity: number;
}): Promise<PricingSimulateResult> {
  const res = await apiRequest<Record<string, unknown>>('/pricing/simulate', {
    method: 'POST',
    body,
  });
  const d = res.data;
  return {
    skuId: String(d.skuId),
    skuCode: String(d.skuCode),
    productName: String(d.productName),
    channelId: String(d.channelId),
    channelName: String(d.channelName),
    currentPrice: num(d.currentPrice),
    floorPrice: nullableNum(d.floorPrice),
    competitorMedian: nullableNum(d.competitorMedian),
    optimalPrice: nullableNum(d.optimalPrice),
    points: Array.isArray(d.points)
      ? (d.points as Record<string, unknown>[]).map((pt) => ({
          price: num(pt.price),
          aboveFloor: Boolean(pt.aboveFloor),
          predictedDemand: num(pt.predictedDemand),
          expectedRevenue: num(pt.expectedRevenue),
          expectedProfit: num(pt.expectedProfit),
          expectedMargin: num(pt.expectedMargin),
          competitorGapPct: nullableNum(pt.competitorGapPct),
        }))
      : [],
  };
}

export async function getClosedLoopEvaluations(windowDays = 14): Promise<ClosedLoopSummary> {
  const res = await apiRequest<Record<string, unknown>>('/pricing/evaluations', {
    params: { windowDays },
  });
  const d = res.data;
  return {
    evaluatedCount: num(d.evaluatedCount),
    mae: num(d.mae),
    withinToleranceCount: num(d.withinToleranceCount),
    items: Array.isArray(d.items)
      ? (d.items as Record<string, unknown>[]).map((it) => ({
          recommendationId: String(it.recommendationId),
          skuCode: String(it.skuCode),
          channelName: String(it.channelName),
          recommendedPrice: num(it.recommendedPrice),
          predictedDemand: num(it.predictedDemand),
          actualAvgDailyDemand: num(it.actualAvgDailyDemand),
          absoluteError: num(it.absoluteError),
          percentageError: num(it.percentageError),
          salesDaysObserved: num(it.salesDaysObserved),
        }))
      : [],
  };
}

/* --- Smart Pricing (Preview, Batch Run, Jobs & Schedules) ---------------- */

export interface PricingRunInput {
  skuIds: string[];
  channelId: string;
  objective: 'PROFIT' | 'COMPETITIVE' | 'CLEAR_STOCK';
  targetMargin: number;
  mode: 'RULE_BASED' | 'ML_ASSISTED';
  competitorStrategy: 'IGNORE' | 'STAY_WITHIN_RANGE' | 'MATCH_MEDIAN';
  stockStrategy: 'NEUTRAL' | 'CLEAR_SLOW_MOVING';
  effectiveAt: string | null;
}

export interface PricingPreviewRow {
  skuId: string;
  skuCode: string;
  productName: string;
  unitCost: number;
  currentPrice: number;
  feeRate: number;
  competitorMedian: number | null;
  competitorObservedAt: string | null;
  competitorSampleCount: number;
}

export async function getPricingPreview(input: {
  skuIds: string[];
  channelId: string;
}): Promise<PricingPreviewRow[]> {
  if (!input.channelId || input.skuIds.length === 0) return [];
  const res = await apiRequest<{
    channelFeeRate: unknown;
    items: Record<string, unknown>[];
  }>('/pricing/preview', {
    method: 'POST',
    body: {
      skuIds: input.skuIds,
      channelId: input.channelId,
    },
  });
  const feeRate = num(res.data.channelFeeRate);
  const nowIso = new Date().toISOString();
  return (res.data.items ?? []).map((item) => ({
    skuId: String(item.skuId ?? item.skuCode),
    skuCode: String(item.skuCode),
    productName: String(item.productName),
    unitCost: num(item.unitCost),
    currentPrice: num(item.currentPrice),
    feeRate: num(item.channelFeeRate, feeRate),
    competitorMedian: nullableNum(item.competitorMedian),
    competitorObservedAt: item.competitorFresh ? nowIso : null,
    competitorSampleCount: num(item.competitorSampleCount),
  }));
}

export interface PricingRunResult {
  jobId: string;
  requestedCount: number;
  results: Recommendation[];
  noSafePriceSkuCodes: string[];
}

export async function runPricing(input: PricingRunInput): Promise<PricingRunResult> {
  const res = await apiRequest<{
    jobId: string;
    requestedCount: number;
    results: Record<string, unknown>[];
    noSafePriceSkuCodes: string[];
  }>('/pricing/run', {
    method: 'POST',
    body: {
      skuIds: input.skuIds,
      channelId: input.channelId,
      objective: input.objective,
      targetMargin: input.targetMargin,
      mode: input.mode,
      competitorStrategy: input.competitorStrategy,
      stockStrategy: input.stockStrategy,
    },
  });
  return {
    jobId: res.data.jobId,
    requestedCount: res.data.requestedCount,
    results: res.data.results.map(mapRecommendation),
    noSafePriceSkuCodes: res.data.noSafePriceSkuCodes,
  };
}

export async function listPricingJobs(): Promise<PricingJob[]> {
  const res = await listRecommendations({ page: 1, pageSize: 50 });
  const grouped = new Map<string, PricingJob>();
  for (const rec of res.data) {
    const bucketKey = `${rec.createdAt.slice(0, 16)}|${rec.channelName}|${rec.algorithmType}`;
    const existing = grouped.get(bucketKey);
    if (existing) {
      existing.skuCount += 1;
      existing.resultCount += 1;
    } else {
      grouped.set(bucketKey, {
        id: `batch-${grouped.size + 1}`,
        channelName: rec.channelName,
        objective: 'PROFIT',
        mode: rec.algorithmType,
        targetMargin: rec.targetMargin,
        skuCount: 1,
        resultCount: 1,
        noSafePriceCount: rec.recommendedPrice < rec.floorPrice ? 1 : 0,
        status: 'COMPLETED',
        createdAt: rec.createdAt,
      });
    }
  }
  return Array.from(grouped.values());
}

export async function listPricingSchedules(): Promise<PricingSchedule[]> {
  const rules = await listRules();
  const nextNight = new Date();
  nextNight.setHours(26, 0, 0, 0);
  const schedules: PricingSchedule[] = [
    {
      id: 'sched-crawler-daily',
      name: 'Thu thập giá đối thủ hằng ngày (Celery Beat)',
      ruleName: 'LichSuGia + Lazada + Tiki 60–100 SKU',
      cronLabel: '02:00 hằng ngày',
      mode: 'SIMULATED',
      nextRunAt: nextNight.toISOString(),
      enabled: true,
    },
  ];
  for (const rule of rules) {
    schedules.push({
      id: `sched-${rule.id}`,
      name: rule.scopeLabel,
      ruleName: rule.name,
      cronLabel: 'Theo batch đề xuất giá',
      mode: 'SIMULATED',
      nextRunAt: rule.status === 'ACTIVE' ? nextNight.toISOString() : null,
      enabled: rule.status === 'ACTIVE',
    });
  }
  return schedules;
}

/* --- Crawled / Collected competitor prices view --------------------------- */

let cachedCollectedMeta: CollectedMeta = { ...COLLECTED_COMPETITOR_META };
let cachedCollectedItems: CollectedCompetitorPrice[] = [];

export function collectedMeta(): CollectedMeta {
  return cachedCollectedMeta;
}

export interface CollectedStats {
  total: number;
  outlierCount: number;
  categoryCount: number;
  categoryNames: Record<string, string>;
}

export function collectedStats(): CollectedStats {
  const categoryNames: Record<string, string> = {};
  for (const record of cachedCollectedItems) {
    categoryNames[record.categoryId] = record.categoryName;
  }
  return {
    total: cachedCollectedMeta.total,
    outlierCount: cachedCollectedItems.filter((r) => r.isOutlier).length,
    categoryCount: Object.keys(categoryNames).length,
    categoryNames,
  };
}

export interface CompetitorPriceHistoryPoint {
  id: string;
  recordedDate: string;
  price: number;
}

export async function getCompetitorPriceHistory(
  competitorPriceId: string,
): Promise<CompetitorPriceHistoryPoint[]> {
  const res = await apiRequest<Record<string, unknown>[]>(
    `/competitor-prices/${competitorPriceId}/history`,
    { params: { page: 1, pageSize: 100 } },
  );
  return res.data
    .map((pt) => ({
      id: String(pt.id),
      recordedDate: String(pt.recordedDate),
      price: num(pt.price),
    }))
    .sort((a, b) => a.recordedDate.localeCompare(b.recordedDate));
}

export async function reviewCompetitorMatch(
  competitorPriceId: string,
  body: { decision: 'APPROVE' | 'REJECT'; skuCode?: string; reason: string },
): Promise<CompetitorPrice> {
  const res = await apiRequest<Record<string, unknown>>(
    `/competitor-prices/${competitorPriceId}/review`,
    {
      method: 'POST',
      body: {
        decision: body.decision,
        skuCode: body.decision === 'APPROVE' ? body.skuCode : undefined,
        reason: body.reason.trim(),
      },
    },
  );
  return mapCompetitorPrice(res.data);
}

export async function listCollectedCompetitorPrices(params: {
  q?: string;
  categoryId?: string;
  matchStatus?: string;
  page?: number;
  pageSize?: number;
}): Promise<Paged<CollectedCompetitorPrice>> {
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 12;
  const res = await apiRequest<Record<string, unknown>[], PageMeta>('/competitor-prices', {
    params: {
      q: params.q?.trim() || undefined,
      marketplaceCode: params.categoryId || undefined,
      matchStatus: params.matchStatus || undefined,
      page,
      pageSize,
    },
  });

  const mapped: CollectedCompetitorPrice[] = res.data.map((row) => {
    const listed = nullableNum(row.listedPrice);
    const effective = num(row.effectivePrice, listed ?? 0);
    const discountPct =
      listed && listed > effective ? Math.round(((listed - effective) / listed) * 100) : null;
    const marketplace = String(row.marketplaceCode ?? 'SHOPEE');
    return {
      id: String(row.id),
      marketplaceCode: marketplace,
      categoryId: marketplace,
      categoryName: marketplace,
      externalProductId: String(row.externalItemId ?? row.skuCode ?? row.id),
      productTitle: String(row.rawTitle ?? row.productName ?? ''),
      url: String(row.sourceUrl ?? ''),
      sellerId: String(row.competitorName ?? ''),
      sellerName: String(row.competitorName ?? ''),
      brand: null,
      listedPrice: listed,
      effectivePrice: effective,
      currency: 'VND',
      discountPercent: discountPct,
      isPromotional: discountPct !== null && discountPct > 0,
      rating: nullableNum(row.rating),
      shopRating: nullableNum(row.shopRating),
      reviewCount: 0,
      soldCount: nullableNum(row.soldCount),
      skuCount: row.skuCode ? 1 : 0,
      skuCode: row.skuCode ? String(row.skuCode) : null,
      matchStatus: String(row.matchStatus ?? ''),
      fakeSaleWarning: Boolean(row.fakeSaleWarning),
      verdict: row.verdict ? String(row.verdict) : null,
      isOutlier: Boolean(row.isOutlier),
      observedAt: String(row.observedAt ?? ''),
      sourceType: String(row.sourceType ?? 'API'),
      sourceName: String(row.sourceName ?? ''),
      confidence: num(row.confidence, 1),
    };
  });

  const catCounts: Record<string, number> = {};
  for (const r of mapped) {
    catCounts[r.categoryId] = (catCounts[r.categoryId] ?? 0) + 1;
  }
  cachedCollectedItems = mapped;
  cachedCollectedMeta = {
    marketplaceCode: 'ĐA SÀN',
    market: 'vn',
    collectedAt: mapped[0]?.observedAt ?? new Date().toISOString(),
    source: 'PostgreSQL / Crawler API',
    categoryCounts: catCounts,
    total: res.meta?.total ?? mapped.length,
    note: 'Dữ liệu thực đa sàn đã đồng bộ vào hệ thống',
  };

  return {
    data: mapped,
    meta: res.meta ?? defaultMeta(mapped.length, page, pageSize),
  };
}

export type SupersetDashboardSlug =
  | 'erp-profitability'
  | 'erp-competitors'
  | 'erp-pricing-strategy';

export interface SupersetGuestToken {
  slug: SupersetDashboardSlug;
  title: string;
  dashboardId: number;
  embeddedId: string;
  supersetUrl: string;
  token: string;
}

export async function fetchSupersetGuestToken(
  slug: SupersetDashboardSlug,
): Promise<SupersetGuestToken> {
  const res = await apiRequest<SupersetGuestToken>('/bi/superset/guest-token', {
    method: 'POST',
    body: { slug },
  });
  return res.data;
}
