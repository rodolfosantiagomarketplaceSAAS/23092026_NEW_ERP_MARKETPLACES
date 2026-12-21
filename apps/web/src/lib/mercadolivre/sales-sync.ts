/**
 * Serviço de Sincronização de Vendas do Mercado Livre — ESTRITAMENTE READ-ONLY (HTTP GET).
 *
 * GARANTIA DE SEGURANÇA ARQUITETURAL:
 * Nenhuma chamada POST, PUT, PATCH ou DELETE é permitida contra `api.mercadolibre.com`
 * ou `api.mercadopago.com` neste módulo. Toda persistência e conciliação ocorre exclusivamente no Supabase.
 */

import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  markReauthRequired,
  refreshMercadoLivreIntegration,
  type IntegrationScope,
  type MarketplaceAccountInfo,
} from "@/lib/services/marketplaceIntegrations";
import type {
  MlSaleOrderStatus,
  MlSalesSyncSummary,
  ProductCostTemplate,
  SalesAnalysisMode,
} from "@/types/ml-sales";
import { isMissingColumnError } from "./tenant-scope";
import { loadErpWorkspaceData } from "@/lib/erp/erp-repository";
import type { ErpListingLink } from "@/types/erp-products";
import {
  applyPackShippingProration,
  computeLastUpdatedSyncWindows,
  evaluateMlClaimReturnOutcome,
  extractSaleFeeCampaignRebate,
  hasConfirmedPaymentRefund,
  isPaymentFullyRefunded,
  reconcileOrderFinancials,
  resolveMlOrderStatus,
  type ExtractedOrderDraft,
  type MlClaimEvaluationResult,
  type RawChargeDetail,
  type RawFeeDetail,
  type RawMlClaimReturnDetail,
  type RawMlClaimSummary,
  type RawOrderDiscountDetail,
  type RawOrderDiscountItem,
  type RawOrderDiscountsResponse,
  type RawPaymentDetail,
  type RawPaymentSummaryLike,
} from "./financial-reconciliation";

import {
  clampSyncDateRangeToToday,
  extractShipmentDatesAndLogistics,
  isDispatchedShipmentSubstatus,
  isLegacyManualNoonTimestamp,
  isValidIsoTimestamp,
  normalizeManualShippedAtInput,
  normalizeSyncIsoRange,
  SHIPPING_LOOKBACK_DAYS,
  splitIsoRangeIntoMonthlyWindows,
  type RawShipmentDetail,
  type RawShipmentHistoryEntry,
  type RawShipmentStatusHistory,
  type RawShipmentTimelineEvent,
} from "./shipment-extraction";

export {
  applyPackShippingProration,
  clampSyncDateRangeToToday,
  computeLastUpdatedSyncWindows,
  evaluateMlClaimReturnOutcome,
  extractSaleFeeCampaignRebate,
  extractShipmentDatesAndLogistics,
  hasConfirmedPaymentRefund,
  isLegacyManualNoonTimestamp,
  isPaymentFullyRefunded,
  normalizeManualShippedAtInput,
  normalizeSyncIsoRange,
  reconcileOrderFinancials,
  resolveMlOrderStatus,
  SHIPPING_LOOKBACK_DAYS,
  splitIsoRangeIntoMonthlyWindows,
  type ExtractedOrderDraft,
  type MlClaimEvaluationResult,
  type RawChargeDetail,
  type RawFeeDetail,
  type RawMlClaimReturnDetail,
  type RawMlClaimSummary,
  type RawOrderDiscountDetail,
  type RawOrderDiscountItem,
  type RawOrderDiscountsResponse,
  type RawPaymentDetail,
  type RawPaymentSummaryLike,
  type RawShipmentDetail,
  type RawShipmentHistoryEntry,
  type RawShipmentStatusHistory,
  type RawShipmentTimelineEvent,
};

const ML_API_BASE = "https://api.mercadolibre.com";
const MP_API_BASE = "https://api.mercadopago.com";
const MAX_RETRIES = 4;
const PAGE_LIMIT = 50;
const CONCURRENCY = 5;
const MAX_FOLLOWUP_LOCAL_ORDERS = 500;
const EXISTING_LOOKUP_CHUNK_SIZE = 200;

const ALLOWED_READONLY_HOSTS = new Set([
  "api.mercadolibre.com",
  "api.mercadopago.com",
]);

export class MlReadOnlySecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MlReadOnlySecurityError";
  }
}

interface MlGetResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Guardrail central: executa EXCLUSIVAMENTE requisições HTTP GET contra a API do Mercado Livre / Mercado Pago,
 * com tratamento automático de Rate Limit (429), falhas transitórias (5xx) e renovação de access_token (401).
 */
export async function mlReadOnlyGet<T = unknown>(
  url: string,
  account: MarketplaceAccountInfo,
  tokenRef: { current: string },
  extraHeaders?: Record<string, string>
): Promise<MlGetResult<T>> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !ALLOWED_READONLY_HOSTS.has(parsed.hostname)) {
    throw new MlReadOnlySecurityError(
      `Host bloqueado pela política de segurança Read-Only ML: ${parsed.hostname}`
    );
  }

  const requestInit: RequestInit = Object.freeze({
    method: "GET",
    cache: "no-store" as RequestCache,
  });

  if (requestInit.method !== "GET") {
    throw new MlReadOnlySecurityError("Violação crítica: apenas HTTP GET é permitido na API do ML.");
  }

  let refreshedOnce = false;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const res = await fetch(parsed.toString(), {
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${tokenRef.current}`,
        ...(extraHeaders ?? {}),
      },
    });

    if (res.status === 401 && !refreshedOnce) {
      refreshedOnce = true;
      const newToken = await refreshMercadoLivreIntegration(account.id);
      if (newToken) {
        tokenRef.current = newToken;
        continue;
      }
      // Re-verifica antes de marcar `reauth_required` para evitar desconexão falsa sob concorrência
      const fallbackFreshToken = await getActiveMarketplaceToken(
        "mercadolivre",
        undefined,
        account.seller_id
      ).catch(() => null);
      if (fallbackFreshToken && fallbackFreshToken !== tokenRef.current) {
        tokenRef.current = fallbackFreshToken;
        continue;
      }
      await markReauthRequired(account.id, "Sessão expirada durante sincronização de vendas (401).");
      return { ok: false, status: 401, data: null };
    }

    if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
      if (attempt < MAX_RETRIES) {
        const retryAfterHeader = res.headers.get("retry-after");
        const retryAfterSec = retryAfterHeader ? Number.parseFloat(retryAfterHeader) : Number.NaN;
        const waitMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(retryAfterSec * 1000, 15000)
            : Math.min(800 * Math.pow(2, attempt) + Math.floor(Math.random() * 350), 12000);
        await sleep(waitMs);
        continue;
      }
    }

    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }

    const json = (await res.json().catch(() => null)) as T | null;
    return { ok: true, status: res.status, data: json };
  }

  return { ok: false, status: 429, data: null };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (true) {
      const index = cursor++;
      if (index >= items.length) break;
      results[index] = await worker(items[index]);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

interface RawMlOrderSummary {
  id: number;
}

interface RawMlOrderItem {
  item?: {
    id?: string;
    title?: string;
    seller_sku?: string | null;
    seller_custom_field?: string | null;
    variation_id?: number | null;
    variation_attributes?: Array<{
      id?: string;
      name?: string;
      value_id?: string | null;
      value_name?: string | null;
    }>;
  };
  quantity?: number;
  unit_price?: number;
  full_unit_price?: number;
  sale_fee?: number;
}

interface RawMlPaymentSummary {
  id: number | string;
  status?: string;
  status_detail?: string;
  transaction_amount?: number;
  transaction_amount_refunded?: number;
  shipping_cost?: number;
  total_paid_amount?: number;
}

interface RawMlOrderDetail {
  id: number;
  pack_id?: number | null;
  status?: string;
  status_detail?: { code?: string; description?: string } | null;
  cancel_detail?: { code?: string; description?: string } | null;
  date_created?: string;
  date_closed?: string | null;
  last_updated?: string | null;
  total_amount?: number;
  paid_amount?: number;
  tags?: string[];
  mediations?: Array<{ id?: number | string }>;
  shipping?: { id?: number | null };
  order_items?: RawMlOrderItem[];
  payments?: RawMlPaymentSummary[];
  seller?: { id?: number | string };
  buyer?: {
    id?: number;
    nickname?: string;
    first_name?: string;
    last_name?: string;
    billing_info?: {
      doc_type?: string;
      doc_number?: string;
    };
  };
}

interface RawShipmentCosts {
  gross_amount?: number;
  receiver?: {
    cost?: number;
    cost_details?: Array<{
      sender_id?: number | string;
      amount?: number;
    }>;
  };
  senders?: Array<{
    user_id?: number | string;
    cost?: number;
    save?: number;
    discounts?: Array<{ promoted_amount?: number; type?: string }>;
  }>;
}

interface RawShipmentPaymentEntry {
  payment_id?: number | string;
  amount?: number;
  user_id?: number | string;
  status?: string;
}

export interface CachedShipmentFinancials {
  detail: RawShipmentDetail | null;
  sellerCost: number;
  shipmentPayments?: Array<{ paymentId: string; amount: number }>;
  shippedAt?: string | null;
  deliveredAt?: string | null;
  logisticType?: string | null;
}

const claimReasonLabelCache = new Map<string, string>();

export async function fetchMlClaimDetailReadOnly(
  claimId: string | number,
  account: MarketplaceAccountInfo,
  tokenRef: { current: string }
): Promise<RawMlClaimSummary | null> {
  const encoded = encodeURIComponent(String(claimId).trim());
  const candidates = [
    `${ML_API_BASE}/post-purchase/v1/claims/${encoded}`,
    `${MP_API_BASE}/post-purchase/v1/claims/${encoded}`,
    `${ML_API_BASE}/v1/claims/${encoded}`,
  ];

  for (const url of candidates) {
    const res = await mlReadOnlyGet<RawMlClaimSummary>(url, account, tokenRef);
    if (res.ok && res.data && (res.data.id != null || res.data.resource_id != null)) {
      return res.data;
    }
  }
  return null;
}

async function fetchMlClaimReturnDetailReadOnly(
  claimId: string | number,
  account: MarketplaceAccountInfo,
  tokenRef: { current: string }
): Promise<RawMlClaimReturnDetail | null> {
  const encoded = encodeURIComponent(String(claimId).trim());
  const candidates = [
    `${ML_API_BASE}/post-purchase/v2/claims/${encoded}/returns`,
    `${MP_API_BASE}/post-purchase/v2/claims/${encoded}/returns`,
    `${ML_API_BASE}/post-purchase/v1/claims/${encoded}/returns`,
  ];

  for (const url of candidates) {
    const res = await mlReadOnlyGet<RawMlClaimReturnDetail>(url, account, tokenRef);
    if (res.ok && res.data && (res.data.status || res.data.status_money || res.data.money_status)) {
      return res.data;
    }
  }
  return null;
}

async function fetchMlClaimReasonLabelReadOnly(
  reasonId: string,
  account: MarketplaceAccountInfo,
  tokenRef: { current: string }
): Promise<string | null> {
  const clean = reasonId.trim().toUpperCase();
  if (!clean) return null;
  const cached = claimReasonLabelCache.get(clean);
  if (cached) return cached;

  const encoded = encodeURIComponent(clean);
  const candidates = [
    `${ML_API_BASE}/post-purchase/v1/claims/reasons/${encoded}`,
    `${MP_API_BASE}/post-purchase/v1/claims/reasons/${encoded}`,
  ];

  for (const url of candidates) {
    const res = await mlReadOnlyGet<{ detail?: string; name?: string }>(
      url,
      account,
      tokenRef
    );
    const desc = (res.data?.detail || res.data?.name || "").trim();
    if (res.ok && desc) {
      const formatted = `${desc} (${clean})`;
      claimReasonLabelCache.set(clean, formatted);
      return formatted;
    }
  }
  return clean;
}

function claimHasRelatedReturn(claim: RawMlClaimSummary): boolean {
  const t = (claim.type || "").trim().toLowerCase();
  if (t === "returns" || t === "return") return true;
  if (!Array.isArray(claim.related_entities)) return false;
  return claim.related_entities.some((ent) => {
    if (typeof ent === "string") {
      return ent.trim().toLowerCase().includes("return");
    }
    const kind = String(ent?.entity || ent?.type || "").trim().toLowerCase();
    return kind.includes("return");
  });
}

async function resolveOrderPostPurchaseClaims(params: {
  order: RawMlOrderDetail;
  hadEnteredTransit: boolean;
  account: MarketplaceAccountInfo;
  tokenRef: { current: string };
}): Promise<MlClaimEvaluationResult | null> {
  const { order, hadEnteredTransit, account, tokenRef } = params;
  const mediations = Array.isArray(order.mediations) ? order.mediations : [];
  if (mediations.length === 0) return null;

  const claimIds = Array.from(
    new Set(
      mediations
        .map((m) => (m?.id != null ? String(m.id).trim() : ""))
        .filter((id) => /^\d+$/.test(id))
    )
  ).slice(0, 3);

  if (claimIds.length === 0) return null;

  let fallbackEvaluation: MlClaimEvaluationResult | null = null;

  for (const claimId of claimIds) {
    const claim = await fetchMlClaimDetailReadOnly(claimId, account, tokenRef);
    if (!claim) continue;

    const shouldCheckReturns =
      claimHasRelatedReturn(claim) ||
      hadEnteredTransit ||
      (claim.status || "").toLowerCase() === "opened" ||
      (claim.status || "").toLowerCase() === "closed";

    const [claimReturn, reasonLabel] = await Promise.all([
      shouldCheckReturns
        ? fetchMlClaimReturnDetailReadOnly(claimId, account, tokenRef)
        : Promise.resolve(null),
      claim.reason_id
        ? fetchMlClaimReasonLabelReadOnly(String(claim.reason_id), account, tokenRef)
        : Promise.resolve(null),
    ]);

    const evaluated = evaluateMlClaimReturnOutcome({
      claim,
      claimReturn,
      reasonLabel,
      hadEnteredTransit,
    });

    if (evaluated.outcome === "returned" || evaluated.outcome === "cancelled") {
      return evaluated;
    }
    if (evaluated.reason && !fallbackEvaluation) {
      fallbackEvaluation = evaluated;
    }
  }

  return fallbackEvaluation;
}

function detectDocumentInfo(
  docType?: string | null,
  docNumber?: string | null
): { document: string | null; isBusiness: boolean } {
  if (!docNumber) return { document: null, isBusiness: false };
  const cleanDigits = docNumber.replace(/\D/g, "");
  if (!cleanDigits) return { document: docNumber.trim(), isBusiness: false };

  const normalizedType = (docType || "").toUpperCase();
  const isCnpj = normalizedType === "CNPJ" || cleanDigits.length === 14;
  return {
    document: cleanDigits,
    isBusiness: isCnpj,
  };
}

/**
 * Busca todos os IDs de pedidos do período usando paginação segura em GET /orders/search,
 * fatiando automaticamente intervalos longos (ex: Ano completo ou Todas as Vendas) em janelas mensais
 * para máxima precisão e sem esbarrar no limite de offset profundo da API do Mercado Livre.
 */
async function fetchOrderIdsInPeriod(
  account: MarketplaceAccountInfo,
  tokenRef: { current: string },
  isoStart: string,
  isoEnd: string,
  maxOrders = 3000
): Promise<number[]> {
  const uniqueIds = new Set<number>();
  const windows = splitIsoRangeIntoMonthlyWindows(isoStart, isoEnd);

  for (const win of windows) {
    let offset = 0;
    while (uniqueIds.size < maxOrders && offset < 9500) {
      const searchUrl = new URL(`${ML_API_BASE}/orders/search`);
      searchUrl.searchParams.set("seller", account.seller_id);
      searchUrl.searchParams.set("order.date_created.from", win.isoStart);
      searchUrl.searchParams.set("order.date_created.to", win.isoEnd);
      searchUrl.searchParams.set("sort", "date_desc");
      searchUrl.searchParams.set("limit", String(PAGE_LIMIT));
      searchUrl.searchParams.set("offset", String(offset));

      const res = await mlReadOnlyGet<{
        results?: RawMlOrderSummary[];
        paging?: { total?: number; limit?: number; offset?: number };
      }>(searchUrl.toString(), account, tokenRef);

      if (!res.ok || !res.data) break;

      const results = Array.isArray(res.data.results) ? res.data.results : [];
      if (results.length === 0) break;

      for (const item of results) {
        if (item && typeof item.id === "number") {
          uniqueIds.add(item.id);
        }
      }

      const total = res.data.paging?.total ?? results.length;
      offset += PAGE_LIMIT;
      if (offset >= total || results.length < PAGE_LIMIT) break;
    }

    if (uniqueIds.size >= maxOrders) break;
  }

  return Array.from(uniqueIds);
}

/**
 * Opção 3A (Padrão Bling/Tiny): busca IDs de pedidos ATUALIZADOS (`order.date_last_updated`)
 * na janela recente de 15 dias + período selecionado (até 45 dias), capturando imediatamente
 * devoluções/estornos ocorridos hoje sobre vendas compradas há semanas (ex: Compra Garantida 30 dias).
 */
async function fetchUpdatedOrderIdsInWindows(
  account: MarketplaceAccountInfo,
  tokenRef: { current: string },
  isoStart: string,
  isoEnd: string,
  maxOrders = 1000
): Promise<number[]> {
  const uniqueIds = new Set<number>();
  const rawWindows = computeLastUpdatedSyncWindows({ isoStart, isoEnd });

  for (const rawWin of rawWindows) {
    const monthlyWindows = splitIsoRangeIntoMonthlyWindows(rawWin.isoStart, rawWin.isoEnd);
    for (const win of monthlyWindows) {
      let offset = 0;
      while (uniqueIds.size < maxOrders && offset < 3000) {
        const searchUrl = new URL(`${ML_API_BASE}/orders/search`);
        searchUrl.searchParams.set("seller", account.seller_id);
        searchUrl.searchParams.set("order.date_last_updated.from", win.isoStart);
        searchUrl.searchParams.set("order.date_last_updated.to", win.isoEnd);
        searchUrl.searchParams.set("sort", "date_desc");
        searchUrl.searchParams.set("limit", String(PAGE_LIMIT));
        searchUrl.searchParams.set("offset", String(offset));

        const res = await mlReadOnlyGet<{
          results?: RawMlOrderSummary[];
          paging?: { total?: number; limit?: number; offset?: number };
        }>(searchUrl.toString(), account, tokenRef);

        if (!res.ok || !res.data) break;

        const results = Array.isArray(res.data.results) ? res.data.results : [];
        if (results.length === 0) break;

        for (const item of results) {
          if (item && typeof item.id === "number") {
            uniqueIds.add(item.id);
          }
        }

        const total = res.data.paging?.total ?? results.length;
        offset += PAGE_LIMIT;
        if (offset >= total || results.length < PAGE_LIMIT) break;
      }
      if (uniqueIds.size >= maxOrders) break;
    }
    if (uniqueIds.size >= maxOrders) break;
  }

  return Array.from(uniqueIds);
}

/**
 * Varredura complementar ultra-leve (`1 GET` por loja) nas últimas 50 reclamações/devoluções
 * do vendedor (`GET /post-purchase/v1/claims/search`). Caso algum pedido de 30–60 dias atrás tenha
 * sofrido devolução no Pós-Venda sem atualizar `order.date_last_updated`, resolve seu `ml_order_id`
 * local (ignorando pedidos que já constam como `returned` ou `cancelled` no Supabase).
 */
async function fetchRecentClaimAffectedOrderIds(params: {
  scope: IntegrationScope;
  account: MarketplaceAccountInfo;
  tokenRef: { current: string };
}): Promise<number[]> {
  const { scope, account, tokenRef } = params;
  const sellerId = encodeURIComponent(account.seller_id);
  const candidateUrls = [
    `${ML_API_BASE}/post-purchase/v1/claims/search?players.user_id=${sellerId}&players.role=seller&sort=last_updated:desc&limit=50`,
    `${MP_API_BASE}/post-purchase/v1/claims/search?players.user_id=${sellerId}&players.role=seller&sort=last_updated:desc&limit=50`,
    `${ML_API_BASE}/post-purchase/v1/claims/search?player_user_id=${sellerId}&player_role=respondent&sort=last_updated:desc&limit=50`,
  ];

  let claimRows: RawMlClaimSummary[] = [];
  for (const url of candidateUrls) {
    const res = await mlReadOnlyGet<{
      data?: RawMlClaimSummary[];
      results?: RawMlClaimSummary[];
    }>(url, account, tokenRef);
    const list = Array.isArray(res.data?.data)
      ? res.data!.data!
      : Array.isArray(res.data?.results)
      ? res.data!.results!
      : [];
    if (res.ok && list.length > 0) {
      claimRows = list;
      break;
    }
    if (res.ok && (Array.isArray(res.data?.data) || Array.isArray(res.data?.results))) {
      break;
    }
  }

  if (claimRows.length === 0) return [];

  const directOrderCandidates = new Set<number>();
  const packCandidates = new Set<number>();
  const shipmentCandidates = new Set<number>();

  for (const cl of claimRows) {
    const resType = (cl.resource || "").trim().toLowerCase();
    const resId = Number(cl.resource_id);
    if (Number.isSafeInteger(resId) && resId > 0) {
      if (resType === "order") directOrderCandidates.add(resId);
      else if (resType === "pack") packCandidates.add(resId);
      else if (resType === "shipment") shipmentCandidates.add(resId);
      else directOrderCandidates.add(resId);
    }

    if (Array.isArray(cl.related_entities)) {
      for (const ent of cl.related_entities) {
        if (!ent || typeof ent === "string") continue;
        const kind = String(ent.entity || ent.type || "").trim().toLowerCase();
        const eid = Number(ent.id);
        if (!Number.isSafeInteger(eid) || eid <= 0) continue;
        if (kind === "order") directOrderCandidates.add(eid);
        else if (kind === "pack") packCandidates.add(eid);
        else if (kind === "shipment") shipmentCandidates.add(eid);
      }
    }
  }

  const admin = createSupabaseAdminClient();
  const applyTenant = <T extends { eq: Function; is: Function }>(q: T): T =>
    scope.organizationId
      ? q.eq("organization_id", scope.organizationId)
      : q.is("organization_id", null).eq("user_id", scope.userId);

  const ordersToRecheck = new Set<number>();

  const [byOrderRes, byPackRes, byShipRes] = await Promise.all([
    directOrderCandidates.size > 0
      ? applyTenant(
          admin
            .from("ml_sales_orders")
            .select("ml_order_id, status")
            .eq("ml_seller_id", account.seller_id)
            .in("ml_order_id", Array.from(directOrderCandidates))
        )
      : Promise.resolve({ data: [] }),
    packCandidates.size > 0
      ? applyTenant(
          admin
            .from("ml_sales_orders")
            .select("ml_order_id, status")
            .eq("ml_seller_id", account.seller_id)
            .in("ml_pack_id", Array.from(packCandidates))
        )
      : Promise.resolve({ data: [] }),
    shipmentCandidates.size > 0
      ? applyTenant(
          admin
            .from("ml_sales_orders")
            .select("ml_order_id, status")
            .eq("ml_seller_id", account.seller_id)
            .in("ml_shipment_id", Array.from(shipmentCandidates))
        )
      : Promise.resolve({ data: [] }),
  ]);

  for (const row of [
    ...((byOrderRes.data ?? []) as Array<{ ml_order_id?: number; status?: string }>),
    ...((byPackRes.data ?? []) as Array<{ ml_order_id?: number; status?: string }>),
    ...((byShipRes.data ?? []) as Array<{ ml_order_id?: number; status?: string }>),
  ]) {
    const id = Number(row.ml_order_id);
    const st = String(row.status || "");
    if (
      Number.isSafeInteger(id) &&
      id > 0 &&
      st !== "returned" &&
      st !== "cancelled"
    ) {
      ordersToRecheck.add(id);
    }
  }

  return Array.from(ordersToRecheck);
}

/**
 * Busca no Supabase local os pedidos desta conta ML que:
 * 1) Ainda estão com `status = 'paid'` (aguardando envio — podem ter sido despachados hoje mesmo comprados há semanas);
 * 2) Já estão `shipped`, `delivered` ou `returned`, mas ainda estão com `shipped_at IS NULL` (backfill automático);
 * 3) Quando `reconcileShippingDates` ou `analysisMode === "shipping_date"`, pedidos não manuais com `api_shipped_at IS NULL`
 *    ou cujo `shipped_at` cai perto do intervalo consultado (para corrigir datas antigas de saída do Hub pelo `dropped_off` real).
 */
async function fetchFollowUpLocalOrderIds(params: {
  scope: IntegrationScope;
  sellerId: string;
  isoStart?: string;
  isoEnd?: string;
  analysisMode?: SalesAnalysisMode;
  reconcileShippingDates?: boolean;
}): Promise<number[]> {
  const {
    scope,
    sellerId,
    isoStart,
    isoEnd,
    analysisMode = "order_date",
    reconcileShippingDates = false,
  } = params;
  const admin = createSupabaseAdminClient();
  const ids = new Set<number>();

  const applyTenant = <T extends { eq: Function; is: Function }>(q: T): T =>
    scope.organizationId
      ? q.eq("organization_id", scope.organizationId)
      : q.is("organization_id", null).eq("user_id", scope.userId);

  // 1. Pedidos pagos aguardando envio
  const paidRes = await applyTenant(
    admin
      .from("ml_sales_orders")
      .select("ml_order_id")
      .eq("ml_seller_id", sellerId)
      .eq("status", "paid")
      .order("order_date", { ascending: false })
      .limit(MAX_FOLLOWUP_LOCAL_ORDERS)
  );

  for (const row of (paidRes.data ?? []) as Array<{ ml_order_id?: number }>) {
    const n = Number(row.ml_order_id);
    if (Number.isSafeInteger(n) && n > 0) ids.add(n);
  }

  // 2. Backfill automático de pedidos já enviados/entregues/devolvidos ainda sem shipped_at gravado
  const backfillRes = await applyTenant(
    admin
      .from("ml_sales_orders")
      .select("ml_order_id")
      .eq("ml_seller_id", sellerId)
      .in("status", ["shipped", "delivered", "returned"])
      .is("shipped_at", null)
      .order("order_date", { ascending: false })
      .limit(MAX_FOLLOWUP_LOCAL_ORDERS)
  );

  if (!backfillRes.error) {
    for (const row of (backfillRes.data ?? []) as Array<{ ml_order_id?: number }>) {
      const n = Number(row.ml_order_id);
      if (Number.isSafeInteger(n) && n > 0) ids.add(n);
    }
  }

  // 3. Reconciliação de pedidos não-manuais que ainda não possuem api_shipped_at ou estão na janela de envio
  if (reconcileShippingDates || analysisMode === "shipping_date") {
    const missingApiMirrorRes = await applyTenant(
      admin
        .from("ml_sales_orders")
        .select("ml_order_id")
        .eq("ml_seller_id", sellerId)
        .eq("shipped_at_manual", false)
        .in("status", ["shipped", "delivered", "returned"])
        .is("api_shipped_at", null)
        .order("order_date", { ascending: false })
        .limit(MAX_FOLLOWUP_LOCAL_ORDERS)
    );

    if (!missingApiMirrorRes.error) {
      for (const row of (missingApiMirrorRes.data ?? []) as Array<{ ml_order_id?: number }>) {
        const n = Number(row.ml_order_id);
        if (Number.isSafeInteger(n) && n > 0) ids.add(n);
      }
    }

    if (isoStart && isoEnd) {
      const startMs = Date.parse(isoStart);
      const endMs = Date.parse(isoEnd);
      if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
        const paddedStart = new Date(startMs - 5 * 24 * 60 * 60 * 1000).toISOString();
        const paddedEnd = new Date(endMs + 5 * 24 * 60 * 60 * 1000).toISOString();
        const inWindowRes = await applyTenant(
          admin
            .from("ml_sales_orders")
            .select("ml_order_id")
            .eq("ml_seller_id", sellerId)
            .eq("shipped_at_manual", false)
            .gte("shipped_at", paddedStart)
            .lte("shipped_at", paddedEnd)
            .order("shipped_at", { ascending: false })
            .limit(MAX_FOLLOWUP_LOCAL_ORDERS)
        );

        if (!inWindowRes.error) {
          for (const row of (inWindowRes.data ?? []) as Array<{ ml_order_id?: number }>) {
            const n = Number(row.ml_order_id);
            if (Number.isSafeInteger(n) && n > 0) ids.add(n);
          }
        }
      }
    }
  }

  return Array.from(ids);
}

/**
 * Busca detalhes de pagamento (GET /v1/payments/{id} com fallback para GET /collections/{id}).
 */
async function fetchPaymentDetail(
  paymentId: number | string,
  account: MarketplaceAccountInfo,
  tokenRef: { current: string }
): Promise<RawPaymentDetail | null> {
  // 1. Prioriza v1/payments para obter charges_details granulares (razão contábil oficial MP)
  const mpRes = await mlReadOnlyGet<RawPaymentDetail>(
    `${MP_API_BASE}/v1/payments/${encodeURIComponent(String(paymentId))}`,
    account,
    tokenRef
  );
  if (mpRes.ok && mpRes.data) {
    return mpRes.data;
  }

  // 2. Fallback para GET /collections/{payment_id} em api.mercadolibre.com
  const colRes = await mlReadOnlyGet<RawPaymentDetail>(
    `${ML_API_BASE}/collections/${encodeURIComponent(String(paymentId))}`,
    account,
    tokenRef
  );
  if (colRes.ok && colRes.data) {
    return colRes.data;
  }

  return null;
}

/**
 * Busca miniaturas e permalinks em lote via GET /items?ids=... (máx 20 por chamada).
 */
export async function fetchItemThumbnailsMap(
  mlbIds: string[],
  account: MarketplaceAccountInfo,
  tokenRef: { current: string }
): Promise<Map<string, { thumbnail: string | null; permalink: string | null }>> {
  const result = new Map<string, { thumbnail: string | null; permalink: string | null }>();
  if (mlbIds.length === 0) return result;

  // Primeiro reaproveita miniaturas já salvas localmente em my_listings
  const admin = createSupabaseAdminClient();
  const { data: localListings } = await admin
    .from("my_listings")
    .select("external_id, thumbnail_url, permalink")
    .in("external_id", mlbIds);

  for (const row of localListings ?? []) {
    if (row.external_id && row.thumbnail_url) {
      result.set(String(row.external_id).toUpperCase(), {
        thumbnail: String(row.thumbnail_url).replace(/^http:\/\//i, "https://"),
        permalink: row.permalink ?? null,
      });
    }
  }

  const missingIds = mlbIds.filter((id) => !result.has(id));
  for (let i = 0; i < missingIds.length; i += 20) {
    const batch = missingIds.slice(i, i + 20);
    const url = `${ML_API_BASE}/items?ids=${batch.join(",")}&attributes=id,thumbnail,secure_thumbnail,pictures,permalink`;
    const res = await mlReadOnlyGet<
      Array<{
        code?: number;
        body?: {
          id?: string;
          thumbnail?: string;
          secure_thumbnail?: string;
          pictures?: Array<{ secure_url?: string; url?: string }>;
          permalink?: string;
        };
      }>
    >(url, account, tokenRef);

    if (res.ok && Array.isArray(res.data)) {
      for (const entry of res.data) {
        if (entry?.code === 200 && entry.body?.id) {
          const firstPic = entry.body.pictures?.[0]?.secure_url || entry.body.pictures?.[0]?.url;
          const rawThumb = firstPic || entry.body.secure_thumbnail || entry.body.thumbnail || "";
          const thumb = rawThumb
            .replace(/^http:\/\//i, "https://")
            .replace(/-I\.(jpg|jpeg|webp|png)$/i, "-O.$1");
          result.set(entry.body.id.toUpperCase(), {
            thumbnail: thumb || null,
            permalink: entry.body.permalink || null,
          });
        }
      }
    }
  }

  return result;
}

const PRE_DISPATCH_READY_SUBSTATUSES = new Set([
  "printed",
  "ready_to_print",
  "invoice_pending",
  "waiting_for_carrier_authorization",
  "authorized_by_carrier",
  "waiting_for_label_generation",
  "shipment_paid",
  "buffered",
  "delayed",
  "handling_delayed",
  "regenerating",
]);

function hasShipmentEnteredTransit(
  shipment: RawShipmentDetail | null,
  order: RawMlOrderDetail
): boolean {
  const st = (shipment?.status || "").toLowerCase();
  const sub = (shipment?.substatus || "").trim().toLowerCase();
  if (st === "shipped" || st === "delivered" || st === "not_delivered") {
    return true;
  }
  if (isDispatchedShipmentSubstatus(sub)) {
    return true;
  }
  // Em `ready_to_ship`, se o substatus vier vazio ou desconhecido (não sendo apenas etiqueta gerada/impressa),
  // consultamos `/history` para não perder `dropped_off` / `picked_up` omitidos no resumo `x-format-new`.
  if (st === "ready_to_ship" && sub && !PRE_DISPATCH_READY_SUBSTATUSES.has(sub)) {
    return true;
  }
  // Pedidos devolvidos/cancelados pós-envio podem ter `shipment.status = "cancelled"`, mas possuem tracking/mediação
  if (
    st === "cancelled" &&
    (Boolean(shipment?.tracking_number) ||
      (Array.isArray(order.mediations) && order.mediations.length > 0))
  ) {
    return true;
  }
  const tags = Array.isArray(order.tags) ? order.tags : [];
  return (
    tags.includes("delivered") ||
    tags.includes("shipped") ||
    tags.includes("not_delivered")
  );
}

/**
 * Sincroniza um único pedido completo (Order + Payments + Shipment + Timestamp Real de Envio + Coparticipação Frete + Billing Info) via GET.
 */
export async function extractSingleOrder(
  orderId: number,
  account: MarketplaceAccountInfo,
  tokenRef: { current: string },
  shipmentCache: Map<number, CachedShipmentFinancials>
): Promise<ExtractedOrderDraft | null> {
  const orderRes = await mlReadOnlyGet<RawMlOrderDetail>(
    `${ML_API_BASE}/orders/${orderId}`,
    account,
    tokenRef
  );
  if (!orderRes.ok || !orderRes.data) return null;

  const order = orderRes.data;
  if (
    order.seller?.id != null &&
    String(order.seller.id) !== String(account.seller_id)
  ) {
    return null;
  }
  const items = Array.isArray(order.order_items) ? order.order_items : [];
  const firstItem = items[0]?.item;

  const mlbId = (firstItem?.id || "MLB000000000").toUpperCase();
  const sku = firstItem?.seller_sku || firstItem?.seller_custom_field || null;
  const totalQty = Math.max(
    1,
    items.reduce((sum, oi) => sum + Number(oi.quantity || 1), 0)
  );

  let baseTitle = firstItem?.title || `Pedido #${order.id}`;
  if (Array.isArray(firstItem?.variation_attributes) && firstItem.variation_attributes.length > 0) {
    const missingVars = firstItem.variation_attributes
      .filter((va) => va?.value_name && !baseTitle.toLowerCase().includes(va.value_name.toLowerCase()))
      .map((va) => (va?.name ? `${va.name}: ${va.value_name}` : va?.value_name))
      .filter(Boolean);
    if (missingVars.length > 0) {
      baseTitle = `${baseTitle} (${missingVars.join(" · ")})`;
    }
  }
  const productTitle =
    items.length > 1 ? `${baseTitle} (+${items.length - 1} item)` : baseTitle;

  const grossSaleAmount = round2(
    items.length > 0
      ? items.reduce(
          (sum, oi) => sum + Number(oi.unit_price || 0) * Number(oi.quantity || 1),
          0
        )
      : Number(order.total_amount || 0)
  );

  const orderItemsSaleFeeTotal = round2(
    items.reduce(
      (sum, oi) => sum + Number(oi.sale_fee || 0) * Number(oi.quantity || 1),
      0
    )
  );

  // Busca pagamentos detalhados e eventuais descontos/subsídios de campanha (`order_has_discount`) em paralelo
  const orderTags = Array.isArray(order.tags) ? order.tags : [];
  const rawPaymentSummaries = Array.isArray(order.payments) ? order.payments : [];
  const paymentPromises = rawPaymentSummaries
    .filter((ps) => ps?.id != null)
    .map((ps) => fetchPaymentDetail(ps.id, account, tokenRef));
  const discountsPromise = orderTags.includes("order_has_discount")
    ? mlReadOnlyGet<RawOrderDiscountsResponse>(
        `${ML_API_BASE}/orders/${orderId}/discounts`,
        account,
        tokenRef
      )
    : Promise.resolve({ ok: false, status: 0, data: null });

  const [resolvedPayments, discountsRes] = await Promise.all([
    Promise.all(paymentPromises),
    discountsPromise,
  ]);
  const paymentDetails = resolvedPayments.filter(
    (p): p is RawPaymentDetail => p !== null
  );
  const saleFeeCampaignRebate = extractSaleFeeCampaignRebate(discountsRes.data);

  const orderPaymentIdSet = new Set(
    rawPaymentSummaries
      .filter((ps) => ps?.id != null)
      .map((ps) => String(ps.id))
  );

  // Busca envio, data real de postagem (status_history.date_shipped), custo do vendedor e pagamentos separados de frete
  const shipmentId = order.shipping?.id ?? null;
  let shipmentDetail: RawShipmentDetail | null = null;
  let shipmentSellerCost = 0;
  let shipmentPaymentsList: Array<{ paymentId: string; amount: number }> = [];
  let shippedAt: string | null = null;
  let deliveredAt: string | null = null;
  let logisticType: string | null = null;

  if (shipmentId) {
    const cached = shipmentCache.get(shipmentId);
    if (cached) {
      shipmentDetail = cached.detail;
      shipmentSellerCost = cached.sellerCost;
      shipmentPaymentsList = cached.shipmentPayments ?? [];
      shippedAt = cached.shippedAt ?? null;
      deliveredAt = cached.deliveredAt ?? null;
      logisticType = cached.logisticType ?? null;
    } else {
      const [shipRes, costsRes] = await Promise.all([
        mlReadOnlyGet<RawShipmentDetail>(
          `${ML_API_BASE}/shipments/${shipmentId}`,
          account,
          tokenRef,
          { "x-format-new": "true" }
        ),
        mlReadOnlyGet<RawShipmentCosts>(
          `${ML_API_BASE}/shipments/${shipmentId}/costs`,
          account,
          tokenRef,
          { "x-format-new": "true" }
        ),
      ]);

      shipmentDetail = shipRes.data ?? null;

      // Extração em cascata da data real de envio (`dropped_off`/`picked_up` em `/history` + `substatus_history` + `status_history.date_shipped`):
      // O header obrigatório `x-format-new: true` remove `status_history` e `substatus_history` do payload principal `/shipments/{id}`,
      // modularizando o histórico em `/shipments/{id}/history` (ou `/marketplace/shipments/{id}/history`).
      let classicShipmentDetail: RawShipmentDetail | null = null;
      let historyEntries: RawShipmentHistoryEntry[] | null = null;
      let timelineEvents: RawShipmentTimelineEvent[] | null = null;
      let leadTimeDeadline: string | null = null;

      const enteredTransit = hasShipmentEnteredTransit(shipmentDetail, order);
      if (enteredTransit) {
        const [historyNewRes, classicRes] = await Promise.all([
          mlReadOnlyGet<RawShipmentHistoryEntry[]>(
            `${ML_API_BASE}/shipments/${shipmentId}/history`,
            account,
            tokenRef,
            { "x-format-new": "true" }
          ),
          !Array.isArray(shipmentDetail?.substatus_history)
            ? mlReadOnlyGet<RawShipmentDetail>(
                `${ML_API_BASE}/shipments/${shipmentId}`,
                account,
                tokenRef
              )
            : Promise.resolve({ ok: false, status: 0, data: null }),
        ]);

        if (historyNewRes.ok && Array.isArray(historyNewRes.data)) {
          historyEntries = historyNewRes.data;
        }
        classicShipmentDetail = classicRes.data ?? null;

        let preliminary = extractShipmentDatesAndLogistics({
          modernDetail: shipmentDetail,
          classicDetail: classicShipmentDetail,
          historyEntries,
        });

        if (!isValidIsoTimestamp(preliminary.shippedAt)) {
          const [mktHistoryRes, timelineRes] = await Promise.all([
            !historyEntries || historyEntries.length === 0
              ? mlReadOnlyGet<RawShipmentHistoryEntry[]>(
                  `${ML_API_BASE}/marketplace/shipments/${shipmentId}/history`,
                  account,
                  tokenRef,
                  { "x-format-new": "true" }
                )
              : Promise.resolve({ ok: false, status: 0, data: null }),
            mlReadOnlyGet<{
              timeline?: RawShipmentTimelineEvent[];
            }>(
              `${ML_API_BASE}/shipments/${shipmentId}/tracking/timeline`,
              account,
              tokenRef,
              { "x-format-new": "true" }
            ),
          ]);

          if (mktHistoryRes.ok && Array.isArray(mktHistoryRes.data)) {
            historyEntries = mktHistoryRes.data;
          }
          if (timelineRes.ok && Array.isArray(timelineRes.data?.timeline)) {
            timelineEvents = timelineRes.data.timeline;
          }

          preliminary = extractShipmentDatesAndLogistics({
            modernDetail: shipmentDetail,
            classicDetail: classicShipmentDetail,
            historyEntries,
            timelineEvents,
          });
        }
      } else if (
        !shipmentDetail?.shipping_option?.estimated_handling_limit?.date &&
        !shipmentDetail?.lead_time?.estimated_handling_limit?.date &&
        !shipmentDetail?.lead_time?.buffering?.date
      ) {
        const leadRes = await mlReadOnlyGet<{
          estimated_handling_limit?: { date?: string | null };
          buffering?: { date?: string | null };
          estimated_schedule_limit?: { date?: string | null };
        }>(
          `${ML_API_BASE}/shipments/${shipmentId}/lead_time`,
          account,
          tokenRef,
          { "x-format-new": "true" }
        );
        if (leadRes.ok && leadRes.data) {
          leadTimeDeadline =
            leadRes.data.estimated_handling_limit?.date ||
            leadRes.data.buffering?.date ||
            leadRes.data.estimated_schedule_limit?.date ||
            null;
        }
      }

      const extractedLogistics = extractShipmentDatesAndLogistics({
        modernDetail: shipmentDetail,
        classicDetail: classicShipmentDetail,
        historyEntries,
        timelineEvents,
      });

      shippedAt = extractedLogistics.shippedAt;
      deliveredAt = extractedLogistics.deliveredAt;
      logisticType = extractedLogistics.logisticType;

      if (leadTimeDeadline && shipmentDetail) {
        shipmentDetail = {
          ...shipmentDetail,
          lead_time: {
            ...(shipmentDetail.lead_time ?? {}),
            estimated_handling_limit: { date: leadTimeDeadline },
          },
        };
      }

      if (costsRes.ok && costsRes.data) {
        const senders = Array.isArray(costsRes.data.senders)
          ? costsRes.data.senders
          : [];
        const matchedSender =
          senders.find((s) => String(s?.user_id ?? "") === String(account.seller_id)) ??
          (senders.length === 1 && senders[0]?.user_id == null ? senders[0] : undefined);

        if (matchedSender) {
          shipmentSellerCost = round2(Number(matchedSender.cost || 0));
        }

        const receiverCost = round2(Number(costsRes.data.receiver?.cost || 0));
        if (receiverCost > 0) {
          const shipPayRes = await mlReadOnlyGet<RawShipmentPaymentEntry[]>(
            `${ML_API_BASE}/shipments/${shipmentId}/payments`,
            account,
            tokenRef,
            { "x-format-new": "true" }
          );

          if (shipPayRes.ok && Array.isArray(shipPayRes.data)) {
            shipmentPaymentsList = shipPayRes.data
              .filter(
                (sp) =>
                  sp?.payment_id != null &&
                  (sp.status === "approved" ||
                    sp.status === "accredited" ||
                    sp.status === "pending" ||
                    sp.status === "in_process") &&
                  (!sp.user_id || String(sp.user_id) === String(account.seller_id))
              )
              .map((sp) => ({
                paymentId: String(sp.payment_id),
                amount: round2(Number(sp.amount || 0)),
              }));
          }
        }
      } else {
        shipmentSellerCost = round2(
          Number(
            shipmentDetail?.lead_time?.list_cost ??
              shipmentDetail?.shipping_option?.list_cost ??
              0
          )
        );
      }

      shipmentCache.set(shipmentId, {
        detail: shipmentDetail,
        sellerCost: shipmentSellerCost,
        shipmentPayments: shipmentPaymentsList,
        shippedAt,
        deliveredAt,
        logisticType,
      });
    }
  }

  if (!shipmentId && !shippedAt) {
    const orderTags = Array.isArray(order.tags) ? order.tags : [];
    if (orderTags.includes("delivered") || orderTags.includes("shipped")) {
      const orderFallbackDate = order.date_closed || order.last_updated || null;
      if (isValidIsoTimestamp(orderFallbackDate)) {
        shippedAt = orderFallbackDate;
        if (orderTags.includes("delivered") && !deliveredAt) {
          deliveredAt = orderFallbackDate;
        }
      }
    }
  }

  // Soma APENAS pagamentos de frete separados que NÃO sejam o próprio order.payments[0]
  const shipmentBuyerCredit = round2(
    shipmentPaymentsList
      .filter((sp) => !orderPaymentIdSet.has(sp.paymentId))
      .reduce((acc, sp) => acc + sp.amount, 0)
  );

  const shippingDeadline =
    shipmentDetail?.shipping_option?.estimated_handling_limit?.date ||
    shipmentDetail?.lead_time?.estimated_handling_limit?.date ||
    shipmentDetail?.lead_time?.buffering?.date ||
    shipmentDetail?.lead_time?.estimated_schedule_limit?.date ||
    null;

  // Dados do comprador + CPF/CNPJ (Tag Negócio)
  const buyerFullName = [order.buyer?.first_name, order.buyer?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  const buyerName = buyerFullName || order.buyer?.nickname || "Comprador Mercado Livre";

  let docInfo = detectDocumentInfo(
    order.buyer?.billing_info?.doc_type,
    order.buyer?.billing_info?.doc_number
  );

  if (!docInfo.document) {
    const billingRes = await mlReadOnlyGet<{
      billing_info?: {
        doc_type?: string;
        doc_number?: string;
        additional_info?: Array<{ type?: string; value?: string }>;
      };
      buyer?: {
        billing_info?: {
          identification?: { type?: string; number?: string };
          doc_type?: string;
          doc_number?: string;
        };
      };
    }>(`${ML_API_BASE}/orders/${orderId}/billing_info`, account, tokenRef);

    if (billingRes.ok && billingRes.data) {
      const b = billingRes.data;
      const docType =
        b.buyer?.billing_info?.identification?.type ||
        b.buyer?.billing_info?.doc_type ||
        b.billing_info?.doc_type ||
        null;
      const docNumber =
        b.buyer?.billing_info?.identification?.number ||
        b.buyer?.billing_info?.doc_number ||
        b.billing_info?.doc_number ||
        null;
      docInfo = detectDocumentInfo(docType, docNumber);
    }
  }

  const hadEnteredTransitForClaims =
    hasShipmentEnteredTransit(shipmentDetail, order) || Boolean(shippedAt);

  const claimOutcome = await resolveOrderPostPurchaseClaims({
    order,
    hadEnteredTransit: hadEnteredTransitForClaims,
    account,
    tokenRef,
  });

  const { status, cancellationReason } = resolveMlOrderStatus({
    orderStatus: order.status,
    orderTags,
    cancelDetail: order.cancel_detail,
    detailedPayments: paymentDetails,
    summaryPayments: rawPaymentSummaries,
    shipment: shipmentDetail,
    shippedAt,
    claimOutcome,
  });

  const financials = reconcileOrderFinancials({
    grossSaleAmount,
    orderItemsSaleFeeTotal,
    payments: paymentDetails,
    shipmentSellerCost,
    shipmentBuyerCreditToSeller: shipmentBuyerCredit,
    saleFeeCampaignRebate,
  });

  const isLossWithoutDetailedPayments =
    (status === "cancelled" || status === "returned") && paymentDetails.length === 0;

  return {
    ml_order_id: order.id,
    ml_pack_id: order.pack_id ?? null,
    ml_shipment_id: shipmentId,
    ml_seller_id: account.seller_id,
    store_name: account.account_name || `ML ${account.seller_id}`,
    order_date: order.date_created || new Date().toISOString(),
    shipping_deadline: shippingDeadline,
    shipped_at: shippedAt,
    delivered_at: deliveredAt,
    logistic_type: logisticType,
    status,
    cancellation_reason: cancellationReason,
    mlb_id: mlbId,
    sku,
    product_title: productTitle,
    product_thumbnail: null,
    permalink: null,
    quantity: totalQty,
    buyer_name: buyerName,
    buyer_document: docInfo.document,
    is_business_buyer: docInfo.isBusiness,
    gross_sale_amount: grossSaleAmount,
    ml_commission_pct: isLossWithoutDetailedPayments ? 0 : financials.mlCommissionPct,
    ml_commission_amount: isLossWithoutDetailedPayments ? 0 : financials.mlCommissionAmount,
    ml_shipping_cost: isLossWithoutDetailedPayments ? 0 : financials.mlShippingCost,
    ml_promo_rebate: isLossWithoutDetailedPayments ? 0 : financials.mlPromoRebate,
    mp_net_released:
      status === "cancelled" || status === "returned" ? 0 : financials.mpNetReleased,
    mp_release_date: financials.mpReleaseDate,
    mp_release_status:
      status === "cancelled" || status === "returned"
        ? "cancelled"
        : financials.mpReleaseStatus,
    shipment_fallback_seller_cost: shipmentSellerCost,
    has_consolidated_pack_payment: financials.hasConsolidatedPackPayment,
    used_shipment_cost_fallback: financials.usedShipmentCostFallback,
  };
}

/**
 * Executa a sincronização completa Read-Only de todas as contas ML ativas da organização/usuário
 * e faz Upsert seguro em `ml_sales_orders` preservando edições manuais de vendedor e custos.
 */
export async function syncMercadoLivreSales(params: {
  scope: IntegrationScope;
  from: string;
  to: string;
  sellerAccountId?: string;
  analysisMode?: SalesAnalysisMode;
  reconcileShippingDates?: boolean;
}): Promise<MlSalesSyncSummary> {
  const {
    scope,
    from,
    to,
    sellerAccountId,
    analysisMode = "order_date",
    reconcileShippingDates = false,
  } = params;
  const { isoStart, isoEnd } = normalizeSyncIsoRange(from, to, analysisMode);

  const allIntegrations = await getMarketplaceIntegrations(scope);
  const mlAccounts = allIntegrations.filter(
    (acc) =>
      acc.platform === "mercadolivre" &&
      acc.is_active &&
      acc.status !== "reauth_required" &&
      (!sellerAccountId || acc.seller_id === sellerAccountId || acc.id === sellerAccountId)
  );

  if (mlAccounts.length === 0) {
    return {
      success: false,
      accountsSynced: 0,
      ordersFetched: 0,
      ordersUpserted: 0,
      pendingOrdersChecked: 0,
      errors: [
        {
          account: "Mercado Livre",
          message:
            "Nenhuma conta do Mercado Livre ativa encontrada. Conecte sua loja em Configurações & APIs.",
        },
      ],
    };
  }

  const admin = createSupabaseAdminClient();

  // Carrega templates de custo/vendedor padrão do tenant + vínculos ERP (com lote PEPS vigente!)
  let templatesQuery = admin.from("product_cost_templates").select("*");
  templatesQuery = scope.organizationId
    ? templatesQuery.eq("organization_id", scope.organizationId)
    : templatesQuery.eq("user_id", scope.userId);

  const [templatesRes, erpWorkspace] = await Promise.all([
    templatesQuery,
    loadErpWorkspaceData({
      userId: scope.userId,
      organizationId: scope.organizationId ?? null,
    }).catch(() => null),
  ]);

  const templatesByMlb = new Map<string, ProductCostTemplate>();
  for (const tpl of (templatesRes.data ?? []) as ProductCostTemplate[]) {
    templatesByMlb.set(tpl.mlb_id.toUpperCase(), tpl);
  }

  const erpLinkByMlb = new Map<string, ErpListingLink>();
  const erpRollById = new Map(
    (erpWorkspace?.rolls ?? []).map((r) => [r.id, r])
  );
  for (const link of erpWorkspace?.links ?? []) {
    if (link.platform === "mercadolivre" && link.product) {
      erpLinkByMlb.set(link.external_listing_id.toUpperCase(), link);
    }
  }

  let accountsSynced = 0;
  let ordersFetched = 0;
  let ordersUpserted = 0;
  let pendingOrdersChecked = 0;
  const errors: Array<{ account: string; message: string }> = [];

  for (const account of mlAccounts) {
    try {
      const initialToken = await getActiveMarketplaceToken(
        "mercadolivre",
        scope,
        account.seller_id
      );
      if (!initialToken) {
        errors.push({
          account: account.account_name,
          message: "Token expirado ou pendente de reconexão OAuth.",
        });
        continue;
      }

      const tokenRef = { current: initialToken };
      const [
        periodOrderIds,
        updatedOrderIds,
        claimAffectedIds,
        followUpLocalIds,
      ] = await Promise.all([
        fetchOrderIdsInPeriod(account, tokenRef, isoStart, isoEnd),
        fetchUpdatedOrderIdsInWindows(account, tokenRef, isoStart, isoEnd),
        fetchRecentClaimAffectedOrderIds({
          scope,
          account,
          tokenRef,
        }).catch(() => [] as number[]),
        fetchFollowUpLocalOrderIds({
          scope,
          sellerId: account.seller_id,
          isoStart,
          isoEnd,
          analysisMode,
          reconcileShippingDates,
        }),
      ]);

      pendingOrdersChecked += followUpLocalIds.length + claimAffectedIds.length;
      const combinedOrderIds = Array.from(
        new Set([
          ...periodOrderIds,
          ...updatedOrderIds,
          ...claimAffectedIds,
          ...followUpLocalIds,
        ])
      );
      ordersFetched += combinedOrderIds.length;

      if (combinedOrderIds.length === 0) {
        accountsSynced += 1;
        continue;
      }

      const shipmentCache = new Map<number, CachedShipmentFinancials>();

      const extracted = await mapWithConcurrency(combinedOrderIds, CONCURRENCY, (orderId) =>
        extractSingleOrder(orderId, account, tokenRef, shipmentCache)
      );

      const drafts = extracted.filter((d): d is ExtractedOrderDraft => d !== null);

      // Se algum pedido com fallback de frete (`CXDE`) pertence a um `ml_pack_id` com apenas 1 item no lote atual,
      // confere `/packs/{id}` para garantir que eventuais irmãos do mesmo vendedor entrem no rateio sem duplicar frete.
      const draftIdSet = new Set(drafts.map((d) => d.ml_order_id));
      const packCounts = new Map<number, number>();
      for (const d of drafts) {
        if (d.ml_pack_id) {
          packCounts.set(d.ml_pack_id, (packCounts.get(d.ml_pack_id) ?? 0) + 1);
        }
      }
      const fallbackSinglePacks = Array.from(
        new Set(
          drafts
            .filter(
              (d) =>
                d.ml_pack_id != null &&
                d.used_shipment_cost_fallback &&
                (packCounts.get(d.ml_pack_id) ?? 0) === 1
            )
            .map((d) => d.ml_pack_id as number)
        )
      );

      if (fallbackSinglePacks.length > 0) {
        const missingSiblingIds = new Set<number>();
        await mapWithConcurrency(fallbackSinglePacks, CONCURRENCY, async (packId) => {
          const packRes = await mlReadOnlyGet<{ orders?: Array<{ id?: number }> }>(
            `${ML_API_BASE}/packs/${packId}`,
            account,
            tokenRef
          );
          for (const o of packRes.data?.orders ?? []) {
            const sid = Number(o?.id);
            if (Number.isSafeInteger(sid) && sid > 0 && !draftIdSet.has(sid)) {
              missingSiblingIds.add(sid);
            }
          }
        });

        if (missingSiblingIds.size > 0) {
          const siblingDrafts = await mapWithConcurrency(
            Array.from(missingSiblingIds),
            CONCURRENCY,
            (sid) => extractSingleOrder(sid, account, tokenRef, shipmentCache)
          );
          for (const sd of siblingDrafts) {
            if (sd && !draftIdSet.has(sd.ml_order_id)) {
              draftIdSet.add(sd.ml_order_id);
              drafts.push(sd);
            }
          }
        }
      }

      // Aplica rateio proporcional de frete para carrinhos com múltiplos pedidos
      applyPackShippingProration(drafts);

      // Enriquece miniaturas e links dos anúncios
      const distinctMlbs = Array.from(new Set(drafts.map((d) => d.mlb_id)));
      const thumbMap = await fetchItemThumbnailsMap(distinctMlbs, account, tokenRef);
      for (const d of drafts) {
        const meta = thumbMap.get(d.mlb_id);
        if (meta) {
          d.product_thumbnail = meta.thumbnail;
          d.permalink = meta.permalink;
        }
      }

      // Consulta pedidos já existentes no Supabase em lotes de 200 IDs (evitando limite de URL e truncamento de 1.000 linhas no PostgREST)
      const draftOrderIds = drafts.map((d) => d.ml_order_id);
      const existingRows: Array<Record<string, unknown>> = [];
      let shippingColumnsAvailable = true;
      let manualShippingColumnsAvailable = true;
      let costSnapshotColumnsAvailable = true;

      for (let offset = 0; offset < draftOrderIds.length; offset += EXISTING_LOOKUP_CHUNK_SIZE) {
        const idBatch = draftOrderIds.slice(offset, offset + EXISTING_LOOKUP_CHUNK_SIZE);

        if (costSnapshotColumnsAvailable) {
          const snapshotSelectRes = await admin
            .from("ml_sales_orders")
            .select(
              "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, cost_snapshot_locked, cost_snapshot_locked_at, cost_snapshot_source, cost_lot_summary, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink, shipped_at, api_shipped_at, shipped_at_manual, delivered_at, logistic_type"
            )
            .in("ml_order_id", idBatch);

          if (!snapshotSelectRes.error) {
            existingRows.push(
              ...((snapshotSelectRes.data ?? []) as Array<Record<string, unknown>>)
            );
            continue;
          }
          if (!isMissingColumnError(snapshotSelectRes.error)) {
            throw new Error(
              `Erro ao consultar ml_sales_orders (${snapshotSelectRes.error.message}). Verifique se a migration SQL foi executada no Supabase.`
            );
          }
          costSnapshotColumnsAvailable = false;
        }

        if (manualShippingColumnsAvailable) {
          const fullSelectRes = await admin
            .from("ml_sales_orders")
            .select(
              "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink, shipped_at, api_shipped_at, shipped_at_manual, delivered_at, logistic_type"
            )
            .in("ml_order_id", idBatch);

          if (!fullSelectRes.error) {
            existingRows.push(...((fullSelectRes.data ?? []) as Array<Record<string, unknown>>));
            continue;
          }
          if (!isMissingColumnError(fullSelectRes.error)) {
            throw new Error(
              `Erro ao consultar ml_sales_orders (${fullSelectRes.error.message}). Verifique se a migration SQL foi executada no Supabase.`
            );
          }
          manualShippingColumnsAvailable = false;
        }

        if (shippingColumnsAvailable) {
          const midSelectRes = await admin
            .from("ml_sales_orders")
            .select(
              "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink, shipped_at, delivered_at, logistic_type"
            )
            .in("ml_order_id", idBatch);

          if (!midSelectRes.error) {
            existingRows.push(...((midSelectRes.data ?? []) as Array<Record<string, unknown>>));
            continue;
          }
          if (!isMissingColumnError(midSelectRes.error)) {
            throw new Error(
              `Erro ao consultar ml_sales_orders (${midSelectRes.error.message}). Verifique se a migration SQL foi executada no Supabase.`
            );
          }
          shippingColumnsAvailable = false;
        }

        const legacySelectRes = await admin
          .from("ml_sales_orders")
          .select(
            "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink"
          )
          .in("ml_order_id", idBatch);

        if (legacySelectRes.error) {
          throw new Error(
            `Erro ao consultar ml_sales_orders (${legacySelectRes.error.message}). Verifique se a migration SQL foi executada no Supabase.`
          );
        }
        existingRows.push(...((legacySelectRes.data ?? []) as Array<Record<string, unknown>>));
      }

      const existingMap = new Map<number, Record<string, unknown>>();
      for (const row of existingRows ?? []) {
        existingMap.set(Number(row.ml_order_id), row);
      }

      const syncNowIso = new Date().toISOString();

      const upsertPayloads = drafts.map((d) => {
        const existing = existingMap.get(d.ml_order_id);
        const tpl = templatesByMlb.get(d.mlb_id);
        const erpLink = erpLinkByMlb.get(d.mlb_id);
        const erpProduct = erpLink?.product ?? null;
        const erpUnits =
          Math.max(1, Number(d.quantity || 1)) * Number(erpLink?.quantity_per_sale || 1);

        const existingAssignedSeller =
          existing && existing.assigned_seller_id
            ? String(existing.assigned_seller_id)
            : null;
        const resolvedSellerId =
          existingAssignedSeller ??
          (tpl?.default_seller_id || account.default_seller_id || null);

        const preserveManualCosts = Boolean(existing?.costs_manually_edited);
        // GARANTIA HISTÓRICA ERP: se o pedido já tem custo congelado (snapshot da época da venda),
        // NUNCA recalcula com um template/bobina mais cara comprada no futuro!
        const existingHasLockedSnapshot =
          Boolean(existing?.cost_snapshot_locked) ||
          (Boolean(existing) &&
            (Number(existing?.cost_material ?? 0) > 0 ||
              Number(existing?.cost_packaging ?? 0) > 0 ||
              Number(existing?.cost_accessories_kit ?? 0) > 0));
        const preserveExistingCosts = preserveManualCosts || existingHasLockedSnapshot;

        const storeDefaultTax =
          account.default_tax_pct !== null && account.default_tax_pct !== undefined
            ? Number(account.default_tax_pct)
            : null;

        const taxPct = preserveExistingCosts
          ? Number(existing?.tax_pct ?? 0)
          : tpl
          ? Number(tpl.default_tax_pct)
          : storeDefaultTax ?? Number(existing?.tax_pct ?? 0);

        // Prioridade para pedidos NOVOS:
        // 1º Vínculo direto com Produto/Kit ERP (usa custo real do Lote PEPS `in_use` vigente na hora da venda!)
        // 2º Template padrão MLB (`product_cost_templates`)
        const erpBreakdown = erpProduct?.computed_cost_breakdown ?? null;
        const linkQtyPerSale = Number(erpLink?.quantity_per_sale || 1);

        const costMaterial = preserveExistingCosts
          ? Number(existing?.cost_material ?? 0)
          : erpBreakdown
          ? round2(erpBreakdown.material_cost * erpUnits)
          : tpl
          ? round2(Number(tpl.material_cost) * d.quantity)
          : Number(existing?.cost_material ?? 0);

        const costPackaging = preserveExistingCosts
          ? Number(existing?.cost_packaging ?? 0)
          : erpBreakdown
          ? round2(erpBreakdown.packaging_cost * linkQtyPerSale)
          : tpl
          ? round2(Number(tpl.packaging_cost))
          : Number(existing?.cost_packaging ?? 0);

        const costLogistics = preserveExistingCosts
          ? Number(existing?.cost_logistics ?? 0)
          : erpBreakdown
          ? round2(erpBreakdown.logistics_cost * linkQtyPerSale)
          : tpl
          ? round2(Number(tpl.logistics_cost))
          : Number(existing?.cost_logistics ?? 0);

        const costPrinting = preserveExistingCosts
          ? Number(existing?.cost_printing ?? 0)
          : erpBreakdown
          ? round2(erpBreakdown.printing_cost * linkQtyPerSale)
          : tpl
          ? round2(Number(tpl.printing_cost))
          : Number(existing?.cost_printing ?? 0);

        const costAccessoriesKit = preserveExistingCosts
          ? Number(existing?.cost_accessories_kit ?? 0)
          : erpBreakdown
          ? round2(erpBreakdown.accessories_kit_cost * erpUnits)
          : tpl
          ? round2(Number(tpl.accessories_kit_cost) * d.quantity)
          : Number(existing?.cost_accessories_kit ?? 0);

        const hasAssignedCostNow =
          costMaterial > 0 ||
          costPackaging > 0 ||
          costLogistics > 0 ||
          costPrinting > 0 ||
          costAccessoriesKit > 0;

        const initialLotSummary =
          !preserveExistingCosts && erpProduct && erpProduct.roll_consumptions.length > 0
            ? erpProduct.roll_consumptions.map((rc) => {
                const rollRef = erpRollById.get(rc.roll_id);
                const activeLot = rollRef?.active_lot ?? null;
                const meters = Number((rc.linear_meters * erpUnits).toFixed(6));
                const area = Number((rc.area_m2 * erpUnits).toFixed(6));
                const unitCost = Number(
                  activeLot?.cost_per_linear_meter ?? rc.cost_per_linear_meter ?? 0
                );
                return {
                  lot_id: activeLot?.id ?? null,
                  lot_code: activeLot?.lot_code ?? rollRef?.lot_number ?? "VIGENTE",
                  roll_id: rc.roll_id,
                  roll_code: rc.roll_code,
                  supplier_id: activeLot?.supplier_id ?? rollRef?.supplier_id ?? null,
                  supplier_name: activeLot?.supplier_name ?? rollRef?.supplier ?? null,
                  meters,
                  area_m2: area,
                  unit_cost_per_meter: unitCost,
                  total_cost: round2(meters * unitCost),
                };
              })
            : null;

        const basePayload: Record<string, unknown> = {
          organization_id: scope.organizationId,
          user_id: scope.userId,
          ml_order_id: d.ml_order_id,
          ml_pack_id: d.ml_pack_id,
          ml_shipment_id: d.ml_shipment_id,
          ml_seller_id: d.ml_seller_id,
          store_name: d.store_name,
          order_date: d.order_date,
          shipping_deadline: d.shipping_deadline,
          status: d.status,
          cancellation_reason: d.cancellation_reason,
          mlb_id: d.mlb_id,
          sku: d.sku ?? tpl?.sku ?? null,
          product_title: d.product_title,
          product_thumbnail:
            d.product_thumbnail ??
            (existing?.product_thumbnail ? String(existing.product_thumbnail) : null),
          permalink:
            d.permalink ??
            (existing?.permalink
              ? String(existing.permalink)
              : `https://produto.mercadolivre.com.br/${d.mlb_id.replace(/^MLB(\d+)/i, "MLB-$1")}`),
          quantity: d.quantity,
          buyer_name: d.buyer_name,
          buyer_document: d.buyer_document,
          is_business_buyer: d.is_business_buyer,
          assigned_seller_id: resolvedSellerId,
          verified_at: existing?.verified_at ? String(existing.verified_at) : null,
          costs_manually_edited: preserveManualCosts,
          gross_sale_amount: d.gross_sale_amount,
          ml_commission_pct: d.ml_commission_pct,
          ml_commission_amount: d.ml_commission_amount,
          ml_shipping_cost: d.ml_shipping_cost,
          ml_promo_rebate: d.ml_promo_rebate,
          mp_net_released: d.mp_net_released,
          mp_release_date: d.mp_release_date,
          mp_release_status: d.mp_release_status,
          tax_pct: taxPct,
          cost_material: costMaterial,
          cost_packaging: costPackaging,
          cost_logistics: costLogistics,
          cost_printing: costPrinting,
          cost_accessories_kit: costAccessoriesKit,
        };

        if (costSnapshotColumnsAvailable) {
          const shouldLock = preserveExistingCosts || hasAssignedCostNow;
          basePayload.cost_snapshot_locked = shouldLock;
          basePayload.cost_snapshot_locked_at = existing?.cost_snapshot_locked_at
            ? String(existing.cost_snapshot_locked_at)
            : shouldLock
            ? syncNowIso
            : null;
          basePayload.cost_snapshot_source = existing?.cost_snapshot_source
            ? String(existing.cost_snapshot_source)
            : preserveManualCosts
            ? "manual"
            : erpBreakdown && hasAssignedCostNow
            ? "sync_erp_lot_snapshot"
            : hasAssignedCostNow
            ? "sync_template_snapshot"
            : null;
          if (existing?.cost_lot_summary !== undefined && preserveExistingCosts) {
            basePayload.cost_lot_summary = existing.cost_lot_summary;
          } else if (initialLotSummary) {
            basePayload.cost_lot_summary = initialLotSummary;
          }
        }

        if (shippingColumnsAvailable) {
          const existingShippedStr = existing?.shipped_at ? String(existing.shipped_at) : null;
          const isManualShipped = manualShippingColumnsAvailable
            ? Boolean(existing?.shipped_at_manual)
            : isLegacyManualNoonTimestamp(existingShippedStr);
          const apiResolvedShipped =
            d.shipped_at ??
            (existing?.api_shipped_at ? String(existing.api_shipped_at) : null);

          basePayload.shipped_at = isManualShipped
            ? existingShippedStr ?? apiResolvedShipped
            : d.shipped_at ?? existingShippedStr;

          if (manualShippingColumnsAvailable) {
            basePayload.shipped_at_manual = isManualShipped;
            basePayload.api_shipped_at = apiResolvedShipped;
          }

          basePayload.delivered_at =
            d.delivered_at ?? (existing?.delivered_at ? String(existing.delivered_at) : null);
          basePayload.logistic_type =
            d.logistic_type ?? (existing?.logistic_type ? String(existing.logistic_type) : null);
        }

        return basePayload;
      });

      // Upsert em lotes de 100 registros em ml_order_id
      for (let i = 0; i < upsertPayloads.length; i += 100) {
        const chunk = upsertPayloads.slice(i, i + 100);
        const { error: upsertErr } = await admin
          .from("ml_sales_orders")
          .upsert(chunk, { onConflict: "ml_order_id" });

        if (upsertErr) {
          throw new Error(`Falha ao salvar pedidos no Supabase: ${upsertErr.message}`);
        }
        ordersUpserted += chunk.length;
      }

      accountsSynced += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Falha inesperada na sincronização ML";
      errors.push({ account: account.account_name, message: msg });
    }
  }

  return {
    success: accountsSynced > 0 || errors.length === 0,
    accountsSynced,
    ordersFetched,
    ordersUpserted,
    pendingOrdersChecked,
    errors,
  };
}
