import { parseSafeMarketplaceUrl } from "../security/url-validator";
import type {
  CloneInitialStatus,
  RequiredCategoryAttributeStatus,
  TargetValidationSummary,
  UnifiedErpLinkContext,
  UnifiedListingAttribute,
  UnifiedListingDraft,
  UnifiedPackageDimensions,
  UnifiedSaleTerm,
} from "../../types/listing-cloner";

const ML_API_BASE = "https://api.mercadolibre.com";

/**
 * Atributos exclusivos de instância/catálogo ou somente-leitura que o Mercado Livre
 * retorna em `GET /items/{id}` mas REJEITA se forem reenviados em `POST /items`.
 */
export const ML_INSTANCE_ONLY_ATTRIBUTE_IDS = new Set<string>([
  "CATALOG_PRODUCT_ID",
  "USER_PRODUCT_ID",
  "PARENT_PK",
  "FAMILY_ID",
  "OFFICIAL_STORE_ID",
  "ITEM_ID",
  "ITEM_CONDITION",
  "SELLER_PACKAGE_HEIGHT",
  "SELLER_PACKAGE_WIDTH",
  "SELLER_PACKAGE_LENGTH",
  "SELLER_PACKAGE_WEIGHT",
  "SELLER_PACKAGE_TYPE",
  "PACKAGE_HEIGHT",
  "PACKAGE_WIDTH",
  "PACKAGE_LENGTH",
  "PACKAGE_WEIGHT",
  "HAS_COMPATIBILITIES",
  "MPN_SOURCE",
  "VISITS",
  "DESCRIPTIVE_TAGS",
  "TAGS",
  "CHANNEL_EXCLUSIVITY",
  "EXCLUSIVE_CHANNEL",
  "SYI_PYMES_ID",
  "DATE_CREATED",
  "LAST_UPDATED",
  "CATALOG_TITLE",
]);

/**
 * Termos de venda (`sale_terms`) seguros para replicar entre contas distintas.
 * Termos internos como `ALL_METHODS_REBATE_PRICE` ou `INVOICE` causam erro 400
 * quando a conta de destino possui regime fiscal/faturamento diferente.
 */
const SAFE_SALE_TERM_IDS = new Set<string>([
  "WARRANTY_TYPE",
  "WARRANTY_TIME",
  "MANUFACTURING_TIME",
]);

export function normalizeMlbItemId(rawId: string): string {
  const clean = rawId.trim().toUpperCase().replace(/^#/, "").replace(/^MLB-/, "MLB");
  if (/^\d+$/.test(clean)) {
    return `MLB${clean}`;
  }
  return clean;
}

function parseMetricFromText(
  raw: string | null | undefined,
  targetUnit: "grams" | "cm"
): number | null {
  if (!raw || typeof raw !== "string") return null;
  const match = raw.trim().replace(",", ".").match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z]+)?/);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = (match[2] || "").toLowerCase();

  if (targetUnit === "grams") {
    if (unit === "kg") return Math.round(num * 1000);
    if (unit === "mg") return Math.max(1, Math.round(num / 1000));
    return Math.round(num);
  }

  if (unit === "mm") return Number((num / 10).toFixed(1));
  if (unit === "m") return Number((num * 100).toFixed(1));
  return Number(num.toFixed(1));
}

export function extractDimensionsFromMlAttributes(
  rawAttrs: Array<{ id?: string; value_name?: string | null }>
): UnifiedPackageDimensions {
  const findAttr = (ids: string[]) =>
    rawAttrs.find((a) => a.id && ids.includes(a.id.toUpperCase()))?.value_name ?? null;

  const weightGrams = parseMetricFromText(
    findAttr(["SELLER_PACKAGE_WEIGHT", "PACKAGE_WEIGHT", "WEIGHT"]),
    "grams"
  );
  const lengthCm = parseMetricFromText(
    findAttr(["SELLER_PACKAGE_LENGTH", "PACKAGE_LENGTH", "LENGTH", "DEPTH"]),
    "cm"
  );
  const widthCm = parseMetricFromText(
    findAttr(["SELLER_PACKAGE_WIDTH", "PACKAGE_WIDTH", "WIDTH"]),
    "cm"
  );
  const heightCm = parseMetricFromText(
    findAttr(["SELLER_PACKAGE_HEIGHT", "PACKAGE_HEIGHT", "HEIGHT"]),
    "cm"
  );

  return {
    weight_grams: weightGrams,
    length_cm: lengthCm,
    width_cm: widthCm,
    height_cm: heightCm,
    source:
      weightGrams || lengthCm || widthCm || heightCm ? "marketplace_attributes" : "manual",
  };
}

export function sanitizeMlAttributesForClone(
  rawAttrs: Array<{
    id?: string;
    name?: string;
    value_id?: string | null;
    value_name?: string | null;
    tags?: Record<string, unknown>;
  }>
): {
  cleanAttributes: UnifiedListingAttribute[];
  filteredOutIds: string[];
} {
  const cleanAttributes: UnifiedListingAttribute[] = [];
  const filteredOutIds: string[] = [];
  const seenIds = new Set<string>();

  for (const attr of rawAttrs) {
    const id = typeof attr.id === "string" ? attr.id.trim().toUpperCase() : "";
    if (!id) continue;

    const tags = attr.tags && typeof attr.tags === "object" ? attr.tags : {};
    if (
      ML_INSTANCE_ONLY_ATTRIBUTE_IDS.has(id) ||
      tags.read_only === true ||
      tags.hidden === true
    ) {
      filteredOutIds.push(id);
      continue;
    }

    const valueName =
      attr.value_name !== undefined && attr.value_name !== null
        ? String(attr.value_name).trim()
        : "";
    const valueId =
      attr.value_id !== undefined && attr.value_id !== null && String(attr.value_id).trim() !== ""
        ? String(attr.value_id).trim()
        : null;

    if (!valueName && valueId !== "-1") {
      continue;
    }

    if (seenIds.has(id)) continue;
    seenIds.add(id);

    cleanAttributes.push({
      id,
      name: typeof attr.name === "string" && attr.name.trim() ? attr.name.trim() : id,
      value_id: valueId,
      value_name: valueName || null,
    });
  }

  return { cleanAttributes, filteredOutIds };
}

export function extractHighResPictures(
  pictures?: Array<{ secure_url?: string; url?: string }>,
  fallbackThumbnail?: string | null
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const pic of pictures ?? []) {
    const rawCandidate = (pic.secure_url || pic.url || "").trim().replace(/^http:\/\//i, "https://");
    const validated = parseSafeMarketplaceUrl(rawCandidate, { platform: "mercadolivre" });
    if (validated && !seen.has(validated.toString())) {
      seen.add(validated.toString());
      urls.push(validated.toString());
    }
    if (urls.length >= 12) break;
  }

  if (urls.length === 0 && fallbackThumbnail) {
    const upgraded = fallbackThumbnail
      .trim()
      .replace(/^http:\/\//i, "https://")
      .replace(/-[IVS]\.(jpg|jpeg|webp|png)$/i, "-O.$1");
    const validated = parseSafeMarketplaceUrl(upgraded, { platform: "mercadolivre" });
    if (validated) urls.push(validated.toString());
  }

  return urls;
}

async function mlGetJson<T = Record<string, any>>(
  path: string,
  accessToken?: string | null
): Promise<{ ok: boolean; status: number; data: T | null; rawError?: any }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const res = await fetch(`${ML_API_BASE}${path}`, {
    method: "GET",
    headers,
    cache: "no-store",
  });

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    return { ok: false, status: res.status, data: null, rawError: body };
  }
  return { ok: true, status: res.status, data: body as T };
}

export function formatMercadoLivreApiError(payload: any, httpStatus?: number): {
  code: string;
  message: string;
  details: string[];
} {
  if (!payload || typeof payload !== "object") {
    return {
      code: `ml_http_${httpStatus || 500}`,
      message: `Erro de comunicação com o Mercado Livre (HTTP ${httpStatus || 500}).`,
      details: [],
    };
  }

  const code = String(payload.error || payload.code || `ml_http_${httpStatus || 400}`);
  const rawCauses = Array.isArray(payload.cause) ? payload.cause : [];
  const details: string[] = [];

  for (const c of rawCauses) {
    if (!c) continue;
    if (typeof c === "string") {
      details.push(c);
      continue;
    }
    const cCode = String(c.code || "");
    const cMsg = String(c.message || "");
    if (cCode.includes("missing_required") || cMsg.includes("required")) {
      details.push(`Atributo obrigatório pendente: ${cMsg || cCode}`);
    } else if (cCode.includes("title") && cCode.includes("length")) {
      details.push("O título excede o limite de 60 caracteres permitido nesta categoria do Mercado Livre.");
    } else if (cMsg) {
      details.push(cCode ? `[${cCode}] ${cMsg}` : cMsg);
    }
  }

  const rawMessage =
    typeof payload.message === "string" ? payload.message.trim() : "";
  const isPolicyUnauthorized =
    httpStatus === 403 ||
    String(payload.blocked_by || "").toLowerCase() === "policyagent" ||
    rawMessage.toLowerCase().includes("policy returned unauthorized");

  if (isPolicyUnauthorized) {
    return {
      code: "ml_policy_unauthorized",
      message:
        "Permissão de escrita bloqueada pelo Mercado Livre (PolicyAgent: UNAUTHORIZED).",
      details: [
        "1. No Mercado Livre DevCenter (Minhas Aplicações → Editar App → Publicação e sincronização), habilite 'Leitura e Escrita' e salve.",
        "2. Depois, acesse 'Configurações & APIs' neste ERP e clique em 'Reconectar' na loja destino para gerar um novo token com escopo de escrita (write).",
        "3. Confirme também se a conta destino possui endereço/dados fiscais ativos no Mercado Livre para publicar anúncios.",
      ],
    };
  }

  if (httpStatus === 401 || code === "invalid_token" || code === "unauthorized") {
    return {
      code: "invalid_token",
      message:
        "Token da conta de destino inválido ou expirado no Mercado Livre. Reconecte a conta em Configurações.",
      details,
    };
  }

  const baseMessage =
    details[0] ||
    (rawMessage
      ? rawMessage
      : "O Mercado Livre recusou a publicação do anúncio. Revise os campos destacados.");

  return {
    code,
    message: baseMessage,
    details,
  };
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractDescriptionText(data: any): string {
  if (!data) return "";
  if (Array.isArray(data)) {
    for (const entry of data) {
      const candidate = extractDescriptionText(entry);
      if (candidate) return candidate;
    }
    return "";
  }
  if (typeof data.plain_text === "string" && data.plain_text.trim()) {
    return data.plain_text.trim();
  }
  if (typeof data.text === "string" && data.text.trim()) {
    return stripHtmlToPlainText(data.text);
  }
  return "";
}

async function fetchMercadoLivreDescriptionResilient(params: {
  itemId: string;
  parentItemId?: string | null;
  sourceAccessToken?: string | null;
  fallbackAccessToken?: string | null;
}): Promise<string> {
  const candidateTokens: Array<string | null> = [];
  if (params.sourceAccessToken) candidateTokens.push(params.sourceAccessToken);
  if (
    params.fallbackAccessToken &&
    params.fallbackAccessToken !== params.sourceAccessToken
  ) {
    candidateTokens.push(params.fallbackAccessToken);
  }
  candidateTokens.push(null);

  const candidatePaths = [
    `/items/${encodeURIComponent(params.itemId)}/description`,
    `/items/${encodeURIComponent(params.itemId)}/descriptions`,
  ];
  if (params.parentItemId && params.parentItemId !== params.itemId) {
    candidatePaths.push(`/items/${encodeURIComponent(params.parentItemId)}/description`);
  }

  for (const path of candidatePaths) {
    for (const token of candidateTokens) {
      const res = await mlGetJson<any>(path, token);
      if (res.ok && res.data) {
        const text = extractDescriptionText(res.data);
        if (text) return text;
      }
      // Se 404 explícito na rota atual, pula para o próximo path candidato
      if (res.status === 404) break;
    }
  }

  return "";
}

export async function fetchMercadoLivreSourceDraft(params: {
  itemId: string;
  sourceAccessToken?: string | null;
  fallbackAccessToken?: string | null;
  sourceAccountId?: string | null;
  sourceSellerId?: string | null;
  sourceStoreName?: string | null;
  erpContext?: UnifiedErpLinkContext | null;
  erpDimensions?: UnifiedPackageDimensions | null;
}): Promise<UnifiedListingDraft> {
  const normalizedId = normalizeMlbItemId(params.itemId);

  let itemRes = await mlGetJson<Record<string, any>>(
    `/items/${encodeURIComponent(normalizedId)}?include_attributes=all`,
    params.sourceAccessToken
  );

  // Caso o token da conta falhe, tenta fallback com outro token online e depois público
  if (!itemRes.ok && params.fallbackAccessToken && params.fallbackAccessToken !== params.sourceAccessToken) {
    itemRes = await mlGetJson<Record<string, any>>(
      `/items/${encodeURIComponent(normalizedId)}?include_attributes=all`,
      params.fallbackAccessToken
    );
  }
  if (!itemRes.ok && (params.sourceAccessToken || params.fallbackAccessToken)) {
    itemRes = await mlGetJson<Record<string, any>>(
      `/items/${encodeURIComponent(normalizedId)}?include_attributes=all`,
      null
    );
  }

  if (!itemRes.ok || !itemRes.data) {
    const formatted = formatMercadoLivreApiError(itemRes.rawError, itemRes.status);
    throw new Error(
      `Não foi possível extrair os dados do anúncio ${normalizedId}: ${formatted.message}`
    );
  }

  const item = itemRes.data;
  const [plainDescription, catRes] = await Promise.all([
    fetchMercadoLivreDescriptionResilient({
      itemId: normalizedId,
      parentItemId: item.parent_item_id ? String(item.parent_item_id) : null,
      sourceAccessToken: params.sourceAccessToken,
      fallbackAccessToken: params.fallbackAccessToken,
    }),
    item.category_id
      ? mlGetJson<{ id?: string; name?: string }>(
          `/categories/${encodeURIComponent(String(item.category_id))}`,
          null
        )
      : Promise.resolve({ ok: false, status: 0, data: null }),
  ]);

  const rawAttrs = Array.isArray(item.attributes) ? item.attributes : [];
  const { cleanAttributes, filteredOutIds } = sanitizeMlAttributesForClone(rawAttrs);

  const skuFromAttr =
    rawAttrs.find((a: any) => a?.id === "SELLER_SKU" || a?.id === "SKU")?.value_name ||
    item.seller_custom_field ||
    item.variations?.[0]?.seller_custom_field ||
    params.erpContext?.product_sku ||
    null;

  const saleTerms: UnifiedSaleTerm[] = (Array.isArray(item.sale_terms) ? item.sale_terms : [])
    .filter((t: any) => t?.id && SAFE_SALE_TERM_IDS.has(String(t.id).toUpperCase()) && t?.value_name)
    .map((t: any) => ({
      id: String(t.id).toUpperCase(),
      name: typeof t.name === "string" ? t.name : String(t.id),
      value_id: t.value_id ? String(t.value_id) : null,
      value_name: String(t.value_name),
    }));

  const mlDims = extractDimensionsFromMlAttributes(rawAttrs);
  const resolvedDims: UnifiedPackageDimensions =
    params.erpDimensions &&
    (params.erpDimensions.weight_grams ||
      params.erpDimensions.length_cm ||
      params.erpDimensions.width_cm ||
      params.erpDimensions.height_cm)
      ? params.erpDimensions
      : mlDims;

  const listingTypeRaw = String(item.listing_type_id || "gold_special").toLowerCase();
  const listingType: "gold_special" | "gold_pro" = listingTypeRaw.includes("gold_pro")
    ? "gold_pro"
    : "gold_special";

  const conditionRaw = String(item.condition || "new").toLowerCase();
  const condition: "new" | "used" | "not_specified" =
    conditionRaw === "used"
      ? "used"
      : conditionRaw === "not_specified"
      ? "not_specified"
      : "new";

  const basePrice = Number(item.base_price || item.price || 0);
  const availableQty = Math.max(1, Number(item.available_quantity || 1));

  return {
    source_platform: "mercadolivre",
    source_listing_id: String(item.id || normalizedId),
    source_account_id: params.sourceAccountId ?? null,
    source_seller_id: item.seller_id ? String(item.seller_id) : params.sourceSellerId ?? null,
    source_store_name: params.sourceStoreName ?? null,
    source_permalink: item.permalink ? String(item.permalink) : null,
    title: String(item.title || item.family_name || "").trim(),
    family_name: item.family_name ? String(item.family_name).trim() : null,
    is_user_product_model: Boolean(item.user_product_id || item.family_name),
    sku: skuFromAttr ? String(skuFromAttr).trim() : null,
    price: basePrice > 0 ? basePrice : 1,
    available_quantity: availableQty,
    category_id: String(item.category_id || ""),
    category_name: catRes.data?.name ? String(catRes.data.name) : null,
    domain_id: item.domain_id ? String(item.domain_id) : null,
    listing_type_id: listingType,
    condition,
    currency_id: String(item.currency_id || "BRL"),
    free_shipping: Boolean(item.shipping?.free_shipping),
    plain_text_description: plainDescription,
    pictures: extractHighResPictures(item.pictures, item.thumbnail),
    attributes: cleanAttributes,
    filtered_out_attribute_ids: filteredOutIds,
    sale_terms: saleTerms,
    package_dimensions: resolvedDims,
    erp_context: params.erpContext ?? null,
  };
}

export async function validateMercadoLivreTargetCategory(params: {
  categoryId: string;
  draftAttributes: UnifiedListingAttribute[];
  targetAccountId?: string | null;
  targetStoreName?: string | null;
  accessToken?: string | null;
}): Promise<TargetValidationSummary> {
  const cleanCategoryId = params.categoryId.trim().toUpperCase();
  const warnings: string[] = [];

  if (!cleanCategoryId) {
    return {
      target_platform: "mercadolivre",
      target_account_id: params.targetAccountId ?? null,
      target_store_name: params.targetStoreName ?? null,
      category_id: "",
      category_name: null,
      all_required_complete: false,
      missing_required_count: 1,
      required_attributes: [],
      read_only_attribute_ids: [],
      warnings: ["Categoria do Mercado Livre não informada."],
    };
  }

  const [catInfoRes, catAttrsRes] = await Promise.all([
    mlGetJson<{ id?: string; name?: string; settings?: Record<string, any> }>(
      `/categories/${encodeURIComponent(cleanCategoryId)}`,
      null
    ),
    mlGetJson<Array<Record<string, any>>>(
      `/categories/${encodeURIComponent(cleanCategoryId)}/attributes`,
      params.accessToken ?? null
    ).then((r) =>
      !r.ok && params.accessToken
        ? mlGetJson<Array<Record<string, any>>>(
            `/categories/${encodeURIComponent(cleanCategoryId)}/attributes`,
            null
          )
        : r
    ),
  ]);

  const categoryName = catInfoRes.data?.name ? String(catInfoRes.data.name) : null;
  const rawCategoryAttrs = Array.isArray(catAttrsRes.data) ? catAttrsRes.data : [];

  if (!catInfoRes.ok && catInfoRes.status === 404) {
    warnings.push(
      `Categoria ${cleanCategoryId} não encontrada no Mercado Livre. Verifique se o código MLB da categoria está correto.`
    );
  } else if (!catAttrsRes.ok) {
    warnings.push(
      `Não foi possível consultar os atributos da categoria ${cleanCategoryId} no momento (HTTP ${catAttrsRes.status}).`
    );
  }

  const draftById = new Map<string, UnifiedListingAttribute>();
  for (const a of params.draftAttributes) {
    draftById.set(a.id.toUpperCase(), a);
  }

  const readOnlyIds: string[] = [];
  const requiredStatuses: RequiredCategoryAttributeStatus[] = [];

  for (const meta of rawCategoryAttrs) {
    const id = typeof meta?.id === "string" ? meta.id.trim().toUpperCase() : "";
    if (!id) continue;

    const tags = meta.tags && typeof meta.tags === "object" ? meta.tags : {};
    if (tags.read_only === true || tags.hidden === true) {
      readOnlyIds.push(id);
      continue;
    }

    if (ML_INSTANCE_ONLY_ATTRIBUTE_IDS.has(id)) {
      continue;
    }

    const isRequired =
      tags.required === true ||
      tags.catalog_required === true ||
      tags.new_required === true;

    if (!isRequired) continue;

    const existing = draftById.get(id);
    const currentValue = existing?.value_name?.trim() || "";
    const filled = currentValue.length > 0 || existing?.value_id === "-1";

    const allowedValues = Array.isArray(meta.values)
      ? meta.values
          .slice(0, 60)
          .filter((v: any) => v?.id && v?.name)
          .map((v: any) => ({ id: String(v.id), name: String(v.name) }))
      : undefined;

    requiredStatuses.push({
      id,
      name: typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : id,
      value_type: typeof meta.value_type === "string" ? meta.value_type : "string",
      required: true,
      filled,
      current_value: currentValue,
      value_id: existing?.value_id ?? null,
      allowed_values: allowedValues && allowedValues.length > 0 ? allowedValues : undefined,
      hint: typeof meta.hint === "string" ? meta.hint : null,
    });
  }

  const missingCount = requiredStatuses.filter((r) => !r.filled).length;

  return {
    target_platform: "mercadolivre",
    target_account_id: params.targetAccountId ?? null,
    target_store_name: params.targetStoreName ?? null,
    category_id: cleanCategoryId,
    category_name: categoryName,
    all_required_complete: missingCount === 0,
    missing_required_count: missingCount,
    required_attributes: requiredStatuses,
    read_only_attribute_ids: readOnlyIds,
    warnings,
  };
}

function isUserProductsFamilyNameError(payload: any): boolean {
  const rawStr = JSON.stringify(payload || {}).toLowerCase();
  return (
    rawStr.includes("family_name") ||
    rawStr.includes("user_product") ||
    rawStr.includes("item.title.invalid") ||
    rawStr.includes("title is not modifiable") ||
    rawStr.includes("title is not allowed")
  );
}

export async function publishMercadoLivreClone(params: {
  accessToken: string;
  title: string;
  sku?: string | null;
  price: number;
  available_quantity: number;
  category_id: string;
  listing_type_id: "gold_special" | "gold_pro";
  condition: "new" | "used" | "not_specified";
  free_shipping?: boolean;
  plain_text_description: string;
  pictures: string[];
  attributes: UnifiedListingAttribute[];
  sale_terms?: UnifiedSaleTerm[];
  initial_status: CloneInitialStatus;
  readOnlyAttributeIds?: string[];
}): Promise<{
  ok: boolean;
  createdExternalId?: string;
  createdPermalink?: string;
  sentPayload: Record<string, unknown>;
  rawResponse: unknown;
  warnings: string[];
  errorCode?: string;
  errorMessage?: string;
  errorDetails?: string[];
}> {
  const warnings: string[] = [];
  const readOnlySet = new Set(
    (params.readOnlyAttributeIds ?? []).map((id) => id.trim().toUpperCase())
  );

  // Valida todas as URLs de foto antes de enviar
  const safePictures = params.pictures
    .map((u) => parseSafeMarketplaceUrl(u, { platform: "mercadolivre" })?.toString() ?? null)
    .filter((u): u is string => Boolean(u))
    .slice(0, 12);

  if (safePictures.length === 0) {
    return {
      ok: false,
      sentPayload: {},
      rawResponse: null,
      warnings,
      errorCode: "invalid_pictures",
      errorMessage: "Nenhuma imagem HTTPS válida do Mercado Livre foi informada para publicação.",
    };
  }

  // Monta atributos limpos + injeta SELLER_SKU quando informado
  const attrMap = new Map<string, { id: string; value_id?: string; value_name: string | null }>();
  for (const attr of params.attributes) {
    const id = attr.id.trim().toUpperCase();
    if (!id || ML_INSTANCE_ONLY_ATTRIBUTE_IDS.has(id) || readOnlySet.has(id)) continue;
    const valName = attr.value_name?.trim() || "";
    if (!valName && attr.value_id !== "-1") continue;

    attrMap.set(id, {
      id,
      ...(attr.value_id === "-1" ? { value_id: "-1", value_name: null } : { value_name: valName }),
    });
  }

  if (params.sku && params.sku.trim()) {
    attrMap.set("SELLER_SKU", {
      id: "SELLER_SKU",
      value_name: params.sku.trim(),
    });
  }

  const cleanSaleTerms = (params.sale_terms ?? [])
    .filter((t) => SAFE_SALE_TERM_IDS.has(t.id.toUpperCase()) && t.value_name?.trim())
    .map((t) => ({
      id: t.id.toUpperCase(),
      value_name: t.value_name!.trim(),
    }));

  const cleanTitle = params.title.trim().slice(0, 60);

  const baseBody: Record<string, unknown> = {
    category_id: params.category_id.trim().toUpperCase(),
    price: Number(params.price.toFixed(2)),
    currency_id: "BRL",
    available_quantity: Math.max(1, Math.floor(params.available_quantity)),
    buying_mode: "buy_it_now",
    condition: params.condition,
    listing_type_id: params.listing_type_id,
    pictures: safePictures.map((source) => ({ source })),
    attributes: Array.from(attrMap.values()),
    ...(cleanSaleTerms.length > 0 ? { sale_terms: cleanSaleTerms } : {}),
    ...(params.free_shipping === true
      ? {
          shipping: {
            mode: "me2",
            free_shipping: true,
          },
        }
      : {}),
  };

  let sentPayload: Record<string, unknown> = {
    ...baseBody,
    title: cleanTitle,
  };

  let createRes = await fetch(`${ML_API_BASE}/items`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(sentPayload),
    cache: "no-store",
  });

  let createBody = await createRes.json().catch(() => null);

  // Adaptação automática User Products: se a conta destino exigir `family_name` no lugar de `title`, refaz envio
  if (!createRes.ok && createRes.status === 400 && isUserProductsFamilyNameError(createBody)) {
    const userProductsPayload: Record<string, unknown> = {
      ...baseBody,
      family_name: cleanTitle,
    };
    sentPayload = userProductsPayload;

    createRes = await fetch(`${ML_API_BASE}/items`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(userProductsPayload),
      cache: "no-store",
    });
    createBody = await createRes.json().catch(() => null);

    if (createRes.ok) {
      warnings.push(
        "Conta de destino opera no modelo User Products: anúncio publicado automaticamente com family_name."
      );
    }
  }

  if (!createRes.ok || !createBody?.id) {
    const formatted = formatMercadoLivreApiError(createBody, createRes.status);
    return {
      ok: false,
      sentPayload,
      rawResponse: createBody,
      warnings,
      errorCode: formatted.code,
      errorMessage: formatted.message,
      errorDetails: formatted.details,
    };
  }

  const createdMlbId = String(createBody.id);
  const createdPermalink =
    (typeof createBody.permalink === "string" && createBody.permalink) ||
    `https://produto.mercadolivre.com.br/${createdMlbId.replace(/^MLB(\d+)/i, "MLB-$1")}`;

  // 2. Publica a descrição em texto plano em `POST /items/{id}/description`
  const cleanDescription = params.plain_text_description.trim();
  if (cleanDescription.length > 0) {
    const descRes = await fetch(
      `${ML_API_BASE}/items/${encodeURIComponent(createdMlbId)}/description`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ plain_text: cleanDescription }),
        cache: "no-store",
      }
    );

    if (!descRes.ok) {
      const descErr = await descRes.json().catch(() => null);
      const formattedDescErr = formatMercadoLivreApiError(descErr, descRes.status);
      warnings.push(
        `Anúncio ${createdMlbId} criado, mas a descrição exigiu revisão: ${formattedDescErr.message}`
      );
    }
  }

  // 3. Se o usuário solicitou criar como Pausado, aplica `PUT /items/{id}` `{ status: "paused" }`
  if (params.initial_status === "paused" && createBody.status !== "paused") {
    const pauseRes = await fetch(`${ML_API_BASE}/items/${encodeURIComponent(createdMlbId)}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "paused" }),
      cache: "no-store",
    });

    if (!pauseRes.ok) {
      warnings.push(
        `Anúncio ${createdMlbId} criado, porém o Mercado Livre manteve o status inicial padrão (${createBody.status || "active"}).`
      );
    }
  }

  return {
    ok: true,
    createdExternalId: createdMlbId,
    createdPermalink,
    sentPayload,
    rawResponse: createBody,
    warnings,
  };
}
