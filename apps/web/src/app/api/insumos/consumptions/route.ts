import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { applyTenantFilter, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import { consumptionActionSchema } from "@/lib/validators/insumos";
import type { SaleMaterialConsumption } from "@/types/insumos";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const platform = request.nextUrl.searchParams.get("platform") || "mercadolivre";
  const externalOrderId = (request.nextUrl.searchParams.get("externalOrderId") || "").trim();
  const orderTableId = (request.nextUrl.searchParams.get("orderTableId") || "").trim();

  if (!externalOrderId && !orderTableId) {
    return NextResponse.json(
      { success: false, error: "Informe externalOrderId ou orderTableId." },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();

  try {
    let query = applyTenantFilter(
      admin
        .from("sale_material_consumptions")
        .select("*")
        .eq("platform", platform)
        .order("created_at", { ascending: true }),
      ctx
    );

    if (orderTableId) {
      query = query.or(`order_table_id.eq.${orderTableId},external_order_id.eq.${externalOrderId}`);
    } else {
      query = query.eq("external_order_id", externalOrderId);
    }

    const { data, error } = await query;

    if (isMissingTableError(error)) {
      return NextResponse.json({
        success: true,
        schemaReady: false,
        consumptions: [],
      });
    }
    if (error) throw new Error(error.message);

    const consumptions = ((data ?? []) as Array<Record<string, unknown>>).map(
      (c): SaleMaterialConsumption => ({
        id: String(c.id),
        organization_id: (c.organization_id as string | null) ?? null,
        user_id: (c.user_id as string | null) ?? null,
        platform: (c.platform as "mercadolivre" | "shopee") || "mercadolivre",
        order_table_id: (c.order_table_id as string | null) ?? null,
        external_order_id: String(c.external_order_id),
        order_code_display: (c.order_code_display as string | null) ?? null,
        order_date: String(c.order_date),
        external_listing_id: String(c.external_listing_id),
        sku: (c.sku as string | null) ?? null,
        sale_quantity: Number(c.sale_quantity || 1),
        recipe_id: (c.recipe_id as string | null) ?? null,
        recipe_item_id: (c.recipe_item_id as string | null) ?? null,
        raw_material_id: String(c.raw_material_id),
        batch_id: (c.batch_id as string | null) ?? null,
        is_deficit: Boolean(c.is_deficit),
        codigo_lote_snapshot: String(c.codigo_lote_snapshot),
        fornecedor_snapshot: (c.fornecedor_snapshot as string | null) ?? null,
        insumo_nome_snapshot: String(c.insumo_nome_snapshot),
        unidade_base_snapshot:
          c.unidade_base_snapshot as SaleMaterialConsumption["unidade_base_snapshot"],
        cost_bucket: (c.cost_bucket as SaleMaterialConsumption["cost_bucket"]) || "material",
        quantidade_consumida: Number(c.quantidade_consumida || 0),
        custo_unitario_aplicado: Number(c.custo_unitario_aplicado || 0),
        custo_total_aplicado: Number(c.custo_total_aplicado || 0),
        status: (c.status as "consumed" | "reversed") || "consumed",
        reversed_at: (c.reversed_at as string | null) ?? null,
        reversal_type: (c.reversal_type as SaleMaterialConsumption["reversal_type"]) ?? null,
        reversal_reason: (c.reversal_reason as string | null) ?? null,
        created_at: String(c.created_at),
      })
    );

    return NextResponse.json({
      success: true,
      schemaReady: true,
      consumptions,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao buscar consumo de insumos da venda.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = consumptionActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Ação inválida." },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();

  try {
    if (parsed.data.action === "apply_period") {
      const { data, error } = await admin.rpc("fn_process_period_sales_bom_fifo", {
        p_organization_id: ctx.organizationId ?? null,
        p_user_id: ctx.userId,
        p_from_date: parsed.data.date_from,
        p_to_date: parsed.data.date_to,
      });

      if (error) {
        if (error.message.includes("fn_process_period_sales_bom_fifo")) {
          throw new Error(
            "Execute a migration complementar 20261202120000 no SQL Editor do Supabase para habilitar o reprocessamento em lote por período."
          );
        }
        throw new Error(error.message);
      }

      return NextResponse.json({ success: true, result: data });
    }

    if (parsed.data.action === "restock") {
      const { data, error } = await admin.rpc("fn_restock_post_shipment_consumption", {
        p_consumption_id: parsed.data.consumption_id,
        p_organization_id: ctx.organizationId ?? null,
        p_user_id: ctx.userId,
        p_reason:
          parsed.data.reason || "Reaproveitamento físico confirmado no detalhe da venda",
      });

      if (error) throw new Error(error.message);
      return NextResponse.json({ success: true, result: data });
    }

    const { platform, order_id } = parsed.data;

    if (platform === "mercadolivre") {
      const { data: order, error: ordErr } = await applyTenantFilter(
        admin.from("ml_sales_orders").select("*").eq("id", order_id),
        ctx
      ).single();

      if (ordErr || !order) {
        return NextResponse.json({ success: false, error: "Pedido ML não encontrado." }, { status: 404 });
      }

      const baseMlParams = {
        p_organization_id: ctx.organizationId ?? null,
        p_user_id: ctx.userId,
        p_platform: "mercadolivre",
        p_order_table_id: order.id,
        p_external_order_id: String(order.ml_order_id),
        p_order_code_display: String(order.ml_order_id),
        p_order_date: order.order_date,
        p_status: order.status,
        p_shipped_at: order.shipped_at,
        p_external_listing_id: order.mlb_id,
        p_variation_id: "",
        p_sku: order.sku ?? "",
        p_quantity: order.quantity,
        p_costs_manually_edited: false,
        p_force_retroactive: true,
      };

      const mlStoreKey =
        order.ml_seller_id && String(order.ml_seller_id).trim().length > 0
          ? `mercadolivre:${String(order.ml_seller_id).trim()}`
          : "";

      let { data: rpcRes, error: rpcErr } = await admin.rpc("fn_process_sale_bom_fifo", {
        ...baseMlParams,
        p_store_key: mlStoreKey,
        p_assigned_seller_id: order.assigned_seller_id ?? null,
        p_reallocate_on_scope_change: true,
      });

      if (rpcErr && rpcErr.message.includes("fn_process_sale_bom_fifo")) {
        ({ data: rpcRes, error: rpcErr } = await admin.rpc(
          "fn_process_sale_bom_fifo",
          baseMlParams
        ));
      }

      if (rpcErr) throw new Error(rpcErr.message);
      return NextResponse.json({ success: true, result: rpcRes });
    }

    const { data: shOrder, error: shErr } = await applyTenantFilter(
      admin.from("shopee_sales_orders").select("*").eq("id", order_id),
      ctx
    ).single();

    if (shErr || !shOrder) {
      return NextResponse.json(
        { success: false, error: "Pedido Shopee não encontrado." },
        { status: 404 }
      );
    }

    const baseShopeeParams = {
      p_organization_id: ctx.organizationId ?? null,
      p_user_id: ctx.userId,
      p_platform: "shopee",
      p_order_table_id: shOrder.id,
      p_external_order_id: String(shOrder.order_line_key),
      p_order_code_display: String(shOrder.order_sn),
      p_order_date: shOrder.order_date,
      p_status: shOrder.status,
      p_shipped_at: shOrder.shipped_at,
      p_external_listing_id: String(shOrder.item_id),
      p_variation_id: String(shOrder.model_id || ""),
      p_sku: shOrder.sku ?? "",
      p_quantity: shOrder.quantity,
      p_costs_manually_edited: false,
      p_force_retroactive: true,
    };

    const shopeeStoreKey =
      shOrder.shop_id && String(shOrder.shop_id).trim().length > 0
        ? `shopee:${String(shOrder.shop_id).trim()}`
        : "";

    let { data: shRpcRes, error: shRpcErr } = await admin.rpc("fn_process_sale_bom_fifo", {
      ...baseShopeeParams,
      p_store_key: shopeeStoreKey,
      p_assigned_seller_id: shOrder.assigned_seller_id ?? null,
      p_reallocate_on_scope_change: true,
    });

    if (shRpcErr && shRpcErr.message.includes("fn_process_sale_bom_fifo")) {
      ({ data: shRpcRes, error: shRpcErr } = await admin.rpc(
        "fn_process_sale_bom_fifo",
        baseShopeeParams
      ));
    }

    if (shRpcErr) throw new Error(shRpcErr.message);
    return NextResponse.json({ success: true, result: shRpcRes });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao processar consumo PEPS da venda.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
