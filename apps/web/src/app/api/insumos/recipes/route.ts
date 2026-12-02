import { NextRequest, NextResponse } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  applyTenantFilter,
  upsertTenantCostTemplate,
} from "@/lib/mercadolivre/tenant-scope";
import { upsertProductRecipeSchema } from "@/lib/validators/insumos";
import { round2 } from "@/lib/insumos/unit-conversions";
import type { RawMaterialCostBucket } from "@/types/insumos";

export const dynamic = "force-dynamic";

async function upsertSingleTargetRecipe(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  ctx: Pick<AuthContext, "userId" | "organizationId">;
  explicitId: string | null;
  platform: "mercadolivre" | "shopee" | "universal";
  cleanListingId: string | null;
  cleanVariation: string;
  cleanSku: string | null;
  tituloSnapshot: string | null;
  precoRef: number | null;
  taxaLiquidaRef: number | null;
  ativo: boolean;
  notas: string | null;
  items: Array<{
    raw_material_id: string;
    modo_medida: string;
    largura_cm?: number | null;
    comprimento_cm?: number | null;
    multiplicador_pecas?: number;
    perda_pct?: number;
    quantidade_base: number;
    ordem?: number;
    notas?: string | null;
  }>;
}): Promise<string> {
  const { admin, ctx } = params;
  let targetRecipeId = params.explicitId;

  if (!targetRecipeId) {
    if (params.cleanListingId) {
      const { data: existingByListing } = await applyTenantFilter(
        admin
          .from("product_recipes")
          .select("id")
          .eq("platform", params.platform)
          .ilike("external_listing_id", params.cleanListingId)
          .eq("variation_id", params.cleanVariation),
        ctx
      ).maybeSingle();
      if (existingByListing?.id) targetRecipeId = String(existingByListing.id);
    } else if (params.cleanSku) {
      const { data: existingBySku } = await applyTenantFilter(
        admin
          .from("product_recipes")
          .select("id")
          .eq("platform", params.platform)
          .is("external_listing_id", null)
          .ilike("sku", params.cleanSku),
        ctx
      ).maybeSingle();
      if (existingBySku?.id) targetRecipeId = String(existingBySku.id);
    }
  }

  let savedRecipeId: string;

  if (targetRecipeId) {
    const { data: updated, error: updErr } = await applyTenantFilter(
      admin
        .from("product_recipes")
        .update({
          platform: params.platform,
          external_listing_id: params.cleanListingId,
          variation_id: params.cleanVariation,
          sku: params.cleanSku,
          titulo_anuncio_snapshot: params.tituloSnapshot,
          preco_venda_referencia: params.precoRef,
          taxa_liquida_referencia: params.taxaLiquidaRef,
          ativo: params.ativo,
          notas: params.notas,
        })
        .eq("id", targetRecipeId)
        .select("id"),
      ctx
    ).single();

    if (updErr || !updated) {
      throw new Error(updErr?.message || "Ficha Técnica não encontrada para edição.");
    }
    savedRecipeId = String(updated.id);
    await admin.from("product_recipe_items").delete().eq("recipe_id", savedRecipeId);
  } else {
    const { data: created, error: insErr } = await admin
      .from("product_recipes")
      .insert({
        organization_id: ctx.organizationId,
        user_id: ctx.userId,
        platform: params.platform,
        external_listing_id: params.cleanListingId,
        variation_id: params.cleanVariation,
        sku: params.cleanSku,
        titulo_anuncio_snapshot: params.tituloSnapshot,
        preco_venda_referencia: params.precoRef,
        taxa_liquida_referencia: params.taxaLiquidaRef,
        ativo: params.ativo,
        activated_at: new Date().toISOString(),
        notas: params.notas,
      })
      .select("id")
      .single();

    if (insErr || !created) {
      throw new Error(insErr?.message || "Falha ao criar Ficha Técnica.");
    }
    savedRecipeId = String(created.id);
  }

  const itemsPayload = params.items.map((item, idx) => ({
    recipe_id: savedRecipeId,
    raw_material_id: item.raw_material_id,
    modo_medida: item.modo_medida,
    largura_cm: item.largura_cm ?? null,
    comprimento_cm: item.comprimento_cm ?? null,
    multiplicador_pecas: item.multiplicador_pecas ?? 1,
    perda_pct: item.perda_pct ?? 0,
    quantidade_base: item.quantidade_base,
    ordem: item.ordem ?? idx,
    notas: item.notas?.trim() || null,
  }));

  const { error: itemsErr } = await admin.from("product_recipe_items").insert(itemsPayload);
  if (itemsErr) {
    throw new Error(`Falha ao salvar itens da Ficha Técnica: ${itemsErr.message}`);
  }

  return savedRecipeId;
}

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = upsertProductRecipeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Dados da receita inválidos." },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();
  const cleanListingId = d.external_listing_id?.trim().toUpperCase() || null;
  const cleanSku = d.sku?.trim().toUpperCase() || null;
  const cleanVariation = d.variation_id?.trim() || "";

  try {
    const savedRecipeId = await upsertSingleTargetRecipe({
      admin,
      ctx,
      explicitId: d.id || null,
      platform: d.platform,
      cleanListingId,
      cleanVariation,
      cleanSku,
      tituloSnapshot: d.titulo_anuncio_snapshot?.trim() || null,
      precoRef: d.preco_venda_referencia ?? null,
      taxaLiquidaRef: d.taxa_liquida_referencia ?? null,
      ativo: d.ativo,
      notas: d.notas?.trim() || null,
      items: d.items,
    });

    // Propaga automaticamente para anúncios irmãos (ex: par Clássico + Premium do mesmo produto)
    const siblingIds = (d.also_apply_to_siblings ?? [])
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0 && s !== cleanListingId);

    for (const sibId of siblingIds) {
      await upsertSingleTargetRecipe({
        admin,
        ctx,
        explicitId: null,
        platform: d.platform,
        cleanListingId: sibId,
        cleanVariation,
        cleanSku,
        tituloSnapshot: d.titulo_anuncio_snapshot?.trim() || null,
        precoRef: null,
        taxaLiquidaRef: null,
        ativo: d.ativo,
        notas: d.notas?.trim() || null,
        items: d.items,
      });
    }

    if (d.sync_cost_template && d.platform === "mercadolivre") {
      const mlTargets = [cleanListingId, ...siblingIds].filter(
        (id): id is string => Boolean(id)
      );

      if (mlTargets.length > 0) {
        const materialIds = Array.from(new Set(d.items.map((i) => i.raw_material_id)));
        const { data: mats } = await applyTenantFilter(
          admin
            .from("raw_materials")
            .select("id, cost_bucket, custo_unitario_vigente")
            .in("id", materialIds),
          ctx
        );

        const matMap = new Map(
          (
            (mats ?? []) as Array<{
              id: string;
              cost_bucket: RawMaterialCostBucket;
              custo_unitario_vigente: number;
            }>
          ).map((m) => [m.id, m])
        );

        const buckets = {
          material: 0,
          packaging: 0,
          accessories_kit: 0,
          printing: 0,
        };

        for (const item of d.items) {
          const ref = matMap.get(item.raw_material_id);
          if (!ref) continue;
          const c = round2(
            Number(item.quantidade_base) * Number(ref.custo_unitario_vigente || 0)
          );
          buckets[ref.cost_bucket || "material"] = round2(
            buckets[ref.cost_bucket || "material"] + c
          );
        }

        await Promise.all(
          mlTargets.map((mlb) =>
            upsertTenantCostTemplate(ctx, {
              mlb_id: mlb,
              sku: cleanSku ?? undefined,
              material_cost: buckets.material,
              packaging_cost: buckets.packaging,
              accessories_kit_cost: buckets.accessories_kit,
              printing_cost: buckets.printing,
            }).catch(() => null)
          )
        );
      }
    }

    return NextResponse.json({
      success: true,
      recipe_id: savedRecipeId,
      siblings_updated: siblingIds.length,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao salvar Ficha Técnica.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ success: false, error: "ID da receita obrigatório." }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const { error } = await applyTenantFilter(
      admin.from("product_recipes").delete().eq("id", id),
      ctx
    );
    if (error) throw new Error(error.message);
    return NextResponse.json({ success: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao excluir Ficha Técnica.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
