import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { AuthContext } from "@/lib/auth/context";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  resolveAccountShopeeConfig,
  type IntegrationScope,
  type MarketplaceAccountInfo,
} from "@/lib/services/marketplaceIntegrations";
import { loadErpWorkspaceData, syncLinkCostsToSalesTemplate } from "@/lib/erp/erp-repository";
import { applyTenantFilter, isMissingColumnError, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import {
  fetchMercadoLivreSourceDraft,
  normalizeMlbItemId,
  publishMercadoLivreClone,
  validateMercadoLivreTargetCategory,
} from "./ml-cloner-adapter";
import {
  publishShopeeClone,
  validateShopeeTargetCategory,
} from "./shopee-cloner-adapter";
import type {
  CloneMarketplacePlatform,
  ClonePreviewResponse,
  ClonePublishResponse,
  CloneTargetAccountOption,
  TargetValidationSummary,
  UnifiedErpLinkContext,
  UnifiedListingDraft,
  UnifiedPackageDimensions,
} from "@/types/listing-cloner";
import type { ClonePublishValidatedInput } from "@/lib/validators/listing-cloner";

function toCm(val: number | null | undefined, unit: "mm" | "cm"): number | null {
  if (!val || !Number.isFinite(val) || val <= 0) return null;
  return unit === "mm" ? Number((val / 10).toFixed(1)) : Number(val.toFixed(1));
}

async function resolveShopeeRawMetadata(
  scope: IntegrationScope,
  accountId: string
): Promise<Record<string, any> | null> {
  const admin = createSupabaseAdminClient();
  let query = admin
    .from("marketplace_integrations")
    .select("metadata")
    .eq("id", accountId);

  query = scope.organizationId
    ? query.eq("organization_id", scope.organizationId)
    : query.eq("user_id", scope.userId);

  const { data } = await query.maybeSingle();
  return data?.metadata && typeof data.metadata === "object"
    ? (data.metadata as Record<string, any>)
    : null;
}

async function resolveSourceMetadataAndErp(
  ctx: AuthContext,
  rawListingId: string,
  integrations: MarketplaceAccountInfo[],
  sourceAccountIdHint?: string | null,
  sourceSellerIdHint?: string | null
): Promise<{
  sourcePlatform: CloneMarketplacePlatform;
  normalizedListingId: string;
  sourceAccount: MarketplaceAccountInfo | null;
  mirrorRow: Record<string, any> | null;
  erpContext: UnifiedErpLinkContext | null;
  erpDimensions: UnifiedPackageDimensions | null;
}> {
  const admin = createSupabaseAdminClient();
  const cleanRaw = rawListingId.trim();
  const isLikelyMlb = /^#?MLB-?\d+$/i.test(cleanRaw) || /^\d{9,12}$/.test(cleanRaw);
  const candidateMlb = isLikelyMlb ? normalizeMlbItemId(cleanRaw) : cleanRaw;

  const [mirrorRes, saleOptRes, erpWorkspace] = await Promise.all([
    admin
      .from("my_listings")
      .select("*")
      .eq("user_id", ctx.userId)
      .or(`external_id.ilike.${candidateMlb},external_id.ilike.${cleanRaw}`)
      .limit(1)
      .maybeSingle(),
    applyTenantFilter(
      admin
        .from("ml_sale_options")
        .select("item_id, seller_id, title, category_id, listing_type_id, base_price, permalink, thumbnail_url")
        .ilike("item_id", candidateMlb)
        .limit(1),
      ctx
    ).maybeSingle(),
    loadErpWorkspaceData(ctx).catch(() => null),
  ]);

  const mirrorRow = (mirrorRes.data as Record<string, any> | null) ?? null;
  const saleOpt = (saleOptRes.data as Record<string, any> | null) ?? null;

  const detectedPlatform: CloneMarketplacePlatform =
    mirrorRow?.platform === "shopee" ? "shopee" : "mercadolivre";

  const resolvedSellerId =
    sourceSellerIdHint?.trim() ||
    (saleOpt?.seller_id ? String(saleOpt.seller_id) : "") ||
    (mirrorRow?.seller_id ? String(mirrorRow.seller_id) : "") ||
    null;

  const sourceAccount =
    (sourceAccountIdHint
      ? integrations.find((a) => a.id === sourceAccountIdHint)
      : null) ||
    (resolvedSellerId
      ? integrations.find(
          (a) => a.platform === detectedPlatform && a.seller_id === resolvedSellerId
        )
      : null) ||
    integrations.find((a) => a.platform === detectedPlatform && a.status === "online") ||
    null;

  // Verifica se o anúncio já possui vínculo com Produto/Kit/Bobina no ERP
  let erpContext: UnifiedErpLinkContext | null = null;
  let erpDimensions: UnifiedPackageDimensions | null = null;

  if (erpWorkspace?.schemaReady) {
    const matchedLink = erpWorkspace.links.find(
      (l) =>
        l.external_listing_id.trim().toUpperCase() === candidateMlb.toUpperCase() ||
        l.external_listing_id.trim().toUpperCase() === cleanRaw.toUpperCase()
    );

    const linkedProduct =
      matchedLink?.product ??
      (matchedLink
        ? erpWorkspace.products.find((p) => p.id === matchedLink.product_id) ?? null
        : null);

    if (matchedLink && linkedProduct) {
      erpContext = {
        link_id: matchedLink.id,
        product_id: linkedProduct.id,
        product_sku: linkedProduct.sku,
        product_name: linkedProduct.name,
        product_type: linkedProduct.product_type,
        quantity_per_sale: matchedLink.quantity_per_sale,
        auto_sync_cost_template: matchedLink.auto_sync_cost_template,
        computed_total_cost: linkedProduct.computed_total_cost,
      };

      const unit = linkedProduct.dimension_unit || "cm";
      const weightGrams =
        linkedProduct.computed_total_weight_grams > 0
          ? Math.round(linkedProduct.computed_total_weight_grams)
          : linkedProduct.weight_grams > 0
          ? Math.round(linkedProduct.weight_grams)
          : null;

      erpDimensions = {
        weight_grams: weightGrams,
        length_cm: toCm(linkedProduct.depth, unit),
        width_cm: toCm(linkedProduct.width, unit),
        height_cm: toCm(linkedProduct.height, unit),
        source: "erp_product",
      };
    }
  }

  return {
    sourcePlatform: detectedPlatform,
    normalizedListingId: detectedPlatform === "mercadolivre" ? candidateMlb : cleanRaw,
    sourceAccount,
    mirrorRow,
    erpContext,
    erpDimensions,
  };
}

function buildMirrorFallbackDraft(params: {
  mirrorRow: Record<string, any>;
  sourcePlatform: CloneMarketplacePlatform;
  sourceAccount: MarketplaceAccountInfo | null;
  erpContext: UnifiedErpLinkContext | null;
  erpDimensions: UnifiedPackageDimensions | null;
}): UnifiedListingDraft {
  const m = params.mirrorRow;
  const raw = m.raw_data && typeof m.raw_data === "object" ? m.raw_data : {};
  const pics: string[] = [];
  if (typeof m.thumbnail_url === "string" && m.thumbnail_url.startsWith("https://")) {
    pics.push(m.thumbnail_url);
  }

  return {
    source_platform: params.sourcePlatform,
    source_listing_id: String(m.external_id || m.id),
    source_account_id: params.sourceAccount?.id ?? null,
    source_seller_id: params.sourceAccount?.seller_id ?? (m.seller_id ? String(m.seller_id) : null),
    source_store_name: params.sourceAccount?.account_name ?? (m.store_name ? String(m.store_name) : null),
    source_permalink: m.permalink ? String(m.permalink) : null,
    title: String(m.title || ""),
    family_name: m.family_name ? String(m.family_name) : null,
    is_user_product_model: Boolean(m.user_product_id || m.family_name),
    sku: params.erpContext?.product_sku || (raw.sku ? String(raw.sku) : null),
    price: Math.max(1, Number(m.current_price || 1)),
    available_quantity: Math.max(1, Number(m.available_quantity || 1)),
    category_id: raw.category_id ? String(raw.category_id) : "",
    category_name: null,
    domain_id: null,
    listing_type_id: String(m.listing_type || "").includes("gold_pro") ? "gold_pro" : "gold_special",
    condition: "new",
    currency_id: "BRL",
    free_shipping: Boolean(m.free_shipping ?? raw.free_shipping ?? false),
    plain_text_description: raw.description ? String(raw.description) : String(m.title || ""),
    pictures: pics,
    attributes: [],
    filtered_out_attribute_ids: [],
    sale_terms: [],
    package_dimensions: params.erpDimensions ?? {
      weight_grams: null,
      length_cm: null,
      width_cm: null,
      height_cm: null,
      source: "manual",
    },
    erp_context: params.erpContext,
  };
}

export async function buildListingClonePreview(
  ctx: AuthContext,
  params: {
    listingId: string;
    sourceAccountId?: string | null;
    sourceSellerId?: string | null;
    targetAccountId?: string | null;
    overrideCategoryId?: string | null;
  }
): Promise<ClonePreviewResponse> {
  const scope: IntegrationScope = {
    userId: ctx.userId,
    organizationId: ctx.organizationId,
  };

  const integrations = await getMarketplaceIntegrations(scope);
  const {
    sourcePlatform,
    normalizedListingId,
    sourceAccount,
    mirrorRow,
    erpContext,
    erpDimensions,
  } = await resolveSourceMetadataAndErp(
    ctx,
    params.listingId,
    integrations,
    params.sourceAccountId,
    params.sourceSellerId
  );

  let draft: UnifiedListingDraft;

  if (sourcePlatform === "mercadolivre") {
    const otherMlAccount = integrations.find(
      (a) =>
        a.platform === "mercadolivre" &&
        a.status === "online" &&
        a.id !== sourceAccount?.id
    );

    const [sourceToken, fallbackToken] = await Promise.all([
      sourceAccount
        ? getActiveMarketplaceToken("mercadolivre", scope, sourceAccount.seller_id).catch(
            () => null
          )
        : Promise.resolve(null),
      otherMlAccount
        ? getActiveMarketplaceToken("mercadolivre", scope, otherMlAccount.seller_id).catch(
            () => null
          )
        : Promise.resolve(null),
    ]);

    try {
      draft = await fetchMercadoLivreSourceDraft({
        itemId: normalizedListingId,
        sourceAccessToken: sourceToken,
        fallbackAccessToken: fallbackToken,
        sourceAccountId: sourceAccount?.id ?? null,
        sourceSellerId: sourceAccount?.seller_id ?? null,
        sourceStoreName: sourceAccount?.account_name ?? null,
        erpContext,
        erpDimensions,
      });
    } catch (err) {
      if (mirrorRow) {
        draft = buildMirrorFallbackDraft({
          mirrorRow,
          sourcePlatform,
          sourceAccount,
          erpContext,
          erpDimensions,
        });
      } else {
        throw err;
      }
    }
  } else if (mirrorRow) {
    draft = buildMirrorFallbackDraft({
      mirrorRow,
      sourcePlatform,
      sourceAccount,
      erpContext,
      erpDimensions,
    });
  } else {
    throw new Error("Anúncio de origem não encontrado.");
  }

  const availableTargetAccounts: CloneTargetAccountOption[] = integrations.map((acc) => ({
    id: acc.id,
    platform: acc.platform,
    seller_id: acc.seller_id,
    account_name: acc.account_name,
    store_key: acc.store_key,
    status: acc.status,
    is_same_as_source: Boolean(
      (sourceAccount && acc.id === sourceAccount.id) ||
        (draft.source_seller_id &&
          acc.platform === draft.source_platform &&
          acc.seller_id === draft.source_seller_id)
    ),
  }));

  // Seleciona conta de destino solicitada ou sugere automaticamente outra loja online (ex: ML 2 ou Shopee)
  const selectedTarget =
    (params.targetAccountId
      ? integrations.find((a) => a.id === params.targetAccountId)
      : null) ||
    integrations.find(
      (a) =>
        a.status === "online" &&
        a.platform === "mercadolivre" &&
        a.id !== sourceAccount?.id &&
        a.seller_id !== draft.source_seller_id
    ) ||
    integrations.find(
      (a) =>
        a.status === "online" &&
        a.id !== sourceAccount?.id &&
        !(a.platform === draft.source_platform && a.seller_id === draft.source_seller_id)
    ) ||
    integrations[0] ||
    null;

  let validation: TargetValidationSummary;

  if (!selectedTarget || selectedTarget.platform === "mercadolivre") {
    const targetToken = selectedTarget
      ? await getActiveMarketplaceToken("mercadolivre", scope, selectedTarget.seller_id).catch(
          () => null
        )
      : null;

    validation = await validateMercadoLivreTargetCategory({
      categoryId: params.overrideCategoryId?.trim() || draft.category_id,
      draftAttributes: draft.attributes,
      targetAccountId: selectedTarget?.id ?? null,
      targetStoreName: selectedTarget?.account_name ?? null,
      accessToken: targetToken,
    });

    // Diagnóstico proativo de escopo OAuth (write): avisa antes de clicar em Publicar se o token for somente leitura
    if (selectedTarget) {
      const admin = createSupabaseAdminClient();
      const { data: scopeRow } = await admin
        .from("marketplace_integrations")
        .select("scopes")
        .eq("id", selectedTarget.id)
        .maybeSingle();

      const rawScopes = typeof scopeRow?.scopes === "string" ? scopeRow.scopes.toLowerCase() : "";
      if (rawScopes && !rawScopes.includes("write")) {
        validation.warnings.unshift(
          `Atenção: o token atual da loja "${selectedTarget.account_name}" não possui permissão de escrita (write). Ative "Leitura e Escrita" em Publicação e sincronização no Mercado Livre DevCenter e clique em "Reconectar" em Configurações antes de publicar.`
        );
      }
    }
  } else {
    const [rawShopeeMeta, shopeeToken] = await Promise.all([
      resolveShopeeRawMetadata(scope, selectedTarget.id),
      getActiveMarketplaceToken("shopee", scope, selectedTarget.seller_id).catch(() => null),
    ]);
    const shopeeCfg = resolveAccountShopeeConfig(rawShopeeMeta);

    validation = await validateShopeeTargetCategory({
      config: shopeeCfg,
      accessToken: shopeeToken,
      shopId: selectedTarget.seller_id,
      targetAccountId: selectedTarget.id,
      targetStoreName: selectedTarget.account_name,
      title: draft.title,
      requestedCategoryId: params.overrideCategoryId,
      draftAttributes: draft.attributes,
      packageDimensions: draft.package_dimensions,
    });
  }

  return {
    success: true,
    draft,
    validation,
    available_target_accounts: availableTargetAccounts,
  };
}

async function createInitialCloneLog(
  ctx: AuthContext,
  data: Record<string, unknown>
): Promise<string | null> {
  const admin = createSupabaseAdminClient();
  const { data: row, error } = await admin
    .from("listing_clone_logs")
    .insert({
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      ...data,
    })
    .select("id")
    .maybeSingle();

  if (error) {
    if (!isMissingTableError(error) && !isMissingColumnError(error)) {
      console.warn("[ListingCloner] Aviso ao gravar log inicial:", error.message);
    }
    return null;
  }
  return row?.id ? String(row.id) : null;
}

async function finalizeCloneLog(
  logId: string | null,
  patch: Record<string, unknown>
): Promise<void> {
  if (!logId) return;
  const admin = createSupabaseAdminClient();
  await admin
    .from("listing_clone_logs")
    .update({
      ...patch,
      updated_at: new Date().toISOString(),
    })
    .eq("id", logId)
    .then(
      () => null,
      () => null
    );
}

async function mirrorClonedListingLocally(params: {
  ctx: AuthContext;
  targetAccount: MarketplaceAccountInfo;
  sourceListingId: string;
  sourceAccountId: string | null;
  createdExternalId: string;
  createdPermalink: string;
  input: ClonePublishValidatedInput;
}): Promise<void> {
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();
  const statusVal = params.input.initial_status === "paused" ? "paused" : "active";

  const baseMirror: Record<string, unknown> = {
    user_id: params.ctx.userId,
    platform: params.targetAccount.platform,
    external_id: params.createdExternalId,
    title: params.input.title.trim(),
    current_price: Number(params.input.price.toFixed(2)),
    available_quantity: params.input.available_quantity,
    sold_quantity: 0,
    permalink: params.createdPermalink,
    thumbnail_url: params.input.pictures[0] ?? null,
    shipping_type: params.input.free_shipping ? "frete_gratis" : "padrao",
    listing_type: params.input.listing_type_id,
    status: statusVal,
    visits: 0,
    sales_last_7_days: 0,
    sales_last_30_days: 0,
    raw_data: {
      sku: params.input.sku || null,
      seller_id: params.targetAccount.seller_id,
      store_name: params.targetAccount.account_name,
      category_id: params.input.category_id,
      cloned_from: params.sourceListingId,
    },
    updated_at: nowIso,
  };

  const extendedMirror: Record<string, unknown> = {
    ...baseMirror,
    organization_id: params.ctx.organizationId,
    integration_id: params.targetAccount.id,
    seller_id: params.targetAccount.seller_id,
    store_name: params.targetAccount.account_name,
    source_listing_id: params.sourceListingId,
    source_account_id: params.sourceAccountId,
    target_account_id: params.targetAccount.id,
  };

  const upsertRes = await admin
    .from("my_listings")
    .upsert(extendedMirror, { onConflict: "user_id,platform,external_id" });

  if (upsertRes.error && isMissingColumnError(upsertRes.error)) {
    const multiStoreFallback: Record<string, unknown> = {
      ...baseMirror,
      organization_id: params.ctx.organizationId,
      integration_id: params.targetAccount.id,
      seller_id: params.targetAccount.seller_id,
      store_name: params.targetAccount.account_name,
    };
    const retry1 = await admin
      .from("my_listings")
      .upsert(multiStoreFallback, { onConflict: "user_id,platform,external_id" });

    if (retry1.error && isMissingColumnError(retry1.error)) {
      await admin
        .from("my_listings")
        .upsert(baseMirror, { onConflict: "user_id,platform,external_id" });
    }
  }

  // Se a loja ML de destino já possui catálogo normalizado 3 níveis, insere espelho imediato também lá
  if (params.targetAccount.platform === "mercadolivre") {
    const syntheticFamilyId = `ITEM_${params.createdExternalId}`;
    const syntheticUpId = `UP_${params.createdExternalId}`;
    const isPremium = params.input.listing_type_id === "gold_pro";

    await admin
      .from("ml_families")
      .upsert(
        {
          family_id: syntheticFamilyId,
          organization_id: params.ctx.organizationId,
          user_id: params.ctx.userId,
          seller_id: params.targetAccount.seller_id,
          is_official_family_id: false,
          title: params.input.title.trim(),
          thumbnail_url: params.input.pictures[0] ?? null,
          status: statusVal,
          last_synced_at: nowIso,
        },
        { onConflict: "family_id" }
      )
      .then(
        async ({ error }) => {
          if (error) return;
          await admin.from("ml_variations").upsert(
            {
              user_product_id: syntheticUpId,
              family_id: syntheticFamilyId,
              organization_id: params.ctx.organizationId,
              user_id: params.ctx.userId,
              seller_id: params.targetAccount.seller_id,
              variation_name: params.input.title.trim(),
              sku: params.input.sku || null,
              thumbnail_url: params.input.pictures[0] ?? null,
              available_quantity: params.input.available_quantity,
              mlbs_list: [
                {
                  externalId: params.createdExternalId,
                  cleanDigits: params.createdExternalId.replace(/^MLB-?/i, ""),
                  permalink: params.createdPermalink,
                  channelLabel: isPremium ? "Premium" : "Clássico",
                  isCatalog: false,
                  status: statusVal,
                },
              ],
              last_synced_at: nowIso,
            },
            { onConflict: "user_product_id" }
          );

          await admin.from("ml_sale_options").upsert(
            {
              item_id: params.createdExternalId,
              user_product_id: syntheticUpId,
              family_id: syntheticFamilyId,
              organization_id: params.ctx.organizationId,
              user_id: params.ctx.userId,
              seller_id: params.targetAccount.seller_id,
              title: params.input.title.trim(),
              category_id: params.input.category_id,
              listing_type_id: params.input.listing_type_id,
              catalog_listing: false,
              base_price: Number(params.input.price.toFixed(2)),
              promo_price: null,
              free_shipping: Boolean(params.input.free_shipping),
              shipping_mode_label: params.input.free_shipping
                ? "Frete grátis"
                : "Envio por conta do comprador",
              shipping_logistic_type: "padrao",
              net_receive_amount: Number((params.input.price * (isPremium ? 0.83 : 0.88)).toFixed(2)),
              status: statusVal,
              permalink: params.createdPermalink,
              thumbnail_url: params.input.pictures[0] ?? null,
              last_synced_at: nowIso,
            },
            { onConflict: "item_id" }
          );
        },
        () => null
      );
  }
}

async function inheritErpCentralizerLink(params: {
  ctx: AuthContext;
  targetAccount: MarketplaceAccountInfo;
  sourceListingId: string;
  createdExternalId: string;
  input: ClonePublishValidatedInput;
}): Promise<boolean> {
  if (params.input.link_erp_product === false) return false;

  const workspace = await loadErpWorkspaceData(params.ctx).catch(() => null);
  if (!workspace?.schemaReady) return false;

  const normalizedSource = params.sourceListingId.trim().toUpperCase();
  const sourceLink = workspace.links.find(
    (l) => l.external_listing_id.trim().toUpperCase() === normalizedSource
  );

  const resolvedProductId = params.input.erp_product_id || sourceLink?.product_id || null;
  if (!resolvedProductId) return false;

  const targetProduct = workspace.products.find((p) => p.id === resolvedProductId);
  if (!targetProduct) return false;

  const admin = createSupabaseAdminClient();
  const normalizedCreated = params.createdExternalId.trim().toUpperCase();
  const qtyPerSale = sourceLink?.quantity_per_sale ?? 1;
  const autoSync = sourceLink?.auto_sync_cost_template ?? true;

  const baseLinkPayload: Record<string, unknown> = {
    organization_id: params.ctx.organizationId,
    user_id: params.ctx.userId,
    platform: params.targetAccount.platform,
    external_listing_id: normalizedCreated,
    listing_sku: params.input.sku?.trim() || targetProduct.sku,
    listing_title: params.input.title.trim(),
    listing_thumbnail: params.input.pictures[0] ?? null,
    product_id: targetProduct.id,
    quantity_per_sale: qtyPerSale,
    auto_sync_cost_template: autoSync,
    notes: `Clonado de ${params.sourceListingId} para ${params.targetAccount.account_name}`,
  };

  const extendedLinkPayload: Record<string, unknown> = {
    ...baseLinkPayload,
    seller_id: params.targetAccount.seller_id,
    store_name: params.targetAccount.account_name,
    source_listing_id: params.sourceListingId,
    target_account_id: params.targetAccount.id,
  };

  let ins = await admin.from("erp_listing_links").insert(extendedLinkPayload).select("id").maybeSingle();
  if (ins.error && isMissingColumnError(ins.error)) {
    ins = await admin.from("erp_listing_links").insert(baseLinkPayload).select("id").maybeSingle();
  }

  if (ins.error) {
    return false;
  }

  if (autoSync) {
    await syncLinkCostsToSalesTemplate(params.ctx, {
      externalListingId: normalizedCreated,
      listingSku: params.input.sku?.trim() || targetProduct.sku,
      quantityPerSale: qtyPerSale,
      product: targetProduct,
      applyToUneditedOrders: false,
    }).catch(() => null);
  }

  return true;
}

export async function executeListingClone(
  ctx: AuthContext,
  input: ClonePublishValidatedInput
): Promise<{ httpStatus: number; body: ClonePublishResponse }> {
  const scope: IntegrationScope = {
    userId: ctx.userId,
    organizationId: ctx.organizationId,
  };

  const integrations = await getMarketplaceIntegrations(scope);
  const targetAccount = integrations.find((a) => a.id === input.target_account_id);

  if (!targetAccount) {
    return {
      httpStatus: 404,
      body: {
        success: false,
        error: "Conta de destino não encontrada ou sem permissão nesta organização.",
        error_code: "target_account_not_found",
      },
    };
  }

  const sourceAccount = input.source_account_id
    ? integrations.find((a) => a.id === input.source_account_id) ?? null
    : null;

  const logId = await createInitialCloneLog(ctx, {
    source_platform: input.source_platform || "mercadolivre",
    source_listing_id: input.source_listing_id,
    source_account_id: sourceAccount?.id ?? null,
    source_seller_id: sourceAccount?.seller_id ?? input.source_seller_id ?? null,
    source_store_name: sourceAccount?.account_name ?? null,
    target_platform: targetAccount.platform,
    target_account_id: targetAccount.id,
    target_seller_id: targetAccount.seller_id,
    target_store_name: targetAccount.account_name,
    erp_product_id: input.erp_product_id ?? null,
    sku: input.sku ?? null,
    status: "pending",
    published_title: input.title,
    published_price: input.price,
    published_quantity: input.available_quantity,
    initial_status: input.initial_status,
    request_payload: {
      title: input.title,
      price: input.price,
      available_quantity: input.available_quantity,
      category_id: input.category_id,
      listing_type_id: input.listing_type_id,
      pictures_count: input.pictures.length,
      attributes_count: input.attributes.length,
    },
  });

  const targetToken = await getActiveMarketplaceToken(
    targetAccount.platform,
    scope,
    targetAccount.seller_id
  );

  if (!targetToken) {
    const errMsg = `Token da loja "${targetAccount.account_name}" expirado ou ausente. Reconecte a loja em Configurações & APIs.`;
    await finalizeCloneLog(logId, {
      status: "error",
      error_code: "token_unavailable",
      error_message: errMsg,
    });
    return {
      httpStatus: 401,
      body: {
        success: false,
        log_id: logId,
        error: errMsg,
        error_code: "token_unavailable",
      },
    };
  }

  if (targetAccount.platform === "mercadolivre") {
    const categoryValidation = await validateMercadoLivreTargetCategory({
      categoryId: input.category_id,
      draftAttributes: input.attributes,
      targetAccountId: targetAccount.id,
      targetStoreName: targetAccount.account_name,
      accessToken: targetToken,
    });

    const pub = await publishMercadoLivreClone({
      accessToken: targetToken,
      title: input.title,
      sku: input.sku,
      price: input.price,
      available_quantity: input.available_quantity,
      category_id: input.category_id,
      listing_type_id: input.listing_type_id,
      condition: input.condition,
      free_shipping: input.free_shipping,
      plain_text_description: input.plain_text_description,
      pictures: input.pictures,
      attributes: input.attributes,
      sale_terms: input.sale_terms,
      initial_status: input.initial_status,
      readOnlyAttributeIds: categoryValidation.read_only_attribute_ids,
    });

    if (!pub.ok || !pub.createdExternalId || !pub.createdPermalink) {
      await finalizeCloneLog(logId, {
        status: "error",
        request_payload: pub.sentPayload,
        response_payload: (pub.rawResponse as Record<string, unknown>) ?? {},
        warnings: pub.warnings,
        error_code: pub.errorCode || "ml_publish_failed",
        error_message: pub.errorMessage || "Erro ao publicar no Mercado Livre.",
      });
      return {
        httpStatus: 422,
        body: {
          success: false,
          log_id: logId,
          error: pub.errorMessage || "Erro ao publicar no Mercado Livre.",
          error_code: pub.errorCode,
          error_details: pub.errorDetails,
          warnings: pub.warnings,
        },
      };
    }

    const [erpLinked] = await Promise.all([
      inheritErpCentralizerLink({
        ctx,
        targetAccount,
        sourceListingId: input.source_listing_id,
        createdExternalId: pub.createdExternalId,
        input,
      }),
      mirrorClonedListingLocally({
        ctx,
        targetAccount,
        sourceListingId: input.source_listing_id,
        sourceAccountId: sourceAccount?.id ?? null,
        createdExternalId: pub.createdExternalId,
        createdPermalink: pub.createdPermalink,
        input,
      }),
    ]);

    await finalizeCloneLog(logId, {
      status: "success",
      created_external_id: pub.createdExternalId,
      created_permalink: pub.createdPermalink,
      request_payload: pub.sentPayload,
      response_payload: (pub.rawResponse as Record<string, unknown>) ?? {},
      warnings: pub.warnings,
    });

    return {
      httpStatus: 200,
      body: {
        success: true,
        created_external_id: pub.createdExternalId,
        created_permalink: pub.createdPermalink,
        target_platform: "mercadolivre",
        target_store_name: targetAccount.account_name,
        initial_status: input.initial_status,
        erp_linked: erpLinked,
        log_id: logId,
        warnings: pub.warnings,
      },
    };
  }

  // Destino = Shopee Open Platform V2
  const rawShopeeMeta = await resolveShopeeRawMetadata(scope, targetAccount.id);
  const shopeeCfg = resolveAccountShopeeConfig(rawShopeeMeta);

  if (!shopeeCfg) {
    const errMsg = `A loja "${targetAccount.account_name}" não possui Partner ID / Partner Key OAuth V2 configurados para publicação via API.`;
    await finalizeCloneLog(logId, {
      status: "error",
      error_code: "shopee_oauth_not_configured",
      error_message: errMsg,
    });
    return {
      httpStatus: 400,
      body: {
        success: false,
        log_id: logId,
        error: errMsg,
        error_code: "shopee_oauth_not_configured",
      },
    };
  }

  const pubShopee = await publishShopeeClone({
    config: shopeeCfg,
    accessToken: targetToken,
    shopId: targetAccount.seller_id,
    title: input.title,
    sku: input.sku,
    price: input.price,
    available_quantity: input.available_quantity,
    category_id: input.category_id,
    condition: input.condition,
    plain_text_description: input.plain_text_description,
    pictures: input.pictures,
    attributes: input.attributes,
    package_dimensions: input.package_dimensions ?? {},
    logistics_channel_ids: input.shopee_logistics_channel_ids,
    initial_status: input.initial_status,
  });

  if (!pubShopee.ok || !pubShopee.createdExternalId || !pubShopee.createdPermalink) {
    await finalizeCloneLog(logId, {
      status: "error",
      request_payload: pubShopee.sentPayload,
      response_payload: (pubShopee.rawResponse as Record<string, unknown>) ?? {},
      warnings: pubShopee.warnings,
      error_code: pubShopee.errorCode || "shopee_publish_failed",
      error_message: pubShopee.errorMessage || "Erro ao publicar na Shopee.",
    });
    return {
      httpStatus: 422,
      body: {
        success: false,
        log_id: logId,
        error: pubShopee.errorMessage || "Erro ao publicar na Shopee.",
        error_code: pubShopee.errorCode,
        warnings: pubShopee.warnings,
      },
    };
  }

  const [erpLinked] = await Promise.all([
    inheritErpCentralizerLink({
      ctx,
      targetAccount,
      sourceListingId: input.source_listing_id,
      createdExternalId: pubShopee.createdExternalId,
      input,
    }),
    mirrorClonedListingLocally({
      ctx,
      targetAccount,
      sourceListingId: input.source_listing_id,
      sourceAccountId: sourceAccount?.id ?? null,
      createdExternalId: pubShopee.createdExternalId,
      createdPermalink: pubShopee.createdPermalink,
      input,
    }),
  ]);

  await finalizeCloneLog(logId, {
    status: "success",
    created_external_id: pubShopee.createdExternalId,
    created_permalink: pubShopee.createdPermalink,
    request_payload: pubShopee.sentPayload,
    response_payload: (pubShopee.rawResponse as Record<string, unknown>) ?? {},
    warnings: pubShopee.warnings,
  });

  return {
    httpStatus: 200,
    body: {
      success: true,
      created_external_id: pubShopee.createdExternalId,
      created_permalink: pubShopee.createdPermalink,
      target_platform: "shopee",
      target_store_name: targetAccount.account_name,
      initial_status: input.initial_status,
      erp_linked: erpLinked,
      log_id: logId,
      warnings: pubShopee.warnings,
    },
  };
}
