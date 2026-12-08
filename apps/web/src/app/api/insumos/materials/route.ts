import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  applyTenantFilter,
  isMissingColumnError,
} from "@/lib/mercadolivre/tenant-scope";
import {
  createRawMaterialSchema,
  updateRawMaterialSchema,
} from "@/lib/validators/insumos";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = createRawMaterialSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Dados inválidos." },
      { status: 400 }
    );
  }

  const { initial_batch, ...materialFields } = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    const baseInsert: Record<string, unknown> = {
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      codigo: materialFields.codigo?.trim() || null,
      nome: materialFields.nome.trim(),
      categoria: materialFields.categoria,
      unidade_base: materialFields.unidade_base,
      cost_bucket: materialFields.cost_bucket,
      largura_padrao_cm: materialFields.largura_padrao_cm ?? null,
      comprimento_padrao_m: materialFields.comprimento_padrao_m ?? null,
      peso_padrao_g: materialFields.peso_padrao_g ?? null,
      perda_padrao_pct: materialFields.perda_padrao_pct ?? 0,
      estoque_minimo_alerta: materialFields.estoque_minimo_alerta ?? 0,
      notas: materialFields.notas ?? null,
      ativo: materialFields.ativo ?? true,
    };

    let insertRes = await admin
      .from("raw_materials")
      .insert({
        ...baseInsert,
        subcategoria: materialFields.subcategoria?.trim() || null,
        volume_padrao_ml: materialFields.volume_padrao_ml ?? null,
      })
      .select("*")
      .single();

    if (insertRes.error && isMissingColumnError(insertRes.error)) {
      insertRes = await admin
        .from("raw_materials")
        .insert(baseInsert)
        .select("*")
        .single();
    }

    if (insertRes.error || !insertRes.data) {
      if (insertRes.error?.code === "23514") {
        throw new Error(
          "Execute a migration complementar 20261202120000 no SQL Editor do Supabase para liberar as novas categorias/unidades (ml, L, rolos lineares e outros)."
        );
      }
      throw new Error(insertRes.error?.message || "Falha ao cadastrar insumo.");
    }

    const createdMaterial = insertRes.data;

    if (initial_batch) {
      const qtyAtual =
        initial_batch.quantidade_atual !== undefined
          ? initial_batch.quantidade_atual
          : initial_batch.quantidade_inicial;

      const cleanStoreKeys = Array.from(
        new Set((initial_batch.target_store_keys ?? []).map((s) => s.trim()).filter(Boolean))
      );
      const cleanSellerIds = Array.from(
        new Set((initial_batch.target_seller_ids ?? []).map((s) => s.trim()).filter(Boolean))
      );

      if (cleanSellerIds.length > 0) {
        const { data: validSellers, error: selErr } = await applyTenantFilter(
          admin.from("sellers").select("id").in("id", cleanSellerIds),
          ctx
        );
        if (selErr || (validSellers?.length ?? 0) !== cleanSellerIds.length) {
          throw new Error(
            "Insumo criado, mas um ou mais vendedores selecionados para o lote inicial são inválidos."
          );
        }
      }

      const baseBatchInsert: Record<string, unknown> = {
        organization_id: ctx.organizationId,
        user_id: ctx.userId,
        raw_material_id: createdMaterial.id,
        supplier_id: initial_batch.supplier_id ?? null,
        fornecedor: initial_batch.fornecedor?.trim() || null,
        codigo_lote: initial_batch.codigo_lote.trim(),
        nota_fiscal: initial_batch.nota_fiscal?.trim() || null,
        data_compra: initial_batch.data_compra,
        custo_total_pago: initial_batch.custo_total_pago,
        quantidade_inicial: initial_batch.quantidade_inicial,
        quantidade_atual: qtyAtual,
        largura_cm: initial_batch.largura_cm ?? null,
        comprimento_m: initial_batch.comprimento_m ?? null,
        status: qtyAtual > 0 ? "ativo" : "esgotado",
      };

      let batchRes = await admin.from("material_batches").insert({
        ...baseBatchInsert,
        target_store_keys: cleanStoreKeys,
        target_seller_ids: cleanSellerIds,
      });

      if (batchRes.error && isMissingColumnError(batchRes.error)) {
        if (cleanStoreKeys.length > 0 || cleanSellerIds.length > 0) {
          throw new Error(
            "Insumo criado, mas para direcionar o lote por Loja/Vendedor execute a migration 20261207150000 no SQL Editor do Supabase."
          );
        }
        batchRes = await admin.from("material_batches").insert(baseBatchInsert);
      }

      if (batchRes.error) {
        throw new Error(
          `Insumo criado, mas falhou ao registrar lote inicial: ${batchRes.error.message}`
        );
      }
    }

    return NextResponse.json({ success: true, material: createdMaterial });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao criar insumo.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = updateRawMaterialSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Dados inválidos." },
      { status: 400 }
    );
  }

  const { id, subcategoria, volume_padrao_ml, ...restUpdates } = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    let updateRes = await applyTenantFilter(
      admin
        .from("raw_materials")
        .update({
          ...restUpdates,
          ...(subcategoria !== undefined ? { subcategoria } : {}),
          ...(volume_padrao_ml !== undefined ? { volume_padrao_ml } : {}),
        })
        .eq("id", id)
        .select("*"),
      ctx
    ).single();

    if (updateRes.error && isMissingColumnError(updateRes.error)) {
      updateRes = await applyTenantFilter(
        admin.from("raw_materials").update(restUpdates).eq("id", id).select("*"),
        ctx
      ).single();
    }

    if (updateRes.error || !updateRes.data) {
      throw new Error(updateRes.error?.message || "Insumo não encontrado.");
    }

    return NextResponse.json({ success: true, material: updateRes.data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao atualizar insumo.";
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
    return NextResponse.json({ success: false, error: "ID obrigatório." }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const { error: delErr } = await applyTenantFilter(
      admin.from("raw_materials").delete().eq("id", id),
      ctx
    );

    if (delErr) {
      if (delErr.code === "23503") {
        await applyTenantFilter(
          admin.from("raw_materials").update({ ativo: false }).eq("id", id),
          ctx
        );
        return NextResponse.json({
          success: true,
          archivedInstead: true,
          message: "Insumo possui lotes/receitas históricas e foi inativado com segurança.",
        });
      }
      throw new Error(delErr.message);
    }

    return NextResponse.json({ success: true, archivedInstead: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao remover insumo.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
