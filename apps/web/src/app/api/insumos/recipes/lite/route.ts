import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { applyTenantFilter, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import { computeRecipeCosts } from "@/lib/insumos/unit-conversions";
import type { ProductRecipe, ProductRecipeItem, RawMaterial } from "@/types/insumos";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const [materialsRes, recipesRes] = await Promise.all([
      applyTenantFilter(
        admin
          .from("raw_materials")
          .select("*")
          .eq("ativo", true)
          .order("nome", { ascending: true }),
        ctx
      ),
      applyTenantFilter(
        admin
          .from("product_recipes")
          .select("*, product_recipe_items(*)")
          .eq("ativo", true),
        ctx
      ),
    ]);

    if (isMissingTableError(materialsRes.error) || isMissingTableError(recipesRes.error)) {
      return NextResponse.json({
        success: true,
        schemaReady: false,
        materials: [],
        recipes: [],
      });
    }

    if (materialsRes.error) throw new Error(materialsRes.error.message);
    if (recipesRes.error) throw new Error(recipesRes.error.message);

    const materials = ((materialsRes.data ?? []) as Array<Record<string, unknown>>).map(
      (m): RawMaterial => ({
        id: String(m.id),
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
        custo_unitario_vigente: Number(m.custo_unitario_vigente || 0),
        legacy_ppf_roll_id: (m.legacy_ppf_roll_id as string | null) ?? null,
        notas: (m.notas as string | null) ?? null,
        ativo: Boolean(m.ativo),
        created_at: String(m.created_at),
        updated_at: String(m.updated_at),
      })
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

    return NextResponse.json({
      success: true,
      schemaReady: true,
      materials,
      recipes,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao carregar fichas técnicas.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
