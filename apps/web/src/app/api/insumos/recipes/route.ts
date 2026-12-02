import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  applyTenantFilter,
  upsertTenantCostTemplate,
} from "@/lib/mercadolivre/tenant-scope";
import { upsertProductRecipeSchema } from "@/lib/validators/insumos";
import { round2 } from "@/lib/insumos/unit-conversions";
import type { RawMaterialCostBucket } from "@/types/insumos";

export const dynamic = "force-dynamic";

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
    let targetRecipeId = d.id || null;

    // Se não enviou `id`, verifica se já existe Ficha Técnica para este mesmo anúncio/SKU no tenant
    if (!targetRecipeId) {
      if (cleanListingId) {
        const { data: existingByListing } = await applyTenantFilter(
          admin
            .from("product_recipes")
            .select("id")
            .eq("platform", d.platform)
            .ilike("external_listing_id", cleanListingId)
            .eq("variation_id", cleanVariation),
          ctx
        ).maybeSingle();

        if (existingByListing?.id) {
          targetRecipeId = String(existingByListing.id);
        }
      } else if (cleanSku) {
        const { data: existingBySku } = await applyTenantFilter(
          admin
            .from("product_recipes")
            .select("id")
            .eq("platform", d.platform)
            .is("external_listing_id", null)
            .ilike("sku", cleanSku),
          ctx
        ).maybeSingle();

        if (existingBySku?.id) {
          targetRecipeId = String(existingBySku.id);
        }
      }
    }

    let savedRecipeId: string;

    if (targetRecipeId) {
      const { data: updated, error: updErr } = await applyTenantFilter(
        admin
          .from("product_recipes")
          .update({
            platform: d.platform,
            external_listing_id: cleanListingId,
            variation_id: cleanVariation,
            sku: cleanSku,
            titulo_anuncio_snapshot: d.titulo_anuncio_snapshot?.trim() || null,
            preco_venda_referencia: d.preco_venda_referencia ?? null,
            taxa_liquida_referencia: d.taxa_liquida_referencia ?? null,
            ativo: d.ativo,
            notas: d.notas?.trim() || null,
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
          platform: d.platform,
          external_listing_id: cleanListingId,
          variation_id: cleanVariation,
          sku: cleanSku,
          titulo_anuncio_snapshot: d.titulo_anuncio_snapshot?.trim() || null,
          preco_venda_referencia: d.preco_venda_referencia ?? null,
          taxa_liquida_referencia: d.taxa_liquida_referencia ?? null,
          ativo: d.ativo,
          activated_at: new Date().toISOString(),
          notas: d.notas?.trim() || null,
        })
        .select("id")
        .single();

      if (insErr || !created) {
        throw new Error(insErr?.message || "Falha ao criar Ficha Técnica.");
      }
      savedRecipeId = String(created.id);
    }

    const itemsPayload = d.items.map((item, idx) => ({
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

    // Sincroniza opcionalmente o custo padrão vigente em `product_cost_templates` (sem alterar pedidos passados)
    if (d.sync_cost_template && cleanListingId && d.platform === "mercadolivre") {
      const materialIds = Array.from(new Set(d.items.map((i) => i.raw_material_id)));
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

      for (const item of d.items) {
        const ref = matMap.get(item.raw_material_id);
        if (!ref) continue;
        const c = round2(Number(item.quantidade_base) * Number(ref.custo_unitario_vigente || 0));
        buckets[ref.cost_bucket || "material"] = round2(
          buckets[ref.cost_bucket || "material"] + c
        );
      }

      await upsertTenantCostTemplate(ctx, {
        mlb_id: cleanListingId,
        sku: cleanSku ?? undefined,
        material_cost: buckets.material,
        packaging_cost: buckets.packaging,
        accessories_kit_cost: buckets.accessories_kit,
        printing_cost: buckets.printing,
      }).catch(() => null);
    }

    return NextResponse.json({ success: true, recipe_id: savedRecipeId });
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
