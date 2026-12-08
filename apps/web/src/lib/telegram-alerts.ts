/**
 * Serviço Isolado de Alertas Operacionais no Telegram (Multi-CNPJ Mercado Livre & Shopee).
 *
 * Garantias arquiteturais:
 * - Zero dependências externas: usa apenas `fetch` nativo contra a API oficial do Telegram.
 * - Isolamento total: falhas de rede, token ausente ou erro de API jamais propagam exceção
 *   para o fluxo principal de webhooks/pedidos do ERP.
 * - Idempotência atômica no banco via `telegram_notification_logs`
 *   `UNIQUE (platform, store_id, event_type, resource_id)`.
 */

import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  getActiveMarketplaceToken,
  resolveAccountShopeeConfig,
  type IntegrationScope,
} from "@/lib/services/marketplaceIntegrations";
import { shopeeShopGet } from "@/lib/integrations/shopee/oauth";
import { isMissingTableError } from "@/lib/mercadolivre/tenant-scope";

const TELEGRAM_API_BASE = "https://api.telegram.org";
const ML_API_BASE = "https://api.mercadolibre.com";
const DEFAULT_ERP_PUBLIC_URL = "https://23092026-new-erp-marketplaces-web.vercel.app";
const FETCH_TIMEOUT_MS = 4000;
const NEW_SALE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type TelegramAlertPlatform = "mercadolivre" | "shopee";
export type TelegramAlertEventType = "sale" | "return";

export interface TelegramAlertConfigRecord {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  chat_id: string;
  topic_id_sales: number | null;
  topic_id_returns: number | null;
  topic_id_system: number | null;
  notify_sales: boolean;
  notify_returns: boolean;
  store_aliases: Record<string, string>;
  updated_at: string;
}

export interface TelegramNotificationLogRecord {
  id: string;
  platform: TelegramAlertPlatform;
  store_id: string;
  event_type: TelegramAlertEventType;
  resource_id: string;
  status: "sent" | "failed";
  error_message: string | null;
  created_at: string;
}

export interface SaleAlertTemplateInput {
  storeAlias: string;
  orderId: string;
  productTitle: string;
  quantity: number;
  totalAmount: number;
  shippingType: string;
}

export interface ReturnAlertTemplateInput {
  storeAlias: string;
  orderId: string;
  claimId: string;
  productTitle: string;
  reason: string;
  deadlineOrStatus: string;
}

export function escapeTelegramHtml(raw: string | null | undefined): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatTelegramCurrencyBRL(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return safe.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatSaleTelegramHtml(input: SaleAlertTemplateInput): string {
  const qty = Math.max(1, Math.round(Number(input.quantity || 1)));
  return [
    `🟢 <b>NOVA VENDA | ${escapeTelegramHtml(input.storeAlias)}</b>`,
    `<b>Pedido:</b> <code>#${escapeTelegramHtml(input.orderId)}</code>`,
    `<b>Item:</b> ${escapeTelegramHtml(input.productTitle)} (x${qty})`,
    `<b>Total:</b> R$ ${formatTelegramCurrencyBRL(input.totalAmount)}`,
    `<b>Envio:</b> ${escapeTelegramHtml(input.shippingType)}`,
  ].join("\n");
}

export function formatReturnTelegramHtml(input: ReturnAlertTemplateInput): string {
  return [
    `🚨 <b>DEVOLUÇÃO / RECLAMAÇÃO | ${escapeTelegramHtml(input.storeAlias)}</b>`,
    `<b>Pedido:</b> <code>#${escapeTelegramHtml(input.orderId)}</code> | <b>Protocolo:</b> <code>#${escapeTelegramHtml(input.claimId)}</code>`,
    `<b>Item:</b> ${escapeTelegramHtml(input.productTitle)}`,
    `<b>Motivo:</b> ${escapeTelegramHtml(input.reason)}`,
    `<b>Prazo/Status:</b> ${escapeTelegramHtml(input.deadlineOrStatus)}`,
  ].join("\n");
}

/**
 * Monta a URL real de abertura do pedido na Gestão Diária de Vendas do ERP.
 * Nota: A API do Telegram rejeita botões inline apontando para `localhost`/`127.0.0.1`;
 * nesses casos (ex: teste em ambiente local), usa o domínio público de produção como fallback.
 */
export function buildErpOrderUrl(
  orderId: string,
  eventType: TelegramAlertEventType,
  configuredAppUrl?: string | null
): string {
  const candidate = (
    configuredAppUrl ??
    process.env.NEXT_PUBLIC_APP_URL ??
    DEFAULT_ERP_PUBLIC_URL
  )
    .trim()
    .replace(/\/$/, "");

  let safeBase = DEFAULT_ERP_PUBLIC_URL;
  try {
    const parsed = new URL(candidate);
    const isLocal =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname.endsWith(".local");
    safeBase = isLocal ? DEFAULT_ERP_PUBLIC_URL : parsed.origin;
  } catch {
    safeBase = DEFAULT_ERP_PUBLIC_URL;
  }

  const qs = new URLSearchParams({ q: String(orderId).trim() });
  if (eventType === "return") {
    qs.set("tab", "returns");
  }
  return `${safeBase}/vendas/gestao-diaria?${qs.toString()}`;
}

export function resolveStoreDisplayAlias(params: {
  storeAliases?: Record<string, string> | null;
  platform: TelegramAlertPlatform;
  storeId: string;
  fallbackAccountName?: string | null;
}): string {
  const aliases = params.storeAliases ?? {};
  const cleanId = String(params.storeId).trim();
  const compositeKey = `${params.platform}:${cleanId}`;

  const byComposite = aliases[compositeKey]?.trim();
  if (byComposite) return byComposite;

  const byRawId = aliases[cleanId]?.trim();
  if (byRawId) return byRawId;

  const fallback = params.fallbackAccountName?.trim();
  if (fallback) return fallback;

  return `${params.platform === "shopee" ? "Shopee" : "ML"} #${cleanId}`;
}

export function mapMlLogisticTypeLabel(logisticType?: string | null): string {
  const clean = (logisticType || "").trim().toLowerCase();
  if (clean === "fulfillment") return "Mercado Envios Full";
  if (clean === "self_service") return "Mercado Envios Flex";
  if (clean === "xd_drop_off" || clean === "cross_docking") {
    return "Mercado Envios (Agência / Coleta)";
  }
  if (clean === "drop_off") return "Correios / Agência";
  if (clean === "custom" || clean === "not_specified") return "Envio Próprio / A Combinar";
  if (clean) return `Mercado Envios (${logisticType})`;
  return "Mercado Envios";
}

export function buildTelegramSendMessagePayload(params: {
  chatId: string;
  topicId?: number | null;
  htmlText: string;
  orderUrl: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    chat_id: params.chatId.trim(),
    text: params.htmlText,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "🔗 Abrir Pedido no ERP",
            url: params.orderUrl,
          },
        ],
      ],
    },
  };

  if (
    typeof params.topicId === "number" &&
    Number.isInteger(params.topicId) &&
    params.topicId > 0
  ) {
    payload.message_thread_id = params.topicId;
  }

  return payload;
}

/**
 * Executa tarefa assíncrona aproveitando `waitUntil` nativo do runtime da Vercel
 * (via `@vercel/request-context`) quando disponível, liberando a resposta `HTTP 200`
 * imediatamente. Caso `waitUntil` não exista no ambiente, aguarda com `try/catch` seguro.
 */
export async function dispatchTelegramTaskNonBlocking(
  task: () => Promise<void>
): Promise<void> {
  const guardedPromise = (async () => {
    try {
      await task();
    } catch (err) {
      console.error(
        "[TelegramAlerts] Erro isolado (ignorado para preservar webhook):",
        err instanceof Error ? err.message : err
      );
    }
  })();

  try {
    const ctxSym = Symbol.for("@vercel/request-context");
    const holder = (
      globalThis as unknown as Record<
        symbol,
        { get?: () => { waitUntil?: (promise: Promise<unknown>) => void } }
      >
    )[ctxSym];
    const waitUntil = holder?.get?.()?.waitUntil;
    if (typeof waitUntil === "function") {
      waitUntil(guardedPromise);
      return;
    }
  } catch {
    // Segue fallback seguro abaixo
  }

  await guardedPromise;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

async function callTelegramSendMessageApi(params: {
  botToken: string;
  chatId: string;
  topicId?: number | null;
  htmlText: string;
  orderUrl: string;
}): Promise<{ ok: true; messageId: number | null } | { ok: false; error: string }> {
  const endpoint = `${TELEGRAM_API_BASE}/bot${params.botToken.trim()}/sendMessage`;
  const body = buildTelegramSendMessagePayload({
    chatId: params.chatId,
    topicId: params.topicId,
    htmlText: params.htmlText,
    orderUrl: params.orderUrl,
  });

  try {
    const res = await fetchWithTimeout(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
      error_code?: number;
      result?: { message_id?: number };
    } | null;

    if (!res.ok || !json?.ok) {
      const desc =
        json?.description || `HTTP ${res.status} ao comunicar com api.telegram.org`;
      return { ok: false, error: desc };
    }

    return {
      ok: true,
      messageId:
        typeof json.result?.message_id === "number" ? json.result.message_id : null,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Falha de rede ao enviar mensagem ao Telegram.";
    return { ok: false, error: msg };
  }
}

function normalizeStoreAliases(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && k.trim()) {
      out[k.trim()] = v.trim();
    }
  }
  return out;
}

function mapConfigRow(row: Record<string, unknown>): TelegramAlertConfigRecord {
  return {
    id: String(row.id),
    organization_id: row.organization_id ? String(row.organization_id) : null,
    user_id: row.user_id ? String(row.user_id) : null,
    chat_id: String(row.chat_id ?? ""),
    topic_id_sales:
      row.topic_id_sales !== null && row.topic_id_sales !== undefined
        ? Number(row.topic_id_sales)
        : null,
    topic_id_returns:
      row.topic_id_returns !== null && row.topic_id_returns !== undefined
        ? Number(row.topic_id_returns)
        : null,
    topic_id_system:
      row.topic_id_system !== null && row.topic_id_system !== undefined
        ? Number(row.topic_id_system)
        : null,
    notify_sales: row.notify_sales !== false,
    notify_returns: row.notify_returns !== false,
    store_aliases: normalizeStoreAliases(row.store_aliases),
    updated_at: String(row.updated_at ?? new Date().toISOString()),
  };
}

export async function loadTelegramAlertConfigForScope(
  scope: IntegrationScope
): Promise<{ schemaReady: boolean; config: TelegramAlertConfigRecord | null }> {
  try {
    const admin = createSupabaseAdminClient();
    let query = admin.from("telegram_alert_configs").select("*");
    query = scope.organizationId
      ? query.eq("organization_id", scope.organizationId)
      : query.is("organization_id", null).eq("user_id", scope.userId);

    const { data, error } = await query
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        return { schemaReady: false, config: null };
      }
      return { schemaReady: true, config: null };
    }

    if (data) {
      return { schemaReady: true, config: mapConfigRow(data as Record<string, unknown>) };
    }

    // Fallback: caso exista 1 linha global criada sem organization_id preenchido
    const fallbackRes = await admin
      .from("telegram_alert_configs")
      .select("*")
      .eq("user_id", scope.userId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (fallbackRes.data) {
      return {
        schemaReady: true,
        config: mapConfigRow(fallbackRes.data as Record<string, unknown>),
      };
    }

    return { schemaReady: true, config: null };
  } catch {
    return { schemaReady: true, config: null };
  }
}

async function hasAlreadySentNotification(params: {
  platform: TelegramAlertPlatform;
  storeId: string;
  eventType: TelegramAlertEventType;
  resourceId: string;
}): Promise<boolean> {
  try {
    const admin = createSupabaseAdminClient();
    const { data } = await admin
      .from("telegram_notification_logs")
      .select("id, status")
      .eq("platform", params.platform)
      .eq("store_id", params.storeId)
      .eq("event_type", params.eventType)
      .eq("resource_id", params.resourceId)
      .maybeSingle();

    return data?.status === "sent";
  } catch {
    return false;
  }
}

/**
 * Reserva atomicamente o envio em `telegram_notification_logs` usando a constraint
 * `UNIQUE (platform, store_id, event_type, resource_id)` antes de chamar a API do Telegram.
 * - Se já existir com `status = 'sent'`, retorna `claimed: false` (aborta silenciosamente).
 * - Se existir com `status = 'failed'`, permite nova tentativa controlada em retentativa de webhook.
 */
async function claimNotificationLogSlot(params: {
  scope: IntegrationScope;
  platform: TelegramAlertPlatform;
  storeId: string;
  eventType: TelegramAlertEventType;
  resourceId: string;
}): Promise<{ claimed: boolean; logId: string | null }> {
  const admin = createSupabaseAdminClient();

  const insertRes = await admin
    .from("telegram_notification_logs")
    .insert({
      organization_id: params.scope.organizationId,
      user_id: params.scope.userId,
      platform: params.platform,
      store_id: params.storeId,
      event_type: params.eventType,
      resource_id: params.resourceId,
      status: "sent",
      error_message: null,
    })
    .select("id")
    .maybeSingle();

  if (!insertRes.error && insertRes.data?.id) {
    return { claimed: true, logId: String(insertRes.data.id) };
  }

  // Unique violation (23505): verifica se já foi enviado com sucesso ou se falhou anteriormente
  if (insertRes.error?.code === "23505") {
    const { data: existing } = await admin
      .from("telegram_notification_logs")
      .select("id, status")
      .eq("platform", params.platform)
      .eq("store_id", params.storeId)
      .eq("event_type", params.eventType)
      .eq("resource_id", params.resourceId)
      .maybeSingle();

    if (!existing || existing.status === "sent") {
      return { claimed: false, logId: null };
    }

    const reclaim = await admin
      .from("telegram_notification_logs")
      .update({
        status: "sent",
        error_message: null,
        created_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("status", "failed")
      .select("id")
      .maybeSingle();

    if (!reclaim.error && reclaim.data?.id) {
      return { claimed: true, logId: String(reclaim.data.id) };
    }
    return { claimed: false, logId: null };
  }

  // Se a tabela ainda não foi migrada no Supabase, não dispara sem garantia de idempotência
  if (isMissingTableError(insertRes.error)) {
    return { claimed: false, logId: null };
  }

  return { claimed: false, logId: null };
}

async function markNotificationLogFailed(logId: string | null, errorMessage: string): Promise<void> {
  if (!logId) return;
  try {
    const admin = createSupabaseAdminClient();
    await admin
      .from("telegram_notification_logs")
      .update({
        status: "failed",
        error_message: errorMessage.slice(0, 500),
      })
      .eq("id", logId);
  } catch {
    // Silencioso
  }
}

async function dispatchIdempotentTelegramEvent(params: {
  scope: IntegrationScope;
  config: TelegramAlertConfigRecord;
  platform: TelegramAlertPlatform;
  storeId: string;
  eventType: TelegramAlertEventType;
  resourceId: string;
  orderIdForButton: string;
  htmlText: string;
}): Promise<void> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = params.config.chat_id?.trim();
  if (!botToken || !chatId) return;

  const slot = await claimNotificationLogSlot({
    scope: params.scope,
    platform: params.platform,
    storeId: params.storeId,
    eventType: params.eventType,
    resourceId: params.resourceId,
  });

  if (!slot.claimed) return;

  const topicId =
    params.eventType === "sale"
      ? params.config.topic_id_sales
      : params.config.topic_id_returns;

  const orderUrl = buildErpOrderUrl(params.orderIdForButton, params.eventType);
  const sendRes = await callTelegramSendMessageApi({
    botToken,
    chatId,
    topicId,
    htmlText: params.htmlText,
    orderUrl,
  });

  if (!sendRes.ok) {
    await markNotificationLogFailed(slot.logId, sendRes.error);
  }
}

interface ResolvedStoreAccountRow {
  id: string;
  userId: string;
  organizationId: string | null;
  accountName: string;
  sellerId: string;
  metadata: Record<string, unknown>;
}

async function resolveConnectedStoreRow(
  platform: TelegramAlertPlatform,
  storeId: string
): Promise<ResolvedStoreAccountRow | null> {
  try {
    const admin = createSupabaseAdminClient();
    const { data } = await admin
      .from("marketplace_integrations")
      .select("id, user_id, organization_id, account_name, seller_id, metadata")
      .eq("platform", platform)
      .eq("seller_id", String(storeId).trim())
      .eq("is_active", true)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data || !data.user_id) return null;
    return {
      id: String(data.id),
      userId: String(data.user_id),
      organizationId: data.organization_id ? String(data.organization_id) : null,
      accountName: String(data.account_name || `${platform.toUpperCase()} #${storeId}`),
      sellerId: String(data.seller_id),
      metadata:
        data.metadata && typeof data.metadata === "object"
          ? (data.metadata as Record<string, unknown>)
          : {},
    };
  } catch {
    return null;
  }
}

async function mlGetJson<T>(url: string, accessToken: string): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    return (await res.json().catch(() => null)) as T | null;
  } catch {
    return null;
  }
}

export function extractMlWebhookClaimId(topic: string, resource: string): string | null {
  const cleanTopic = topic.trim().toLowerCase();
  if (cleanTopic !== "claims" && cleanTopic !== "post_purchase") return null;
  const match = resource.trim().match(/(?:^|\/)claims\/(\d+)(?:\/|$|\?)/i);
  return match ? match[1] : null;
}

export function extractMlWebhookOrderId(topic: string, resource: string): string | null {
  const cleanTopic = topic.trim().toLowerCase();
  if (cleanTopic !== "orders_v2" && cleanTopic !== "orders") return null;
  const match = resource.trim().match(/^\/?orders\/(\d+)(?:\/|$|\?)/i);
  return match ? match[1] : null;
}

/**
 * Handler isolado para notificações do Mercado Livre (`orders_v2` e `claims`).
 * Reutiliza apenas leitura (`GET`) com o token OAuth ativo da respectiva loja (`user_id`).
 */
export async function handleMercadoLivreWebhookTelegramAlert(payload: {
  topic: string;
  resource: string;
  user_id: string | number;
}): Promise<void> {
  try {
    if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) return;

    const sellerId = String(payload.user_id).trim();
    if (!sellerId) return;

    const orderId = extractMlWebhookOrderId(payload.topic, payload.resource);
    const claimId = extractMlWebhookClaimId(payload.topic, payload.resource);
    if (!orderId && !claimId) return;

    const store = await resolveConnectedStoreRow("mercadolivre", sellerId);
    if (!store) return;

    const scope: IntegrationScope = {
      userId: store.userId,
      organizationId: store.organizationId,
    };

    const { config } = await loadTelegramAlertConfigForScope(scope);
    if (!config || !config.chat_id.trim()) return;

    const storeAlias = resolveStoreDisplayAlias({
      storeAliases: config.store_aliases,
      platform: "mercadolivre",
      storeId: sellerId,
      fallbackAccountName: store.accountName,
    });

    // Fluxo 1: Nova Venda Aprovada (`orders_v2`)
    if (orderId) {
      if (!config.notify_sales) return;
      if (
        await hasAlreadySentNotification({
          platform: "mercadolivre",
          storeId: sellerId,
          eventType: "sale",
          resourceId: orderId,
        })
      ) {
        return;
      }

      const token = await getActiveMarketplaceToken("mercadolivre", scope, sellerId);
      if (!token) return;

      const order = await mlGetJson<{
        id?: number | string;
        status?: string;
        date_created?: string;
        date_closed?: string;
        total_amount?: number;
        paid_amount?: number;
        order_items?: Array<{
          quantity?: number;
          unit_price?: number;
          item?: { id?: string; title?: string };
        }>;
        payments?: Array<{ status?: string }>;
        shipping?: { id?: number | string; logistic_type?: string };
      }>(`${ML_API_BASE}/orders/${orderId}`, token);

      if (!order) return;

      const status = String(order.status || "").toLowerCase();
      const hasApprovedPayment =
        status === "paid" ||
        (status !== "cancelled" &&
          Array.isArray(order.payments) &&
          order.payments.some((p) => p?.status === "approved"));

      if (!hasApprovedPayment) return;

      // Evita disparar "NOVA VENDA" em atualizações tardias (ex: avaliação meses depois)
      const refTimestamp = Date.parse(String(order.date_closed || order.date_created || ""));
      if (Number.isFinite(refTimestamp) && Date.now() - refTimestamp > NEW_SALE_MAX_AGE_MS) {
        return;
      }

      const items = Array.isArray(order.order_items) ? order.order_items : [];
      const firstTitle =
        items[0]?.item?.title?.trim() || `Pedido Mercado Livre #${orderId}`;
      const productTitle =
        items.length > 1
          ? `${firstTitle} (+${items.length - 1} item(ns))`
          : firstTitle;
      const totalQty = items.reduce(
        (acc, it) => acc + Math.max(1, Number(it?.quantity || 1)),
        0
      );
      const totalAmount = Number(order.total_amount ?? order.paid_amount ?? 0);

      let logisticRaw = order.shipping?.logistic_type ?? null;
      if (!logisticRaw && order.shipping?.id) {
        try {
          const shipRes = await fetchWithTimeout(
            `${ML_API_BASE}/shipments/${order.shipping.id}`,
            {
              method: "GET",
              headers: {
                Authorization: `Bearer ${token}`,
                "x-format-new": "true",
              },
            },
            2500
          );
          if (shipRes.ok) {
            const shipJson = (await shipRes.json().catch(() => null)) as {
              logistic?: { type?: string };
              logistic_type?: string;
            } | null;
            logisticRaw = shipJson?.logistic?.type ?? shipJson?.logistic_type ?? null;
          }
        } catch {
          // Mantém fallback padrão
        }
      }

      const htmlText = formatSaleTelegramHtml({
        storeAlias,
        orderId,
        productTitle,
        quantity: totalQty || 1,
        totalAmount,
        shippingType: mapMlLogisticTypeLabel(logisticRaw),
      });

      await dispatchIdempotentTelegramEvent({
        scope,
        config,
        platform: "mercadolivre",
        storeId: sellerId,
        eventType: "sale",
        resourceId: orderId,
        orderIdForButton: orderId,
        htmlText,
      });
      return;
    }

    // Fluxo 2: Reclamação / Mediação / Devolução (`claims`)
    if (claimId) {
      if (!config.notify_returns) return;
      if (
        await hasAlreadySentNotification({
          platform: "mercadolivre",
          storeId: sellerId,
          eventType: "return",
          resourceId: claimId,
        })
      ) {
        return;
      }

      const token = await getActiveMarketplaceToken("mercadolivre", scope, sellerId);
      if (!token) return;

      const claim =
        (await mlGetJson<{
          id?: number | string;
          resource?: string;
          resource_id?: number | string;
          type?: string;
          stage?: string;
          status?: string;
          reason_id?: string;
          players?: Array<{
            role?: string;
            type?: string;
            available_actions?: Array<{ action?: string; due_date?: string }>;
          }>;
        }>(`${ML_API_BASE}/post-purchase/v1/claims/${claimId}`, token)) ??
        (await mlGetJson(`${ML_API_BASE}/v1/claims/${claimId}`, token));

      if (!claim) return;

      let resolvedOrderId =
        claim.resource === "order" && claim.resource_id
          ? String(claim.resource_id)
          : String(claim.resource_id || claimId);

      let productTitle = "Item do Pedido (consultar no ERP)";
      if (claim.resource === "order" && claim.resource_id) {
        const orderInfo = await mlGetJson<{
          order_items?: Array<{ item?: { title?: string } }>;
        }>(`${ML_API_BASE}/orders/${claim.resource_id}`, token);
        const titleCandidate = orderInfo?.order_items?.[0]?.item?.title?.trim();
        if (titleCandidate) productTitle = titleCandidate;
      } else if (claim.resource === "shipment" && claim.resource_id) {
        const shipItems = await mlGetJson<
          Array<{ order_id?: number | string; description?: string }>
        >(`${ML_API_BASE}/shipments/${claim.resource_id}/items`, token);
        if (Array.isArray(shipItems) && shipItems[0]) {
          if (shipItems[0].order_id) resolvedOrderId = String(shipItems[0].order_id);
          if (shipItems[0].description) productTitle = String(shipItems[0].description);
        }
      }

      let reasonLabel = claim.reason_id ? String(claim.reason_id) : "Reclamação / Devolução";
      if (claim.reason_id) {
        const reasonDetail = await mlGetJson<{ detail?: string; name?: string }>(
          `${ML_API_BASE}/post-purchase/v1/claims/reasons/${claim.reason_id}`,
          token
        );
        if (reasonDetail?.detail || reasonDetail?.name) {
          reasonLabel = `${reasonDetail.detail || reasonDetail.name} (${claim.reason_id})`;
        }
      }

      const sellerPlayer = (claim.players ?? []).find(
        (p) => p?.type === "seller" || p?.role === "respondent"
      );
      const nextDueDate = sellerPlayer?.available_actions?.find((a) => a?.due_date)?.due_date;
      const stageMap: Record<string, string> = {
        claim: "Reclamação Aberta",
        dispute: "Em Mediação ML",
        recontact: "Recontato",
        none: "Encerrada",
      };
      const stageLabel =
        stageMap[String(claim.stage || "").toLowerCase()] ||
        String(claim.stage || claim.status || "Aberta");
      const formattedDue = nextDueDate
        ? new Date(nextDueDate).toLocaleString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        : null;
      const deadlineOrStatus = formattedDue
        ? `${stageLabel} • Prazo: ${formattedDue}`
        : `${stageLabel} (${String(claim.status || "opened")})`;

      const htmlText = formatReturnTelegramHtml({
        storeAlias,
        orderId: resolvedOrderId,
        claimId,
        productTitle,
        reason: reasonLabel,
        deadlineOrStatus,
      });

      await dispatchIdempotentTelegramEvent({
        scope,
        config,
        platform: "mercadolivre",
        storeId: sellerId,
        eventType: "return",
        resourceId: claimId,
        orderIdForButton: resolvedOrderId,
        htmlText,
      });
    }
  } catch (err) {
    console.error(
      "[TelegramAlerts][ML] Falha isolada:",
      err instanceof Error ? err.message : err
    );
  }
}

export interface ParsedShopeeWebhookEvent {
  kind: "sale" | "return" | "ignored";
  shopId: string;
  orderSn: string;
  returnSn?: string;
  rawStatus?: string;
  reason?: string;
}

/**
 * Classifica com segurança os payloads de Push Mechanism da Shopee Open Platform V2:
 * - Código 3 (`order_status_push`): `READY_TO_SHIP` / `PROCESSED` -> `sale`
 * - Código 29 (ou payload com `returnsn` / `return_sn` / status `TO_RETURN` / `IN_CANCEL`) -> `return`
 */
export function parseShopeePushEvent(rawBody: unknown): ParsedShopeeWebhookEvent {
  if (!rawBody || typeof rawBody !== "object") {
    return { kind: "ignored", shopId: "", orderSn: "", reason: "empty_body" };
  }

  const body = rawBody as Record<string, unknown>;
  const data =
    body.data && typeof body.data === "object"
      ? (body.data as Record<string, unknown>)
      : body;

  const shopId = String(body.shop_id ?? data.shop_id ?? "").trim();
  if (!shopId) {
    return { kind: "ignored", shopId: "", orderSn: "", reason: "missing_shop_id" };
  }

  const code = body.code !== undefined ? Number(body.code) : null;
  const returnSn = String(data.returnsn ?? data.return_sn ?? "").trim();
  const orderSn = String(data.ordersn ?? data.order_sn ?? "").trim();
  const status = String(data.status ?? data.order_status ?? data.return_status ?? "")
    .trim()
    .toUpperCase();

  if (returnSn || code === 29) {
    const id = returnSn || orderSn;
    if (!id) {
      return { kind: "ignored", shopId, orderSn: "", reason: "missing_return_sn" };
    }
    return {
      kind: "return",
      shopId,
      orderSn: orderSn || returnSn,
      returnSn: id,
      rawStatus: status || "REQUESTED",
      reason: typeof data.reason === "string" ? data.reason : undefined,
    };
  }

  if (orderSn && (code === 3 || code === null || body.type === "order_status_push")) {
    if (status === "READY_TO_SHIP" || status === "PROCESSED" || status === "PAID") {
      return {
        kind: "sale",
        shopId,
        orderSn,
        rawStatus: status,
      };
    }

    if (status === "TO_RETURN" || status === "IN_CANCEL") {
      return {
        kind: "return",
        shopId,
        orderSn,
        returnSn: `${orderSn}-${status}`,
        rawStatus: status,
      };
    }
  }

  return {
    kind: "ignored",
    shopId,
    orderSn,
    reason: `unhandled_code_${code ?? "none"}_${status || "no_status"}`,
  };
}

/**
 * Handler isolado para eventos Push da Shopee Open Platform V2 (`order_status_push` e `return`/`refund`).
 */
export async function handleShopeeWebhookTelegramAlert(rawPayload: unknown): Promise<void> {
  try {
    if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) return;

    const parsed = parseShopeePushEvent(rawPayload);
    if (parsed.kind === "ignored" || !parsed.shopId) return;

    const store = await resolveConnectedStoreRow("shopee", parsed.shopId);
    if (!store) return;

    const scope: IntegrationScope = {
      userId: store.userId,
      organizationId: store.organizationId,
    };

    const { config } = await loadTelegramAlertConfigForScope(scope);
    if (!config || !config.chat_id.trim()) return;

    const storeAlias = resolveStoreDisplayAlias({
      storeAliases: config.store_aliases,
      platform: "shopee",
      storeId: parsed.shopId,
      fallbackAccountName: store.accountName,
    });

    const shopeeCfg = resolveAccountShopeeConfig(store.metadata);
    const accessToken = shopeeCfg
      ? await getActiveMarketplaceToken("shopee", scope, parsed.shopId)
      : null;

    if (parsed.kind === "sale") {
      if (!config.notify_sales) return;
      if (
        await hasAlreadySentNotification({
          platform: "shopee",
          storeId: parsed.shopId,
          eventType: "sale",
          resourceId: parsed.orderSn,
        })
      ) {
        return;
      }

      let productTitle = `Pedido Shopee #${parsed.orderSn}`;
      let totalQty = 1;
      let totalAmount = 0;
      let shippingCarrier = "Shopee Xpress";

      if (shopeeCfg && accessToken) {
        const detailRes = await shopeeShopGet<{
          order_list?: Array<{
            order_sn?: string;
            total_amount?: number;
            shipping_carrier?: string;
            checkout_shipping_carrier?: string;
            item_list?: Array<{
              item_name?: string;
              model_quantity_purchased?: number;
              model_discounted_price?: number;
            }>;
          }>;
        }>({
          config: shopeeCfg,
          apiPath: "/api/v2/order/get_order_detail",
          accessToken,
          shopId: parsed.shopId,
          query: {
            order_sn_list: parsed.orderSn,
            response_optional_fields:
              "item_list,total_amount,shipping_carrier,checkout_shipping_carrier",
          },
        });

        const ord = detailRes.data?.order_list?.[0];
        if (ord) {
          const items = Array.isArray(ord.item_list) ? ord.item_list : [];
          if (items[0]?.item_name) {
            productTitle =
              items.length > 1
                ? `${items[0].item_name} (+${items.length - 1} item(ns))`
                : String(items[0].item_name);
          }
          if (items.length > 0) {
            totalQty = items.reduce(
              (acc, it) => acc + Math.max(1, Number(it.model_quantity_purchased || 1)),
              0
            );
          }
          const itemsSum = items.reduce(
            (acc, it) =>
              acc +
              Number(it.model_discounted_price || 0) *
                Math.max(1, Number(it.model_quantity_purchased || 1)),
            0
          );
          totalAmount = Number(ord.total_amount ?? itemsSum ?? 0);
          shippingCarrier = String(
            ord.shipping_carrier || ord.checkout_shipping_carrier || "Shopee Xpress"
          );
        }
      } else {
        // Fallback leve na tabela espelho local caso a loja use espelhamento local
        const admin = createSupabaseAdminClient();
        const { data: localRows } = await admin
          .from("shopee_sales_orders")
          .select("product_title, quantity, gross_sale_amount, logistic_type")
          .eq("shop_id", parsed.shopId)
          .eq("order_sn", parsed.orderSn)
          .limit(5);

        if (Array.isArray(localRows) && localRows.length > 0) {
          productTitle = String(localRows[0].product_title || productTitle);
          totalQty = localRows.reduce(
            (acc, r) => acc + Math.max(1, Number(r.quantity || 1)),
            0
          );
          totalAmount = localRows.reduce(
            (acc, r) => acc + Number(r.gross_sale_amount || 0),
            0
          );
          shippingCarrier = String(localRows[0].logistic_type || shippingCarrier);
        }
      }

      const htmlText = formatSaleTelegramHtml({
        storeAlias,
        orderId: parsed.orderSn,
        productTitle,
        quantity: totalQty,
        totalAmount,
        shippingType: shippingCarrier,
      });

      await dispatchIdempotentTelegramEvent({
        scope,
        config,
        platform: "shopee",
        storeId: parsed.shopId,
        eventType: "sale",
        resourceId: parsed.orderSn,
        orderIdForButton: parsed.orderSn,
        htmlText,
      });
      return;
    }

    if (parsed.kind === "return") {
      if (!config.notify_returns) return;
      const resourceId = parsed.returnSn || parsed.orderSn;
      if (
        await hasAlreadySentNotification({
          platform: "shopee",
          storeId: parsed.shopId,
          eventType: "return",
          resourceId,
        })
      ) {
        return;
      }

      let resolvedOrderSn = parsed.orderSn;
      let productTitle = `Pedido Shopee #${parsed.orderSn}`;
      let reason = parsed.reason || "Solicitação de Devolução / Reembolso Shopee";
      let deadlineOrStatus = parsed.rawStatus || "Aguardando análise";

      if (shopeeCfg && accessToken && parsed.returnSn && !parsed.returnSn.includes("-IN_CANCEL")) {
        const retRes = await shopeeShopGet<{
          order_sn?: string;
          reason?: string;
          text_reason?: string;
          status?: string;
          seller_due_date?: number;
          item?: Array<{ name?: string }>;
        }>({
          config: shopeeCfg,
          apiPath: "/api/v2/returns/get_return_detail",
          accessToken,
          shopId: parsed.shopId,
          query: { return_sn: parsed.returnSn },
        });

        if (retRes.ok && retRes.data) {
          if (retRes.data.order_sn) resolvedOrderSn = String(retRes.data.order_sn);
          if (retRes.data.item?.[0]?.name) {
            productTitle = String(retRes.data.item[0].name);
          }
          reason = String(
            retRes.data.text_reason || retRes.data.reason || reason
          );
          const dueTs = Number(retRes.data.seller_due_date || 0);
          const dueStr =
            dueTs > 0
              ? new Date(dueTs * 1000).toLocaleString("pt-BR", {
                  timeZone: "America/Sao_Paulo",
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : null;
          const st = String(retRes.data.status || parsed.rawStatus || "REQUESTED");
          deadlineOrStatus = dueStr ? `${st} • Prazo: ${dueStr}` : st;
        }
      }

      const htmlText = formatReturnTelegramHtml({
        storeAlias,
        orderId: resolvedOrderSn,
        claimId: resourceId,
        productTitle,
        reason,
        deadlineOrStatus,
      });

      await dispatchIdempotentTelegramEvent({
        scope,
        config,
        platform: "shopee",
        storeId: parsed.shopId,
        eventType: "return",
        resourceId,
        orderIdForButton: resolvedOrderSn,
        htmlText,
      });
    }
  } catch (err) {
    console.error(
      "[TelegramAlerts][Shopee] Falha isolada:",
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * Dispara uma mensagem real de teste (Vendas ou Devoluções) a partir da tela de Configurações,
 * retornando feedback explícito de sucesso ou o erro detalhado devolvido pela API do Telegram.
 */
export async function sendTelegramTestAlert(params: {
  chatId: string;
  topicId?: number | null;
  eventType: TelegramAlertEventType;
  sampleStoreAlias?: string;
}): Promise<{ ok: true; messageId: number | null } | { ok: false; error: string }> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!botToken) {
    return {
      ok: false,
      error:
        "Variável de ambiente TELEGRAM_BOT_TOKEN não está configurada no servidor (.env / Vercel).",
    };
  }

  const cleanChatId = params.chatId.trim();
  if (!cleanChatId) {
    return {
      ok: false,
      error: "Informe o Chat ID do Supergrupo (ex: -1001234567890) antes de testar.",
    };
  }

  const alias = params.sampleStoreAlias?.trim() || "ML - CNPJ Matriz (Teste)";
  const sampleOrderId = "2000099999999999";

  const htmlText =
    params.eventType === "sale"
      ? formatSaleTelegramHtml({
          storeAlias: alias,
          orderId: sampleOrderId,
          productTitle: "[TESTE ERP] Kit Película PPF + Solução Aplicadora",
          quantity: 1,
          totalAmount: 149.9,
          shippingType: "Mercado Envios Full",
        })
      : formatReturnTelegramHtml({
          storeAlias: alias,
          orderId: sampleOrderId,
          claimId: "5290000001",
          productTitle: "[TESTE ERP] Kit Película PPF + Solução Aplicadora",
          reason: "Teste de roteamento do tópico de Devoluções / Reclamações",
          deadlineOrStatus: "Reclamação Aberta • Teste de Conectividade OK",
        });

  const orderUrl = buildErpOrderUrl(sampleOrderId, params.eventType);
  return callTelegramSendMessageApi({
    botToken,
    chatId: cleanChatId,
    topicId: params.topicId ?? null,
    htmlText,
    orderUrl,
  });
}
