"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  History,
  Loader2,
  Package,
  RotateCcw,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import type {
  BatchTraceabilityDetails,
  InsumosSellerOption,
  InsumosStoreOption,
} from "@/types/insumos";
import { formatBaseQuantity } from "@/lib/insumos/unit-conversions";
import { BatchScopeBadges } from "./BatchScopeSelector";

interface BatchTraceabilityDrawerProps {
  batchId: string | null;
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  onClose: () => void;
}

function formatBRL(v: number): string {
  return Number(v || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export function BatchTraceabilityDrawer({
  batchId,
  stores,
  sellers,
  onClose,
}: BatchTraceabilityDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [details, setDetails] = useState<BatchTraceabilityDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!batchId) {
      setDetails(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/insumos/batches/${batchId}/details`, { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || "Erro ao carregar rastreabilidade do lote.");
        }
        if (!cancelled) setDetails(json.details as BatchTraceabilityDetails);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Erro ao consultar lote.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [batchId]);

  if (!batchId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/40"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho escuro padrão Tiny/ERP */}
        <div className="bg-[#0F172A] text-white px-5 py-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-sky-400" />
            <div>
              <h3 className="text-sm font-bold tracking-tight">
                {details ? details.codigo_lote : "Rastreabilidade de Lote PEPS"}
              </h3>
              <p className="text-[11px] text-slate-400">
                {details
                  ? `${details.insumo_nome} • Compra em ${new Date(
                      `${details.data_compra}T12:00:00`
                    ).toLocaleDateString("pt-BR")}${
                      details.fornecedor ? ` • ${details.fornecedor}` : ""
                    }`
                  : "Consultando histórico de consumo e rentabilidade..."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
            aria-label="Fechar painel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-[#F4F6F8] text-xs">
          {loading && (
            <div className="bg-white border border-slate-200 rounded p-10 flex flex-col items-center justify-center gap-2 text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin text-sky-600" />
              <span>Calculando rendimento e lucro acumulado dos pedidos...</span>
            </div>
          )}

          {error && (
            <div className="p-3 rounded bg-rose-50 border border-rose-200 text-rose-700 font-medium">
              {error}
            </div>
          )}

          {!loading && details && (
            <>
              {/* Barra de Progresso Física do Lote */}
              <div className="bg-white border border-slate-200 rounded p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-1.5 pb-1 border-b border-slate-100">
                  <span className="text-[10px] font-bold text-slate-500 uppercase mr-1">
                    Escopo do Lote:
                  </span>
                  <BatchScopeBadges
                    targetStoreKeys={details.target_store_keys}
                    targetSellerIds={details.target_seller_ids}
                    stores={stores}
                    sellers={sellers}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Rendimento Físico da Bobina / Rolo / Lote
                    </span>
                    <div className="text-sm font-black text-slate-900 mt-0.5 font-mono">
                      Restante:{" "}
                      {formatBaseQuantity(details.quantidade_atual, details.unidade_base, {
                        larguraCm: details.largura_cm,
                      })}{" "}
                      <span className="text-xs font-semibold text-slate-500">
                        de{" "}
                        {formatBaseQuantity(details.quantidade_inicial, details.unidade_base, {
                          larguraCm: details.largura_cm,
                          compact: true,
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold border ${
                        details.remaining_pct <= 15
                          ? "bg-rose-50 text-rose-700 border-rose-200"
                          : details.remaining_pct <= 35
                          ? "bg-amber-50 text-amber-800 border-amber-200"
                          : "bg-emerald-50 text-emerald-700 border-emerald-200"
                      }`}
                    >
                      {details.consumed_pct.toFixed(1)}% consumido •{" "}
                      {details.remaining_pct.toFixed(1)}% livre
                    </span>
                  </div>
                </div>

                <div className="w-full h-3 bg-slate-100 rounded-xs overflow-hidden border border-slate-200">
                  <div
                    className={`h-full transition-all duration-300 ${
                      details.remaining_pct <= 15
                        ? "bg-rose-500"
                        : details.remaining_pct <= 35
                        ? "bg-amber-500"
                        : "bg-sky-600"
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, details.consumed_pct))}%` }}
                  />
                </div>
              </div>

              {/* 4 KPIs de Resultado Acumulado do Lote */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                <div className="bg-white border border-slate-200 rounded p-3">
                  <div className="flex items-center justify-between text-slate-500 text-[10px] font-bold uppercase">
                    <span>Pedidos Atendidos</span>
                    <Package className="w-3.5 h-3.5 text-sky-600" />
                  </div>
                  <div className="text-lg font-black font-mono text-slate-900 mt-1">
                    {details.orders_served_count}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {details.reversed_lines_count > 0
                      ? `${details.reversed_lines_count} estorno(s)`
                      : " Baixas auditadas"}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded p-3">
                  <div className="flex items-center justify-between text-slate-500 text-[10px] font-bold uppercase">
                    <span>Custo Consumido</span>
                    <Wallet className="w-3.5 h-3.5 text-amber-600" />
                  </div>
                  <div className="text-sm font-black font-mono text-slate-900 mt-1">
                    {formatBRL(details.accumulated_consumed_cost)}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    Pago: {formatBRL(details.custo_total_pago)}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded p-3">
                  <div className="flex items-center justify-between text-slate-500 text-[10px] font-bold uppercase">
                    <span>Venda Bruta Lote</span>
                    <TrendingUp className="w-3.5 h-3.5 text-sky-600" />
                  </div>
                  <div className="text-sm font-black font-mono text-slate-900 mt-1">
                    {formatBRL(details.orders_gross_revenue)}
                  </div>
                  <div className="text-[10px] text-slate-400">Pedidos atendidos</div>
                </div>

                <div className="bg-white border border-emerald-200 rounded p-3">
                  <div className="flex items-center justify-between text-emerald-800 text-[10px] font-bold uppercase">
                    <span>Lucro Líquido</span>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  </div>
                  <div
                    className={`text-sm font-black font-mono mt-1 ${
                      details.orders_net_profit >= 0 ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    {formatBRL(details.orders_net_profit)}
                  </div>
                  <div className="text-[10px] text-slate-500">Lucro limpo dos pedidos</div>
                </div>
              </div>

              {/* Histórico de Pedidos Atendidos pelo Lote */}
              <div className="bg-white border border-slate-200 rounded overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
                    <History className="w-3.5 h-3.5 text-slate-500" />
                    Pedidos Atendidos com este Lote ({details.history.length})
                  </span>
                </div>

                {details.history.length === 0 ? (
                  <div className="p-8 text-center text-slate-500">
                    Nenhuma venda consumiu este lote ainda. Assim que novos pedidos entrarem, eles aparecerão aqui.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px] tabular-nums">
                      <thead>
                        <tr className="bg-slate-900 text-slate-200 uppercase text-[9px] font-bold">
                          <th className="py-2 px-3">Pedido / Data</th>
                          <th className="py-2 px-3">Anúncio / SKU</th>
                          <th className="py-2 px-3 text-right">Consumo</th>
                          <th className="py-2 px-3 text-right">Custo Lote</th>
                          <th className="py-2 px-3 text-right">Lucro Pedido</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {details.history.map((h) => {
                          const isRev = h.status === "reversed";
                          return (
                            <tr
                              key={h.id}
                              className={isRev ? "bg-slate-50 text-slate-400" : "hover:bg-slate-50"}
                            >
                              <td className="py-2 px-3 font-mono whitespace-nowrap">
                                <div className="font-bold text-slate-800">
                                  #{h.order_code_display || h.external_order_id}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {new Date(h.order_date).toLocaleDateString("pt-BR")} •{" "}
                                  {h.order_store_name ||
                                    (h.platform === "shopee" ? "Shopee" : "ML")}
                                  {h.order_seller_name ? ` • ${h.order_seller_name}` : ""}
                                </div>
                              </td>
                              <td className="py-2 px-3 max-w-[210px]">
                                <div className="truncate font-medium text-slate-800" title={h.product_title}>
                                  {h.product_title}
                                </div>
                                <div className="text-[10px] font-mono text-slate-400">
                                  {h.external_listing_id}
                                  {h.sku ? ` • ${h.sku}` : ""} ({h.sale_quantity}x)
                                </div>
                              </td>
                              <td className="py-2 px-3 text-right font-mono whitespace-nowrap">
                                {formatBaseQuantity(
                                  h.quantidade_consumida,
                                  details.unidade_base,
                                  { compact: true }
                                )}
                                {isRev && (
                                  <div className="inline-flex items-center gap-0.5 text-[9px] text-amber-700 font-sans font-bold ml-1">
                                    <RotateCcw className="w-2.5 h-2.5" />
                                    {h.reversal_type === "scope_reallocation"
                                      ? "Realocado (Vendedor)"
                                      : "Estornado"}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-semibold text-slate-700 whitespace-nowrap">
                                {isRev ? (
                                  <span className="line-through">
                                    {formatBRL(h.custo_total_aplicado)}
                                  </span>
                                ) : (
                                  formatBRL(h.custo_total_aplicado)
                                )}
                              </td>
                              <td
                                className={`py-2 px-3 text-right font-mono font-bold whitespace-nowrap ${
                                  isRev
                                    ? "text-slate-400"
                                    : h.net_operational_profit >= 0
                                    ? "text-emerald-700"
                                    : "text-rose-700"
                                }`}
                              >
                                {isRev ? "—" : formatBRL(h.net_operational_profit)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
