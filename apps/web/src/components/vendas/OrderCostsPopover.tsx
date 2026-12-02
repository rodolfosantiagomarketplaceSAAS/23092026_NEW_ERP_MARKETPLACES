"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertOctagon,
  Calculator,
  Check,
  CheckCircle2,
  Layers,
  Loader2,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import type { MlSaleOrder } from "@/types/ml-sales";
import type { SaleMaterialConsumption } from "@/types/insumos";
import { formatBRL } from "./formatters";
import { isCancelledOrReturned, roundCurrency } from "@/lib/mercadolivre/sales-analytics";
import { formatBaseQuantity } from "@/lib/insumos/unit-conversions";

interface OrderCostsPopoverProps {
  order: MlSaleOrder;
  onClose: () => void;
  onSaved: () => void;
}

export function OrderCostsPopover({ order, onClose, onSaved }: OrderCostsPopoverProps) {
  const [taxPct, setTaxPct] = useState<string>(String(order.tax_pct ?? 4));
  const [costMaterial, setCostMaterial] = useState<string>(String(order.cost_material ?? 0));
  const [costPackaging, setCostPackaging] = useState<string>(String(order.cost_packaging ?? 0));
  const [costLogistics, setCostLogistics] = useState<string>(String(order.cost_logistics ?? 0));
  const [costPrinting, setCostPrinting] = useState<string>(String(order.cost_printing ?? 0));
  const [costAccessoriesKit, setCostAccessoriesKit] = useState<string>(
    String(order.cost_accessories_kit ?? 0)
  );
  const [saveAsMlbTemplate, setSaveAsMlbTemplate] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Rastreabilidade de Insumos & Lotes PEPS desta venda
  const [consumptionsLoading, setConsumptionsLoading] = useState<boolean>(true);
  const [bomSchemaReady, setBomSchemaReady] = useState<boolean>(false);
  const [consumptions, setConsumptions] = useState<SaleMaterialConsumption[]>([]);
  const [restockBusyId, setRestockBusyId] = useState<string | null>(null);
  const [applyingBom, setApplyingBom] = useState<boolean>(false);

  const platform = order.platform === "shopee" ? "shopee" : "mercadolivre";
  const extOrderRef = order.external_order_code || String(order.ml_order_id);

  const loadOrderConsumptions = useCallback(async () => {
    setConsumptionsLoading(true);
    try {
      const res = await fetch(
        `/api/insumos/consumptions?platform=${platform}&externalOrderId=${encodeURIComponent(
          extOrderRef
        )}&orderTableId=${encodeURIComponent(order.id)}`,
        { cache: "no-store" }
      );
      const json = await res.json();
      if (res.ok && json.success) {
        setBomSchemaReady(Boolean(json.schemaReady));
        setConsumptions((json.consumptions ?? []) as SaleMaterialConsumption[]);
      }
    } catch {
      // Silencioso para nunca impactar a edição manual de custos
    } finally {
      setConsumptionsLoading(false);
    }
  }, [platform, extOrderRef, order.id]);

  useEffect(() => {
    loadOrderConsumptions();
  }, [loadOrderConsumptions]);

  const parsedTaxPct = Number.parseFloat(taxPct.replace(",", ".")) || 0;
  const parsedMaterial = Number.parseFloat(costMaterial.replace(",", ".")) || 0;
  const parsedPackaging = Number.parseFloat(costPackaging.replace(",", ".")) || 0;
  const parsedLogistics = Number.parseFloat(costLogistics.replace(",", ".")) || 0;
  const parsedPrinting = Number.parseFloat(costPrinting.replace(",", ".")) || 0;
  const parsedKit = Number.parseFloat(costAccessoriesKit.replace(",", ".")) || 0;

  const cancelled = isCancelledOrReturned(order.status);
  const isPostShipmentReturn = cancelled && Boolean(order.shipped_at);

  const previewTaxAmount = cancelled
    ? 0
    : roundCurrency(order.gross_sale_amount * (parsedTaxPct / 100));
  const previewOpTotal = roundCurrency(
    parsedMaterial + parsedPackaging + parsedLogistics + parsedPrinting + parsedKit
  );
  const previewCleanProfit = cancelled
    ? 0
    : roundCurrency(order.seller_transfer_profit - previewTaxAmount - previewOpTotal);

  async function handleRestockSingleConsumption(consumptionId: string) {
    setRestockBusyId(consumptionId);
    setError(null);
    try {
      const res = await fetch("/api/insumos/consumptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "restock",
          consumption_id: consumptionId,
          reason: "Reaproveitamento físico confirmado após devolução pós-envio",
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao devolver insumo ao lote.");
      }
      await loadOrderConsumptions();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao reaproveitar insumo.");
    } finally {
      setRestockBusyId(null);
    }
  }

  async function handleApplyBomNow() {
    setApplyingBom(true);
    setError(null);
    try {
      const res = await fetch("/api/insumos/consumptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "process_order",
          platform,
          order_id: order.id,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Falha ao aplicar Ficha Técnica na venda.");
      }
      if (json.result?.action === "no_recipe") {
        setError(
          `Nenhuma Ficha Técnica encontrada para ${order.mlb_id}${
            order.sku ? ` / SKU ${order.sku}` : ""
          }. Configure-a no menu Insumos, Lotes & BOM.`
        );
      } else {
        if (typeof json.result?.cost_material === "number") {
          setCostMaterial(String(json.result.cost_material));
        }
        if (typeof json.result?.cost_packaging === "number") {
          setCostPackaging(String(json.result.cost_packaging));
        }
        if (typeof json.result?.cost_accessories_kit === "number") {
          setCostAccessoriesKit(String(json.result.cost_accessories_kit));
        }
        await loadOrderConsumptions();
        onSaved();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao processar Ficha Técnica.");
    } finally {
      setApplyingBom(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const res = await fetch(`/api/ml/sales/${order.id}/costs`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tax_pct: parsedTaxPct,
          cost_material: parsedMaterial,
          cost_packaging: parsedPackaging,
          cost_logistics: parsedLogistics,
          cost_printing: parsedPrinting,
          cost_accessories_kit: parsedKit,
          saveAsMlbTemplate,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Falha ao salvar custos do pedido.");
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar custos.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-xs font-bold tracking-tight">
                Custos Operacionais, Lotes PEPS &amp; Imposto do Pedido
              </h3>
              <p className="text-[10px] text-slate-400 font-mono">
                #{extOrderRef} · {order.mlb_id} ({order.quantity}x)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
            aria-label="Fechar edição de custos"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5 text-xs overflow-y-auto">
          {error && (
            <div className="p-2 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px]">
              {error}
            </div>
          )}

          {/* Bloco Aditivo: Detalhamento de Insumos e Lotes PEPS Consumidos nesta Venda */}
          {bomSchemaReady && (
            <div className="rounded border border-slate-200 bg-slate-50/70 overflow-hidden">
              <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800">
                  <Layers className="w-3.5 h-3.5 text-sky-600" />
                  Insumos &amp; Lotes PEPS Consumidos
                </span>
                {!consumptionsLoading && consumptions.length === 0 && !cancelled && (
                  <button
                    type="button"
                    disabled={applyingBom}
                    onClick={handleApplyBomNow}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-[10px] font-semibold"
                    title="Executa a Ficha Técnica e baixa PEPS para esta venda agora"
                  >
                    {applyingBom ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <Play className="w-2.5 h-2.5" />
                    )}
                    Aplicar BOM PEPS
                  </button>
                )}
              </div>

              {consumptionsLoading ? (
                <div className="p-3 flex items-center gap-2 text-[11px] text-slate-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
                  Consultando rastreio de lotes desta venda...
                </div>
              ) : consumptions.length === 0 ? (
                <div className="p-2.5 text-[11px] text-slate-500">
                  Nenhum abate PEPS registrado para este pedido.
                </div>
              ) : (
                <div className="divide-y divide-slate-200/70">
                  {isPostShipmentReturn && (
                    <div className="px-3 py-1.5 bg-amber-50 text-amber-900 text-[10px] font-medium">
                      Pedido cancelado/devolvido <strong>após o envio</strong>: o saldo físico permaneceu baixado como perda. Caso algum item tenha retornado intacto (ex: espátula/caixa), clique em <strong>Reaproveitar</strong>.
                    </div>
                  )}

                  {consumptions.map((c) => {
                    const isRev = c.status === "reversed";
                    return (
                      <div
                        key={c.id}
                        className={`px-3 py-2 flex items-center justify-between gap-2 text-[11px] tabular-nums ${
                          isRev ? "bg-slate-50 text-slate-400" : "bg-white"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 truncate">
                            {c.insumo_nome_snapshot}{" "}
                            <span className="font-mono text-[10px] text-slate-500">
                              ({formatBaseQuantity(c.quantidade_consumida, c.unidade_base_snapshot, { compact: true })})
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-500">
                            <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-slate-700 font-semibold">
                              {c.codigo_lote_snapshot}
                            </span>
                            {c.fornecedor_snapshot && <span>• {c.fornecedor_snapshot}</span>}
                            {c.is_deficit && !isRev && (
                              <span className="inline-flex items-center gap-0.5 text-rose-700 font-sans font-bold">
                                <AlertOctagon className="w-2.5 h-2.5" />
                                Ruptura
                              </span>
                            )}
                            {isRev && (
                              <span className="inline-flex items-center gap-0.5 text-emerald-700 font-sans font-bold">
                                <CheckCircle2 className="w-2.5 h-2.5" />
                                {c.reversal_type === "auto_pre_shipment"
                                  ? "Estornado Auto (Pré-Envio)"
                                  : "Reaproveitado no Lote"}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`font-mono font-bold ${
                              isRev ? "line-through text-slate-400" : "text-slate-900"
                            }`}
                          >
                            {formatBRL(c.custo_total_aplicado)}
                          </span>

                          {isPostShipmentReturn && !isRev && c.batch_id && (
                            <button
                              type="button"
                              disabled={restockBusyId === c.id}
                              onClick={() => handleRestockSingleConsumption(c.id)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[10px] font-semibold"
                              title="Devolver esta quantidade de volta ao lote original"
                            >
                              {restockBusyId === c.id ? (
                                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                              ) : (
                                <RotateCcw className="w-2.5 h-2.5" />
                              )}
                              Reaproveitar
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Material / Produto (R$)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={costMaterial}
                onChange={(e) => setCostMaterial(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Embalagem / Caixa (R$)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={costPackaging}
                onChange={(e) => setCostPackaging(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Logística / Gasolina (R$)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={costLogistics}
                onChange={(e) => setCostLogistics(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Impressão / Etiqueta (R$)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={costPrinting}
                onChange={(e) => setCostPrinting(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Kit de Acessórios (R$)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={costAccessoriesKit}
                onChange={(e) => setCostAccessoriesKit(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Alíquota Imposto (%)
              </label>
              <div className="relative">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={taxPct}
                  onChange={(e) => setTaxPct(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
                />
                <span className="absolute right-2.5 top-1.5 text-[10px] text-slate-400 font-mono">
                  ={formatBRL(previewTaxAmount)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded bg-slate-50 border border-slate-200 p-2.5 space-y-1 text-[11px] tabular-nums">
            <div className="flex justify-between text-slate-600">
              <span>Base Repasse Vendedor (Pós-ML):</span>
              <span className="font-mono font-semibold text-slate-900">
                {formatBRL(order.seller_transfer_profit)}
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>(-) Imposto ({parsedTaxPct.toFixed(1)}%) + Custos Operacionais:</span>
              <span className="font-mono font-semibold text-rose-600">
                -{formatBRL(previewTaxAmount + previewOpTotal)}
              </span>
            </div>
            <div className="flex justify-between pt-1.5 border-t border-slate-200 font-bold">
              <span className="text-slate-800">(=) Lucro Limpo Simulado:</span>
              <span
                className={`font-mono ${
                  previewCleanProfit >= 0 ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {formatBRL(previewCleanProfit)}
              </span>
            </div>
          </div>

          <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={saveAsMlbTemplate}
              onChange={(e) => setSaveAsMlbTemplate(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
            />
            <span className="text-[11px] text-slate-600 leading-snug">
              Salvar estes valores como <strong>custo padrão automático</strong> para futuras vendas
              do anúncio <span className="font-mono font-semibold text-slate-800">{order.mlb_id}</span>
            </span>
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold transition-colors"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              Salvar Custos
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
