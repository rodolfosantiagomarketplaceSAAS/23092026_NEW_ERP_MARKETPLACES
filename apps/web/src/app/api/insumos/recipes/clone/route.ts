import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  applyTenantFilter,
  upsertTenantCostTemplate,
} from "@/lib/mercadolivre/tenant-scope";
import { cloneProductRecipeSchema } from "@/lib/validators/insumos";
import { round2 } from "@/lib/insumos/unit-conversions";
import type { RawMaterialCostBucket } from "@/types/insumos";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = cloneProductRecipeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Parâmetros de clonagem inválidos." },
      { status: 400 }
    );
  }

  const { source_recipe_id, targets, sync_cost_template } = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    const { data: sourceRecipe, error: srcErr } = await applyTenantFilter(
      admin
        .from("product_recipes")
        .select("*, product_recipe_items(*)")
        .eq("id", source_recipe_id),
      ctx
    ).single();

    if (srcErr || !sourceRecipe) {
      return NextResponse.json(
        { success: false, error: "Ficha Técnica de origem não encontrada." },
        { status: 404 }
      );
    }

    const sourceItems = Array.isArray(sourceRecipe.product_recipe_items)
      ? (sourceRecipe.product_recipe_items as Array<Record<string, unknown>>)
      : [];

    if (sourceItems.length === 0) {
      return NextResponse.json(
        { success: false, error: "A Ficha Técnica de origem não possui insumos." },
        { status: 400 }
      );
    }

    // Pré-calcula os custos por categoria para atualizar `product_cost_templates` sem N+1
    const materialIds = Array.from(
      new Set(sourceItems.map((i) => String(i.raw_material_id)))
    );
    const { data: mats } = await applyTenantFilter(
      admin
        .from("raw_materials")
        .select("id, cost_bucket, custo_unitario_vigente")
        .in("id", materialIds),
      ctx
    );
    const matMap = new Map(
      ((mats ?? []) as Array<{ id: string; cost_bucket: RawMaterialCostBucket; custo_unitario_vigente: number }>).map(
        (m) => [m.id, m]
      )
    );

    const buckets = {
      material: 0,
      packaging: 0,
      accessories_kit: 0,
      printing: 0,
    };
    for (const item of sourceItems) {
      const ref = matMap.get(String(item.raw_material_id));
      if (!ref) continue;
      const c = round2(Number(item.quantidade_base || 0) * Number(ref.custo_unitario_vigente || 0));
      buckets[ref.cost_bucket || "material"] = round2(
        buckets[ref.cost_bucket || "material"] + c
      );
    }

    let clonedCount = 0;

    for (const t of targets) {
      const cleanListing = t.external_listing_id?.trim().toUpperCase() || null;
      const cleanSku = t.sku?.trim().toUpperCase() || null;
      const cleanVar = t.variation_id?.trim() || "";
      if (!cleanListing && !cleanSku) continue;

      let existingId: string | null = null;
      if (cleanListing) {
        const { data: ex } = await applyTenantFilter(
          admin
            .from("product_recipes")
            .select("id")
            .eq("platform", t.platform)
            .ilike("external_listing_id", cleanListing)
            .eq("variation_id", cleanVar),
          ctx
        ).maybeSingle();
        if (ex?.id) existingId = String(ex.id);
      }

      let destRecipeId: string;
      if (existingId) {
        await applyTenantFilter(
          admin
            .from("product_recipes")
            .update({
              sku: cleanSku,
              titulo_anuncio_snapshot: t.titulo_anuncio_snapshot ?? null,
              preco_venda_referencia: t.preco_venda_referencia ?? null,
              taxa_liquida_referencia: t.taxa_liquida_referencia ?? null,
              ativo: true,
              notas: sourceRecipe.notas ?? null,
            })
            .eq("id", existingId),
          ctx
        );
        await admin.from("product_recipe_items").delete().eq("recipe_id", existingId);
        destRecipeId = existingId;
      } else {
        const { data: created, error: cErr } = await admin
          .from("product_recipes")
          .insert({
            organization_id: ctx.organizationId,
            user_id: ctx.userId,
            platform: t.platform,
            external_listing_id: cleanListing,
            variation_id: cleanVar,
            sku: cleanSku,
            titulo_anuncio_snapshot: t.titulo_anuncio_snapshot ?? null,
            preco_venda_referencia: t.preco_venda_referencia ?? null,
            taxa_liquida_referencia: t.taxa_liquida_referencia ?? null,
            ativo: true,
            activated_at: new Date().toISOString(),
            notas: sourceRecipe.notas ?? null,
          })
          .select("id")
          .single();

        if (cErr || !created) continue;
        destRecipeId = String(created.id);
      }

      const clonedItems = sourceItems.map((si) => ({
        recipe_id: destRecipeId,
        raw_material_id: String(si.raw_material_id),
        modo_medida: String(si.modo_medida || "direto"),
        largura_cm: si.largura_cm !== null ? Number(si.largura_cm) : null,
        comprimento_cm: si.comprimento_cm !== null ? Number(si.comprimento_cm) : null,
        multiplicador_pecas: Number(si.multiplicador_pecas || 1),
        perda_pct: Number(si.perda_pct || 0),
        quantidade_base: Number(si.quantidade_base),
        ordem: Number(si.ordem || 0),
        notas: (si.notas as string | null) ?? null,
      }));

      await admin.from("product_recipe_items").insert(clonedItems);

      if (sync_cost_template && cleanListing && t.platform === "mercadolivre") {
        await upsertTenantCostTemplate(ctx, {
          mlb_id: cleanListing,
          sku: cleanSku ?? undefined,
          material_cost: buckets.material,
          packaging_cost: buckets.packaging,
          accessories_kit_cost: buckets.accessories_kit,
          printing_cost: buckets.printing,
        }).catch(() => null);
      }

      clonedCount += 1;
    }

    return NextResponse.json({ success: true, cloned_count: clonedCount });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao clonar Ficha Técnica.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
