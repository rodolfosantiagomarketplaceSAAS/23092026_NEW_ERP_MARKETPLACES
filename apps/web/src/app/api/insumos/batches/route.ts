import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { applyTenantFilter, isMissingColumnError } from "@/lib/mercadolivre/tenant-scope";
import {
  createMaterialBatchSchema,
  updateMaterialBatchSchema,
} from "@/lib/validators/insumos";

export const dynamic = "force-dynamic";

const TARGETING_MIGRATION_HINT =
  "Execute a migration 20261207150000_add_store_and_seller_targeting_to_material_batches.sql no SQL Editor do Supabase para habilitar o direcionamento de lotes por Loja e Vendedor.";

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = createMaterialBatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Dados do lote inválidos." },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    // Valida que o insumo pertence ao tenant atual
    const { data: mat, error: matErr } = await applyTenantFilter(
      admin.from("raw_materials").select("id").eq("id", d.raw_material_id),
      ctx
    ).single();

    if (matErr || !mat) {
      return NextResponse.json(
        { success: false, error: "Insumo não encontrado nesta conta." },
        { status: 404 }
      );
    }

    const qtyAtual =
      d.quantidade_atual !== undefined ? d.quantidade_atual : d.quantidade_inicial;

    const cleanStoreKeys = Array.from(
      new Set((d.target_store_keys ?? []).map((s) => s.trim()).filter(Boolean))
    );
    const cleanSellerIds = Array.from(
      new Set((d.target_seller_ids ?? []).map((s) => s.trim()).filter(Boolean))
    );

    if (cleanSellerIds.length > 0) {
      const { data: validSellers, error: selErr } = await applyTenantFilter(
        admin.from("sellers").select("id").in("id", cleanSellerIds),
        ctx
      );
      if (selErr || (validSellers?.length ?? 0) !== cleanSellerIds.length) {
        return NextResponse.json(
          { success: false, error: "Um ou mais vendedores selecionados não pertencem a esta empresa." },
          { status: 400 }
        );
      }
    }

    const baseInsert: Record<string, unknown> = {
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      raw_material_id: d.raw_material_id,
      supplier_id: d.supplier_id ?? null,
      fornecedor: d.fornecedor?.trim() || null,
      codigo_lote: d.codigo_lote.trim(),
      nota_fiscal: d.nota_fiscal?.trim() || null,
      data_compra: d.data_compra,
      custo_total_pago: d.custo_total_pago,
      quantidade_inicial: d.quantidade_inicial,
      quantidade_atual: qtyAtual,
      largura_cm: d.largura_cm ?? null,
      comprimento_m: d.comprimento_m ?? null,
      status: qtyAtual > 0 ? "ativo" : "esgotado",
      esgotado_em: qtyAtual <= 0 ? new Date().toISOString() : null,
      notas: d.notas?.trim() || null,
    };

    let insertRes = await admin
      .from("material_batches")
      .insert({
        ...baseInsert,
        target_store_keys: cleanStoreKeys,
        target_seller_ids: cleanSellerIds,
      })
      .select("*")
      .single();

    if (insertRes.error && isMissingColumnError(insertRes.error)) {
      if (cleanStoreKeys.length > 0 || cleanSellerIds.length > 0) {
        return NextResponse.json(
          { success: false, error: TARGETING_MIGRATION_HINT },
          { status: 409 }
        );
      }
      insertRes = await admin
        .from("material_batches")
        .insert(baseInsert)
        .select("*")
        .single();
    }

    if (insertRes.error || !insertRes.data) {
      throw new Error(insertRes.error?.message || "Erro ao registrar compra/lote.");
    }

    return NextResponse.json({ success: true, batch: insertRes.data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao criar lote.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = updateMaterialBatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Dados inválidos." },
      { status: 400 }
    );
  }

  const { id, ...updates } = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    const { target_store_keys, target_seller_ids, ...restUpdates } = updates;
    const basePayload: Record<string, unknown> = { ...restUpdates };
    if (updates.quantidade_atual !== undefined && updates.status === undefined) {
      basePayload.status = updates.quantidade_atual > 0 ? "ativo" : "esgotado";
      basePayload.esgotado_em =
        updates.quantidade_atual <= 0 ? new Date().toISOString() : null;
    }

    const cleanStoreKeys =
      target_store_keys !== undefined
        ? Array.from(new Set(target_store_keys.map((s) => s.trim()).filter(Boolean)))
        : undefined;
    const cleanSellerIds =
      target_seller_ids !== undefined
        ? Array.from(new Set(target_seller_ids.map((s) => s.trim()).filter(Boolean)))
        : undefined;

    if (cleanSellerIds && cleanSellerIds.length > 0) {
      const { data: validSellers, error: selErr } = await applyTenantFilter(
        admin.from("sellers").select("id").in("id", cleanSellerIds),
        ctx
      );
      if (selErr || (validSellers?.length ?? 0) !== cleanSellerIds.length) {
        return NextResponse.json(
          { success: false, error: "Um ou mais vendedores selecionados não pertencem a esta empresa." },
          { status: 400 }
        );
      }
    }

    const payload: Record<string, unknown> = {
      ...basePayload,
      ...(cleanStoreKeys !== undefined ? { target_store_keys: cleanStoreKeys } : {}),
      ...(cleanSellerIds !== undefined ? { target_seller_ids: cleanSellerIds } : {}),
    };

    let updateRes = await applyTenantFilter(
      admin.from("material_batches").update(payload).eq("id", id).select("*"),
      ctx
    ).single();

    if (updateRes.error && isMissingColumnError(updateRes.error)) {
      if ((cleanStoreKeys?.length ?? 0) > 0 || (cleanSellerIds?.length ?? 0) > 0) {
        return NextResponse.json(
          { success: false, error: TARGETING_MIGRATION_HINT },
          { status: 409 }
        );
      }
      updateRes = await applyTenantFilter(
        admin.from("material_batches").update(basePayload).eq("id", id).select("*"),
        ctx
      ).single();
    }

    if (updateRes.error || !updateRes.data) {
      throw new Error(updateRes.error?.message || "Lote não encontrado.");
    }

    return NextResponse.json({ success: true, batch: updateRes.data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao atualizar lote.";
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
    return NextResponse.json({ success: false, error: "ID do lote obrigatório." }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const { error } = await applyTenantFilter(
      admin.from("material_batches").delete().eq("id", id),
      ctx
    );

    if (error) {
      if (error.code === "23503") {
        await applyTenantFilter(
          admin.from("material_batches").update({ status: "arquivado" }).eq("id", id),
          ctx
        );
        return NextResponse.json({
          success: true,
          archivedInstead: true,
          message: "Este lote já atendeu pedidos e foi arquivado para preservar o histórico PEPS.",
        });
      }
      throw new Error(error.message);
    }

    return NextResponse.json({ success: true, archivedInstead: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao remover lote.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
