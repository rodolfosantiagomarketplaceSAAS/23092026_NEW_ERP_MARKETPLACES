import {
  shopeeShopGet,
  signShopeeV2Request,
  type ShopeeConfig,
} from "../integrations/shopee/oauth";
import { parseSafeMarketplaceUrl } from "../security/url-validator";
import type {
  CloneInitialStatus,
  RequiredCategoryAttributeStatus,
  ShopeeCategoryRecommendation,
  ShopeeLogisticsChannelOption,
  TargetValidationSummary,
  UnifiedListingAttribute,
  UnifiedPackageDimensions,
} from "../../types/listing-cloner";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB Shopee media_space limit
const IMAGE_DOWNLOAD_TIMEOUT_MS = 12_000;

export async function shopeeShopPostJson<T = Record<string, any>>(params: {
  config: ShopeeConfig;
  apiPath: string;
  accessToken: string;
  shopId: string | number;
  body: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  rawPayload: any;
  errorCode?: string;
  message?: string;
}> {
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeV2Request({
    partnerId: params.config.partnerId,
    partnerKey: params.config.partnerKey,
    apiPath: params.apiPath,
    timestamp,
    accessToken: params.accessToken,
    shopId: params.shopId,
  });

  const url = new URL(`${params.config.apiBase}${params.apiPath}`);
  url.searchParams.set("partner_id", String(params.config.partnerId));
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("access_token", params.accessToken);
  url.searchParams.set("shop_id", String(params.shopId));
  url.searchParams.set("sign", sign);

  const res = await fetch(url.toString(), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params.body),
    cache: "no-store",
  });

  const payload = await res.json().catch(() => null);
  const errCode = payload?.error ? String(payload.error) : "";
  if (!res.ok || errCode) {
    return {
      ok: false,
      status: res.status,
      data: null,
      rawPayload: payload,
      errorCode: errCode || `shopee_http_${res.status}`,
      message: payload?.message ? String(payload.message) : undefined,
    };
  }

  return {
    ok: true,
    status: res.status,
    data: (payload?.response ?? payload) as T,
    rawPayload: payload,
  };
}

/**
 * Baixa a imagem em memória a partir de uma URL validada (anti-SSRF) do Mercado Livre
 * e envia via `multipart/form-data` para `POST /api/v2/media_space/upload_image` da Shopee V2.
 */
export async function uploadExternalImageToShopeeMediaSpace(params: {
  config: ShopeeConfig;
  accessToken: string;
  shopId: string | number;
  imageUrl: string;
}): Promise<{ ok: boolean; imageId?: string; error?: string }> {
  const safeUrl = parseSafeMarketplaceUrl(params.imageUrl, { platform: "any" });
  if (!safeUrl) {
    return {
      ok: false,
      error: `URL de imagem bloqueada pela política anti-SSRF: ${params.imageUrl}`,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), IMAGE_DOWNLOAD_TIMEOUT_MS);

  let imageBuffer: ArrayBuffer;
  let contentType = "image/jpeg";

  try {
    const imgRes = await fetch(safeUrl.toString(), {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    });

    if (!imgRes.ok) {
      return {
        ok: false,
        error: `Falha ao baixar imagem da origem (HTTP ${imgRes.status}).`,
      };
    }

    const headerType = imgRes.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (headerType && headerType.startsWith("image/")) {
      contentType = headerType;
    }

    imageBuffer = await imgRes.arrayBuffer();
    if (imageBuffer.byteLength === 0 || imageBuffer.byteLength > MAX_IMAGE_BYTES) {
      return {
        ok: false,
        error: "Tamanho da imagem inválido ou superior ao limite de 10 MB da Shopee.",
      };
    }
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Erro ao transferir imagem de origem: ${err.message}`
          : "Erro ao transferir imagem de origem.",
    };
  } finally {
    clearTimeout(timeout);
  }

  const apiPath = "/api/v2/media_space/upload_image";
  const ext = contentType.includes("png") ? "png" : "jpg";

  const attemptUpload = async (includeShopAuth: boolean) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = signShopeeV2Request({
      partnerId: params.config.partnerId,
      partnerKey: params.config.partnerKey,
      apiPath,
      timestamp,
      ...(includeShopAuth
        ? { accessToken: params.accessToken, shopId: params.shopId }
        : {}),
    });

    const uploadUrl = new URL(`${params.config.apiBase}${apiPath}`);
    uploadUrl.searchParams.set("partner_id", String(params.config.partnerId));
    uploadUrl.searchParams.set("timestamp", String(timestamp));
    uploadUrl.searchParams.set("sign", sign);
    if (includeShopAuth) {
      uploadUrl.searchParams.set("access_token", params.accessToken);
      uploadUrl.searchParams.set("shop_id", String(params.shopId));
    }

    const formData = new FormData();
    formData.append("scene", "normal");
    formData.append(
      "image",
      new Blob([imageBuffer], { type: contentType }),
      `listing-image.${ext}`
    );

    const res = await fetch(uploadUrl.toString(), {
      method: "POST",
      body: formData,
      cache: "no-store",
    });

    const payload = await res.json().catch(() => null);
    return { res, payload };
  };

  // Shopee V2: media_space/upload_image usa assinatura Public API, com fallback Shop API conforme região/gateway
  let { res, payload } = await attemptUpload(false);
  if ((!res.ok || payload?.error) && params.accessToken) {
    const retry = await attemptUpload(true);
    if (retry.res.ok && !retry.payload?.error) {
      res = retry.res;
      payload = retry.payload;
    }
  }

  const imageId =
    payload?.response?.image_info?.image_id ||
    payload?.image_info?.image_id ||
    null;

  if (!res.ok || payload?.error || !imageId) {
    return {
      ok: false,
      error:
        payload?.message ||
        payload?.error ||
        `Shopee recusou upload de mídia (HTTP ${res.status}).`,
    };
  }

  return { ok: true, imageId: String(imageId) };
}

export async function recommendShopeeCategories(params: {
  config: ShopeeConfig;
  accessToken: string;
  shopId: string | number;
  title: string;
}): Promise<ShopeeCategoryRecommendation[]> {
  const res = await shopeeShopGet<{ category_id?: number[] }>({
    config: params.config,
    apiPath: "/api/v2/product/category_recommend",
    accessToken: params.accessToken,
    shopId: params.shopId,
    query: {
      item_name: params.title.trim().slice(0, 120),
    },
  });

  if (!res.ok || !Array.isArray(res.data?.category_id)) {
    return [];
  }

  return res.data.category_id
    .filter((id) => Number.isFinite(Number(id)) && Number(id) > 0)
    .slice(0, 6)
    .map((id) => ({
      category_id: Number(id),
      category_name: `Categoria Shopee #${id}`,
    }));
}

export async function fetchShopeeLogisticsChannels(params: {
  config: ShopeeConfig;
  accessToken: string;
  shopId: string | number;
}): Promise<ShopeeLogisticsChannelOption[]> {
  const res = await shopeeShopGet<{
    logistics_channel_list?: Array<{
      logistics_channel_id?: number;
      logistics_channel_name?: string;
      enabled?: boolean;
      mask_channel_id?: number;
    }>;
  }>({
    config: params.config,
    apiPath: "/api/v2/logistics/get_channel_list",
    accessToken: params.accessToken,
    shopId: params.shopId,
  });

  if (!res.ok || !Array.isArray(res.data?.logistics_channel_list)) {
    return [];
  }

  return res.data.logistics_channel_list
    .filter((ch) => ch.logistics_channel_id && (!ch.mask_channel_id || ch.mask_channel_id === 0))
    .map((ch) => ({
      logistics_channel_id: Number(ch.logistics_channel_id),
      logistics_channel_name: String(
        ch.logistics_channel_name || `Canal #${ch.logistics_channel_id}`
      ),
      enabled: Boolean(ch.enabled),
    }));
}

export async function validateShopeeTargetCategory(params: {
  config: ShopeeConfig | null;
  accessToken: string | null;
  shopId: string;
  targetAccountId: string;
  targetStoreName: string;
  title: string;
  requestedCategoryId?: string | null;
  draftAttributes: UnifiedListingAttribute[];
  packageDimensions: UnifiedPackageDimensions;
}): Promise<TargetValidationSummary> {
  const warnings: string[] = [];

  if (!params.config || !params.accessToken) {
    return {
      target_platform: "shopee",
      target_account_id: params.targetAccountId,
      target_store_name: params.targetStoreName,
      category_id: params.requestedCategoryId || "",
      category_name: null,
      all_required_complete: false,
      missing_required_count: 1,
      required_attributes: [],
      read_only_attribute_ids: [],
      warnings: [
        "Esta loja Shopee está em modo planilha ou sem credenciais OAuth V2 ativas (SHOPEE_PARTNER_ID / Partner Key). Conecte via API OAuth V2 em Configurações para publicar diretamente.",
      ],
    };
  }

  const [recommended, channels] = await Promise.all([
    recommendShopeeCategories({
      config: params.config,
      accessToken: params.accessToken,
      shopId: params.shopId,
      title: params.title,
    }).catch(() => []),
    fetchShopeeLogisticsChannels({
      config: params.config,
      accessToken: params.accessToken,
      shopId: params.shopId,
    }).catch(() => []),
  ]);

  const numericRequested =
    params.requestedCategoryId && /^\d+$/.test(params.requestedCategoryId.trim())
      ? params.requestedCategoryId.trim()
      : "";

  const effectiveCategoryId =
    numericRequested || (recommended[0] ? String(recommended[0].category_id) : "");

  const requiredStatuses: RequiredCategoryAttributeStatus[] = [];

  if (effectiveCategoryId) {
    const attrRes = await shopeeShopGet<{
      list?: Array<{
        category_id?: number;
        attribute_tree?: Array<{
          attribute_id?: number;
          mandatory?: boolean;
          name?: string;
          attribute_value_list?: Array<{ value_id?: number; name?: string; display_value_name?: string }>;
        }>;
      }>;
    }>({
      config: params.config,
      apiPath: "/api/v2/product/get_attribute_tree",
      accessToken: params.accessToken,
      shopId: params.shopId,
      query: {
        category_id_list: effectiveCategoryId,
        language: "pt-BR",
      },
    });

    const tree = attrRes.data?.list?.[0]?.attribute_tree ?? [];
    const draftByNameOrId = new Map<string, UnifiedListingAttribute>();
    for (const a of params.draftAttributes) {
      draftByNameOrId.set(a.id.toUpperCase(), a);
      if (a.name) draftByNameOrId.set(a.name.trim().toUpperCase(), a);
    }

    for (const attr of tree) {
      if (!attr.mandatory || !attr.attribute_id) continue;
      const idStr = String(attr.attribute_id);
      const attrName = String(attr.name || `Atributo #${idStr}`);
      const matched =
        draftByNameOrId.get(idStr) || draftByNameOrId.get(attrName.toUpperCase());
      const currentVal = matched?.value_name?.trim() || "";

      requiredStatuses.push({
        id: idStr,
        name: attrName,
        required: true,
        filled: currentVal.length > 0,
        current_value: currentVal,
        value_id: matched?.value_id ?? null,
        allowed_values: Array.isArray(attr.attribute_value_list)
          ? attr.attribute_value_list.slice(0, 60).map((v) => ({
              id: String(v.value_id ?? ""),
              name: String(v.display_value_name || v.name || ""),
            }))
          : undefined,
      });
    }
  } else {
    warnings.push(
      "Informe o ID numérico da categoria da Shopee para validar atributos específicos."
    );
  }

  const dims = params.packageDimensions;
  if (
    !dims.weight_grams ||
    dims.weight_grams <= 0 ||
    !dims.length_cm ||
    !dims.width_cm ||
    !dims.height_cm
  ) {
    warnings.push(
      "A Shopee exige Peso (g/kg) e Dimensões da embalagem (Comprimento, Largura e Altura em cm) antes de publicar."
    );
  }

  const enabledChannels = channels.filter((c) => c.enabled);
  if (channels.length > 0 && enabledChannels.length === 0) {
    warnings.push(
      "Nenhum canal logístico habilitado foi encontrado nesta conta Shopee. Ative ao menos uma transportadora no Central do Vendedor Shopee."
    );
  }

  const missingCount = requiredStatuses.filter((r) => !r.filled).length;

  return {
    target_platform: "shopee",
    target_account_id: params.targetAccountId,
    target_store_name: params.targetStoreName,
    category_id: effectiveCategoryId,
    category_name: effectiveCategoryId ? `Categoria Shopee #${effectiveCategoryId}` : null,
    all_required_complete:
      missingCount === 0 &&
      Boolean(effectiveCategoryId) &&
      Boolean(dims.weight_grams && dims.length_cm && dims.width_cm && dims.height_cm),
    missing_required_count: missingCount,
    required_attributes: requiredStatuses,
    read_only_attribute_ids: [],
    shopee_recommended_categories: recommended,
    shopee_logistics_channels: channels,
    warnings,
  };
}

export async function publishShopeeClone(params: {
  config: ShopeeConfig;
  accessToken: string;
  shopId: string;
  title: string;
  sku?: string | null;
  price: number;
  available_quantity: number;
  category_id: string;
  condition: "new" | "used" | "not_specified";
  plain_text_description: string;
  pictures: string[];
  attributes: UnifiedListingAttribute[];
  package_dimensions: {
    weight_grams?: number | null;
    length_cm?: number | null;
    width_cm?: number | null;
    height_cm?: number | null;
  };
  logistics_channel_ids?: number[];
  initial_status: CloneInitialStatus;
}): Promise<{
  ok: boolean;
  createdExternalId?: string;
  createdPermalink?: string;
  sentPayload: Record<string, unknown>;
  rawResponse: unknown;
  warnings: string[];
  errorCode?: string;
  errorMessage?: string;
}> {
  const warnings: string[] = [];

  const categoryIdNum = Number(params.category_id.trim());
  if (!Number.isFinite(categoryIdNum) || categoryIdNum <= 0) {
    return {
      ok: false,
      sentPayload: {},
      rawResponse: null,
      warnings,
      errorCode: "invalid_shopee_category",
      errorMessage:
        "Informe um ID numérico válido de categoria da Shopee (ex: selecione uma sugestão automática).",
    };
  }

  const weightGrams = Number(params.package_dimensions.weight_grams || 0);
  const lengthCm = Math.round(Number(params.package_dimensions.length_cm || 0));
  const widthCm = Math.round(Number(params.package_dimensions.width_cm || 0));
  const heightCm = Math.round(Number(params.package_dimensions.height_cm || 0));

  if (weightGrams <= 0 || lengthCm < 1 || widthCm < 1 || heightCm < 1) {
    return {
      ok: false,
      sentPayload: {},
      rawResponse: null,
      warnings,
      errorCode: "missing_package_dimensions",
      errorMessage:
        "Para publicar na Shopee é obrigatório informar Peso (> 0g) e Dimensões do pacote (Comprimento, Largura e Altura >= 1 cm).",
    };
  }

  // 1. Re-upload das imagens da origem para o Media Space da Shopee (máx. 9 imagens na Shopee)
  const targetPics = params.pictures.slice(0, 9);
  const imageIds: string[] = [];

  for (const picUrl of targetPics) {
    const up = await uploadExternalImageToShopeeMediaSpace({
      config: params.config,
      accessToken: params.accessToken,
      shopId: params.shopId,
      imageUrl: picUrl,
    });
    if (up.ok && up.imageId) {
      imageIds.push(up.imageId);
    } else if (up.error) {
      warnings.push(up.error);
    }
  }

  if (imageIds.length === 0) {
    return {
      ok: false,
      sentPayload: {},
      rawResponse: null,
      warnings,
      errorCode: "shopee_media_upload_failed",
      errorMessage:
        warnings[0] ||
        "Não foi possível enviar as imagens do anúncio para o Media Space da Shopee.",
    };
  }

  // 2. Resolve canais logísticos ativos da loja Shopee quando não informados manualmente
  let logisticChannelIds = (params.logistics_channel_ids ?? []).filter((n) => n > 0);
  if (logisticChannelIds.length === 0) {
    const channels = await fetchShopeeLogisticsChannels({
      config: params.config,
      accessToken: params.accessToken,
      shopId: params.shopId,
    });
    logisticChannelIds = channels
      .filter((c) => c.enabled)
      .map((c) => c.logistics_channel_id);
  }

  if (logisticChannelIds.length === 0) {
    return {
      ok: false,
      sentPayload: {},
      rawResponse: null,
      warnings,
      errorCode: "shopee_no_logistics_channel",
      errorMessage:
        "Nenhum canal logístico habilitado encontrado nesta conta Shopee. Ative ao menos uma modalidade de envio no Central do Vendedor.",
    };
  }

  // 3. Mapeia atributos numéricos da categoria Shopee
  const attributeList = params.attributes
    .filter((a) => /^\d+$/.test(a.id.trim()) && a.value_name?.trim())
    .map((a) => ({
      attribute_id: Number(a.id.trim()),
      attribute_value_list: [
        {
          value_id: a.value_id && /^\d+$/.test(a.value_id) ? Number(a.value_id) : 0,
          original_value_name: a.value_name!.trim(),
        },
      ],
    }));

  const rawDesc = params.plain_text_description.trim() || params.title.trim();
  const paddedDescription =
    rawDesc.length >= 20 ? rawDesc.slice(0, 3000) : `${rawDesc}\nProduto novo pronto para envio.`;

  const weightKg = Number(Math.max(0.01, weightGrams / 1000).toFixed(3));

  const addItemPayload: Record<string, unknown> = {
    original_price: Number(params.price.toFixed(2)),
    description: paddedDescription,
    weight: weightKg,
    item_name: params.title.trim().slice(0, 120),
    item_status: params.initial_status === "paused" ? "UNLIST" : "NORMAL",
    dimension: {
      package_length: lengthCm,
      package_width: widthCm,
      package_height: heightCm,
    },
    normal_stock: Math.max(1, Math.floor(params.available_quantity)),
    seller_stock: [{ stock: Math.max(1, Math.floor(params.available_quantity)) }],
    category_id: categoryIdNum,
    image: {
      image_id_list: imageIds,
    },
    logistic_info: logisticChannelIds.map((id) => ({
      logistic_id: id,
      enabled: true,
    })),
    brand: {
      brand_id: 0,
      original_brand_name: "NoBrand",
    },
    condition: params.condition === "used" ? "USED" : "NEW",
    ...(params.sku?.trim() ? { item_sku: params.sku.trim() } : {}),
    ...(attributeList.length > 0 ? { attribute_list: attributeList } : {}),
  };

  const createRes = await shopeeShopPostJson<{ item_id?: number | string }>({
    config: params.config,
    apiPath: "/api/v2/product/add_item",
    accessToken: params.accessToken,
    shopId: params.shopId,
    body: addItemPayload,
  });

  if (!createRes.ok || !createRes.data?.item_id) {
    return {
      ok: false,
      sentPayload: addItemPayload,
      rawResponse: createRes.rawPayload,
      warnings,
      errorCode: createRes.errorCode || "shopee_add_item_failed",
      errorMessage:
        createRes.message ||
        `A Shopee recusou a publicação do item (${createRes.errorCode || "erro desconhecido"}).`,
    };
  }

  const createdItemId = String(createRes.data.item_id);
  const createdPermalink = `https://shopee.com.br/product/${params.shopId}/${createdItemId}`;

  return {
    ok: true,
    createdExternalId: createdItemId,
    createdPermalink,
    sentPayload: addItemPayload,
    rawResponse: createRes.rawPayload,
    warnings,
  };
}
