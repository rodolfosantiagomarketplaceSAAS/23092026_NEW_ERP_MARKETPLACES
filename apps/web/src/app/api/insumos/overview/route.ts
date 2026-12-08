import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { applyTenantFilter, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import {
  buildCanonicalStoreKey,
  getMarketplaceIntegrations,
} from "@/lib/services/marketplaceIntegrations";
import {
  computeRecipeCosts,
  findCurrentFifoBatch,
  round2,
} from "@/lib/insumos/unit-conversions";
import type { ErpSupplier } from "@/types/erp-products";
import type {
  InsumosOverviewResponse,
  InsumosSellerOption,
  InsumosStoreOption,
  InsumosSupplierOption,
  ListingBomCandidate,
  MaterialBatch,
  ProductRecipe,
  ProductRecipeItem,
  RawMaterial,
} from "@/types/insumos";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 1000;
const MAX_ROWS = 15000;

async function fetchPaginated<T>(
  buildPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>
): Promise<{ data: T[]; error: { code?: string; message?: string } | null }> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const { data, error } = await buildPage(from, from + PAGE_SIZE - 1);
    if (error) return { data: rows, error };
    const batch = Array.isArray(data) ? data : [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return { data: rows, error: null };
}

export async function GET() {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const [
      integrations,
      materialsRes,
      batchesRes,
      recipesRes,
      suppliersRes,
      sellersRes,
      legacyPpfRes,
      mlVariationsRes,
      mlOptionsRes,
      myListingsRes,
    ] = await Promise.all([
      getMarketplaceIntegrations({
        userId: ctx.userId,
        organizationId: ctx.organizationId,
      }).catch(() => []),
      applyTenantFilter(
        admin.from("raw_materials").select("*").order("nome", { ascending: true }),
        ctx
      ),
      applyTenantFilter(
        admin
          .from("material_batches")
          .select("*")
          .order("data_compra", { ascending: true })
          .order("created_at", { ascending: true }),
        ctx
      ),
      applyTenantFilter(
        admin
          .from("product_recipes")
          .select("*, product_recipe_items(*)")
          .order("updated_at", { ascending: false }),
        ctx
      ),
      applyTenantFilter(
        admin
          .from("erp_suppliers")
          .select("*")
          .order("trade_name", { ascending: true }),
        ctx
      ),
      applyTenantFilter(
        admin
          .from("sellers")
          .select("id, name, color_hex, active")
          .order("name", { ascending: true }),
        ctx
      ),
      applyTenantFilter(
        admin.from("erp_ppf_rolls").select("id", { count: "exact", head: true }),
        ctx
      ),
      fetchPaginated<Record<string, unknown>>((from, to) =>
        applyTenantFilter(
          admin
            .from("ml_variations")
            .select("user_product_id, seller_id, variation_name, sku, available_quantity")
            .order("user_product_id", { ascending: true })
            .range(from, to),
          ctx
        )
      ),
      fetchPaginated<Record<string, unknown>>((from, to) =>
        applyTenantFilter(
          admin
            .from("ml_sale_options")
            .select(
              "item_id, user_product_id, seller_id, title, listing_type_id, active_price, base_price, sale_fee_amount, shipping_cost_amount, net_receive_amount, available_quantity, sold_quantity, status, thumbnail_url"
            )
            .neq("status", "closed")
            .order("item_id", { ascending: true })
            .range(from, to),
          ctx
        )
      ),
      fetchPaginated<Record<string, unknown>>((from, to) =>
        ctx.organizationId
          ? admin
              .from("my_listings")
              .select(
                "external_id, platform, seller_id, title, current_price, sale_fee_amount, shipping_cost, net_amount, available_quantity, sold_quantity, status, thumbnail_url, store_name, listing_type, products(sku), raw_data"
              )
              .or(`organization_id.eq.${ctx.organizationId},user_id.eq.${ctx.userId}`)
              .neq("status", "closed")
              .order("external_id", { ascending: true })
              .range(from, to)
          : admin
              .from("my_listings")
              .select(
                "external_id, platform, seller_id, title, current_price, sale_fee_amount, shipping_cost, net_amount, available_quantity, sold_quantity, status, thumbnail_url, store_name, listing_type, products(sku), raw_data"
              )
              .eq("user_id", ctx.userId)
              .neq("status", "closed")
              .order("external_id", { ascending: true })
              .range(from, to)
      ),
    ]);

    const stores: InsumosStoreOption[] = integrations.map((acc) => ({
      store_key: acc.store_key,
      platform: acc.platform === "shopee" ? "shopee" : "mercadolivre",
      account_name: acc.account_name,
    }));

    const sellers: InsumosSellerOption[] = !sellersRes.error
      ? ((sellersRes.data ?? []) as Array<Record<string, unknown>>).map((s) => ({
          id: String(s.id),
          name: String(s.name),
          color_hex: String(s.color_hex || "#0284C7"),
          active: Boolean(s.active),
        }))
      : [];

    const accountNameByStoreKey = new Map<string, string>();
    for (const acc of integrations) {
      accountNameByStoreKey.set(acc.store_key, acc.account_name);
    }

    if (
      isMissingTableError(materialsRes.error) ||
      isMissingTableError(batchesRes.error) ||
      isMissingTableError(recipesRes.error)
    ) {
      const emptyPayload: InsumosOverviewResponse = {
        success: true,
        schemaReady: false,
        batchTargetingSchemaReady: false,
        legacyPpfCount: legacyPpfRes.count ?? 0,
        materials: [],
        batches: [],
        recipes: [],
        listings: [],
        stores,
        sellers,
        suppliers: [],
        fullSuppliers: [],
        alerts: {
          belowMinStockCount: 0,
          lowBatchBalanceCount: 0,
          deficitMaterialsCount: 0,
          listingsWithoutBomCount: 0,
        },
        kpis: {
          totalActiveMaterials: 0,
          totalActiveBatches: 0,
          totalInventoryValue: 0,
          totalRecipesConfigured: 0,
        },
      };
      return NextResponse.json(emptyPayload);
    }

    if (materialsRes.error) throw new Error(materialsRes.error.message);
    if (batchesRes.error) throw new Error(batchesRes.error.message);
    if (recipesRes.error) throw new Error(recipesRes.error.message);

    const batchRows = (batchesRes.data ?? []) as Array<Record<string, unknown>>;
    const batchTargetingSchemaReady =
      batchRows.length > 0 ? "target_store_keys" in batchRows[0] : true;

    const rawBatches = batchRows.map(
      (b): MaterialBatch => ({
        id: String(b.id),
        organization_id: (b.organization_id as string | null) ?? null,
        user_id: (b.user_id as string | null) ?? null,
        raw_material_id: String(b.raw_material_id),
        supplier_id: (b.supplier_id as string | null) ?? null,
        fornecedor: (b.fornecedor as string | null) ?? null,
        codigo_lote: String(b.codigo_lote),
        nota_fiscal: (b.nota_fiscal as string | null) ?? null,
        data_compra: String(b.data_compra),
        custo_total_pago: Number(b.custo_total_pago || 0),
        quantidade_inicial: Number(b.quantidade_inicial || 0),
        quantidade_atual: Number(b.quantidade_atual || 0),
        largura_cm:
          b.largura_cm !== null && b.largura_cm !== undefined ? Number(b.largura_cm) : null,
        comprimento_m:
          b.comprimento_m !== null && b.comprimento_m !== undefined
            ? Number(b.comprimento_m)
            : null,
        custo_unitario_calculado: Number(b.custo_unitario_calculado || 0),
        pedidos_atendidos_count: Number(b.pedidos_atendidos_count || 0),
        custo_consumido_acumulado: Number(b.custo_consumido_acumulado || 0),
        target_store_keys: Array.isArray(b.target_store_keys)
          ? b.target_store_keys.map(String).filter(Boolean)
          : [],
        target_seller_ids: Array.isArray(b.target_seller_ids)
          ? b.target_seller_ids.map(String).filter(Boolean)
          : [],
        status: (b.status as MaterialBatch["status"]) || "ativo",
        esgotado_em: (b.esgotado_em as string | null) ?? null,
        legacy_ppf_lot_id: (b.legacy_ppf_lot_id as string | null) ?? null,
        notas: (b.notas as string | null) ?? null,
        created_at: String(b.created_at),
        updated_at: String(b.updated_at),
      })
    );

    const batchesByMaterialId = new Map<string, MaterialBatch[]>();
    for (const batch of rawBatches) {
      const list = batchesByMaterialId.get(batch.raw_material_id) ?? [];
      list.push(batch);
      batchesByMaterialId.set(batch.raw_material_id, list);
    }

    const materials = ((materialsRes.data ?? []) as Array<Record<string, unknown>>).map(
      (m): RawMaterial => {
        const id = String(m.id);
        const matBatches = batchesByMaterialId.get(id) ?? [];
        const activeBatch = findCurrentFifoBatch(matBatches);
        return {
          id,
          organization_id: (m.organization_id as string | null) ?? null,
          user_id: (m.user_id as string | null) ?? null,
          codigo: (m.codigo as string | null) ?? null,
          nome: String(m.nome),
          categoria: m.categoria as RawMaterial["categoria"],
          subcategoria: (m.subcategoria as string | null) ?? null,
          unidade_base: m.unidade_base as RawMaterial["unidade_base"],
          cost_bucket: (m.cost_bucket as RawMaterial["cost_bucket"]) || "material",
          largura_padrao_cm:
            m.largura_padrao_cm !== null && m.largura_padrao_cm !== undefined
              ? Number(m.largura_padrao_cm)
              : null,
          comprimento_padrao_m:
            m.comprimento_padrao_m !== null && m.comprimento_padrao_m !== undefined
              ? Number(m.comprimento_padrao_m)
              : null,
          peso_padrao_g:
            m.peso_padrao_g !== null && m.peso_padrao_g !== undefined
              ? Number(m.peso_padrao_g)
              : null,
          volume_padrao_ml:
            m.volume_padrao_ml !== null && m.volume_padrao_ml !== undefined
              ? Number(m.volume_padrao_ml)
              : null,
          perda_padrao_pct: Number(m.perda_padrao_pct || 0),
          estoque_minimo_alerta: Number(m.estoque_minimo_alerta || 0),
          saldo_total_atual: Number(m.saldo_total_atual || 0),
          deficit_pendente: Number(m.deficit_pendente || 0),
          custo_unitario_vigente: Number(
            activeBatch?.custo_unitario_calculado ?? m.custo_unitario_vigente ?? 0
          ),
          legacy_ppf_roll_id: (m.legacy_ppf_roll_id as string | null) ?? null,
          notas: (m.notas as string | null) ?? null,
          ativo: Boolean(m.ativo),
          created_at: String(m.created_at),
          updated_at: String(m.updated_at),
          batches: matBatches,
          active_batch: activeBatch,
        };
      }
    );

    const materialsById = new Map(materials.map((m) => [m.id, m]));

    const recipes = ((recipesRes.data ?? []) as Array<Record<string, unknown>>).map(
      (r): ProductRecipe => {
        const rawItems = Array.isArray(r.product_recipe_items)
          ? (r.product_recipe_items as Array<Record<string, unknown>>)
          : [];
        const mappedItems: ProductRecipeItem[] = rawItems
          .map((ri) => ({
            id: String(ri.id),
            recipe_id: String(ri.recipe_id),
            raw_material_id: String(ri.raw_material_id),
            modo_medida: (ri.modo_medida as ProductRecipeItem["modo_medida"]) || "direto",
            largura_cm:
              ri.largura_cm !== null && ri.largura_cm !== undefined ? Number(ri.largura_cm) : null,
            comprimento_cm:
              ri.comprimento_cm !== null && ri.comprimento_cm !== undefined
                ? Number(ri.comprimento_cm)
                : null,
            multiplicador_pecas: Number(ri.multiplicador_pecas || 1),
            perda_pct: Number(ri.perda_pct || 0),
            quantidade_base: Number(ri.quantidade_base || 0),
            ordem: Number(ri.ordem || 0),
            notas: (ri.notas as string | null) ?? null,
            created_at: String(ri.created_at),
          }))
          .sort((a, b) => a.ordem - b.ordem);

        const computed = computeRecipeCosts(mappedItems, materialsById);

        return {
          id: String(r.id),
          organization_id: (r.organization_id as string | null) ?? null,
          user_id: (r.user_id as string | null) ?? null,
          platform: (r.platform as ProductRecipe["platform"]) || "mercadolivre",
          external_listing_id: (r.external_listing_id as string | null) ?? null,
          variation_id: String(r.variation_id || ""),
          sku: (r.sku as string | null) ?? null,
          titulo_anuncio_snapshot: (r.titulo_anuncio_snapshot as string | null) ?? null,
          preco_venda_referencia:
            r.preco_venda_referencia !== null && r.preco_venda_referencia !== undefined
              ? Number(r.preco_venda_referencia)
              : null,
          taxa_liquida_referencia:
            r.taxa_liquida_referencia !== null && r.taxa_liquida_referencia !== undefined
              ? Number(r.taxa_liquida_referencia)
              : null,
          ativo: Boolean(r.ativo),
          activated_at: String(r.activated_at),
          notas: (r.notas as string | null) ?? null,
          created_at: String(r.created_at),
          updated_at: String(r.updated_at),
          items: computed.enrichedItems,
          computed_bom_cost: computed.totalCost,
          computed_buckets: computed.buckets,
        };
      }
    );

    // Indexa ml_variations para enriquecer SKU, nome de variação e anúncios irmãos (Clássico + Premium)
    const variationByUpId = new Map<
      string,
      { sku: string | null; variation_name: string | null; available_quantity: number }
    >();
    if (!mlVariationsRes.error) {
      for (const v of mlVariationsRes.data) {
        const upId = String(v.user_product_id || "");
        if (!upId) continue;
        variationByUpId.set(upId, {
          sku: v.sku ? String(v.sku) : null,
          variation_name: v.variation_name ? String(v.variation_name) : null,
          available_quantity: Number(v.available_quantity || 0),
        });
      }
    }

    // Mapeia irmãos Clássico/Premium que compartilham o mesmo `user_product_id`
    const itemIdsByUpId = new Map<string, string[]>();
    if (!mlOptionsRes.error) {
      for (const o of mlOptionsRes.data) {
        const upId = String(o.user_product_id || "");
        const extId = String(o.item_id || "").trim().toUpperCase();
        if (!upId || !extId) continue;
        const list = itemIdsByUpId.get(upId) ?? [];
        if (!list.includes(extId)) list.push(extId);
        itemIdsByUpId.set(upId, list);
      }
    }

    const listingMap = new Map<string, ListingBomCandidate>();

    if (!myListingsRes.error) {
      for (const m of myListingsRes.data) {
        const extId = String(m.external_id || "").trim().toUpperCase();
        if (!extId) continue;
        const platform =
          String(m.platform || "mercadolivre") === "shopee" ? "shopee" : "mercadolivre";
        const key = `${platform}:${extId}`;
        const prodField = m.products as { sku?: string } | Array<{ sku?: string }> | null;
        const prod = Array.isArray(prodField) ? prodField[0] : prodField;
        const raw =
          m.raw_data && typeof m.raw_data === "object"
            ? (m.raw_data as Record<string, unknown>)
            : {};
        const sellerId =
          (m.seller_id ? String(m.seller_id) : "") ||
          (raw.seller_id ? String(raw.seller_id) : "") ||
          null;
        const storeKey = sellerId ? buildCanonicalStoreKey(platform, sellerId) : null;
        const storeName =
          (storeKey && accountNameByStoreKey.get(storeKey)) ||
          (m.store_name ? String(m.store_name) : "") ||
          (platform === "shopee" ? "Shopee" : "Mercado Livre");

        const sku = prod?.sku || (raw.sku ? String(raw.sku) : null);
        const price = Number(m.current_price || 0);
        const fee = Number(m.sale_fee_amount ?? raw.sale_fee_amount ?? price * 0.16);
        const ship = Number(m.shipping_cost ?? raw.shipping_cost ?? 0);
        const net =
          m.net_amount !== null && m.net_amount !== undefined
            ? Number(m.net_amount)
            : round2(Math.max(0, price - fee - ship));
        const lType = String(m.listing_type || "");
        const channelLabel =
          platform === "mercadolivre"
            ? lType.includes("pro")
              ? "Premium"
              : "Clássico"
            : null;

        listingMap.set(key, {
          external_listing_id: extId,
          platform,
          store_key: storeKey,
          store_name: storeName,
          sku,
          variation_name: (raw.variation_label as string | null) ?? null,
          channel_label: channelLabel,
          sibling_listing_ids: [],
          title: String(m.title || extId),
          thumbnail_url: (m.thumbnail_url as string | null) ?? null,
          price,
          sale_fee_amount: round2(fee),
          shipping_cost: round2(ship),
          net_receive_estimate: round2(net),
          available_quantity: Number(m.available_quantity || 0),
          sold_quantity: Number(m.sold_quantity || 0),
          status: String(m.status || "active"),
        });
      }
    }

    if (!mlOptionsRes.error) {
      for (const o of mlOptionsRes.data) {
        const extId = String(o.item_id || "").trim().toUpperCase();
        if (!extId) continue;
        const key = `mercadolivre:${extId}`;
        const existing = listingMap.get(key);
        const sellerId = o.seller_id ? String(o.seller_id) : null;
        const storeKey = sellerId
          ? buildCanonicalStoreKey("mercadolivre", sellerId)
          : existing?.store_key ?? null;
        const storeName =
          (storeKey && accountNameByStoreKey.get(storeKey)) ||
          existing?.store_name ||
          "Mercado Livre";

        const upId = o.user_product_id ? String(o.user_product_id) : "";
        const varMeta = upId ? variationByUpId.get(upId) : null;
        const siblings = (upId ? itemIdsByUpId.get(upId) ?? [] : []).filter(
          (id) => id !== extId
        );

        const price = Number(o.active_price ?? o.base_price ?? existing?.price ?? 0);
        const fee = Number(o.sale_fee_amount ?? existing?.sale_fee_amount ?? price * 0.16);
        const ship = Number(o.shipping_cost_amount ?? existing?.shipping_cost ?? 0);
        const net =
          o.net_receive_amount !== null && o.net_receive_amount !== undefined
            ? Number(o.net_receive_amount)
            : round2(Math.max(0, price - fee - ship));
        const lType = String(o.listing_type_id || "");
        const channelLabel = lType.includes("pro") ? "Premium" : "Clássico";

        listingMap.set(key, {
          external_listing_id: extId,
          platform: "mercadolivre",
          store_key: storeKey,
          store_name: storeName,
          sku: varMeta?.sku || existing?.sku || null,
          variation_name:
            varMeta?.variation_name && varMeta.variation_name !== "Padrão"
              ? varMeta.variation_name
              : existing?.variation_name ?? null,
          channel_label: channelLabel,
          sibling_listing_ids: siblings,
          title: String(o.title || existing?.title || extId),
          thumbnail_url: (o.thumbnail_url as string | null) ?? existing?.thumbnail_url ?? null,
          price,
          sale_fee_amount: round2(fee),
          shipping_cost: round2(ship),
          net_receive_estimate: round2(net),
          available_quantity: Number(
            varMeta?.available_quantity ?? o.available_quantity ?? existing?.available_quantity ?? 0
          ),
          sold_quantity: Number(o.sold_quantity ?? existing?.sold_quantity ?? 0),
          status: String(o.status || "active"),
        });
      }
    }

    const listings = Array.from(listingMap.values()).sort(
      (a, b) => b.sold_quantity - a.sold_quantity || a.title.localeCompare(b.title)
    );

    const fullSuppliers: ErpSupplier[] = !suppliersRes.error
      ? ((suppliersRes.data ?? []) as ErpSupplier[])
      : [];

    const suppliers: InsumosSupplierOption[] = fullSuppliers
      .filter((s) => s.active)
      .map((s) => ({
        id: s.id,
        trade_name: s.trade_name,
        code: s.code,
      }));

    const activeMaterials = materials.filter((m) => m.ativo);
    const activeBatches = rawBatches.filter(
      (b) => b.status === "ativo" && b.quantidade_atual > 0
    );

    const belowMinStockCount = activeMaterials.filter(
      (m) => m.estoque_minimo_alerta > 0 && m.saldo_total_atual <= m.estoque_minimo_alerta
    ).length;

    const lowBatchBalanceCount = activeBatches.filter((b) => {
      if (b.quantidade_inicial <= 0) return false;
      const pct = (b.quantidade_atual / b.quantidade_inicial) * 100;
      return pct < 15;
    }).length;

    const deficitMaterialsCount = activeMaterials.filter((m) => m.deficit_pendente > 0).length;

    const recipeListingKeys = new Set(
      recipes
        .filter((r) => r.ativo && r.external_listing_id)
        .map((r) => `${r.platform}:${String(r.external_listing_id).toUpperCase()}`)
    );
    const recipeSkus = new Set(
      recipes
        .filter((r) => r.ativo && r.sku)
        .map((r) => String(r.sku).toUpperCase())
    );

    const listingsWithoutBomCount = listings.filter((l) => {
      const hasByListing = recipeListingKeys.has(`${l.platform}:${l.external_listing_id}`);
      const hasBySku = l.sku ? recipeSkus.has(l.sku.toUpperCase()) : false;
      return !hasByListing && !hasBySku;
    }).length;

    const totalInventoryValue = round2(
      activeBatches.reduce(
        (acc, b) => acc + Number(b.quantidade_atual) * Number(b.custo_unitario_calculado),
        0
      )
    );

    const legacyAlreadyImported = materials.filter((m) => m.legacy_ppf_roll_id !== null).length;
    const rawLegacyCount = legacyPpfRes.count ?? 0;

    const responsePayload: InsumosOverviewResponse = {
      success: true,
      schemaReady: true,
      batchTargetingSchemaReady,
      legacyPpfCount: Math.max(0, rawLegacyCount - legacyAlreadyImported),
      materials,
      batches: rawBatches,
      recipes,
      listings,
      stores,
      sellers,
      suppliers,
      fullSuppliers,
      alerts: {
        belowMinStockCount,
        lowBatchBalanceCount,
        deficitMaterialsCount,
        listingsWithoutBomCount,
      },
      kpis: {
        totalActiveMaterials: activeMaterials.length,
        totalActiveBatches: activeBatches.length,
        totalInventoryValue,
        totalRecipesConfigured: recipes.filter((r) => r.ativo).length,
      },
    };

    return NextResponse.json(responsePayload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao carregar módulo de insumos.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
