"use client";

import React, { useEffect, useState } from "react";
import { Check, Loader2, SlidersHorizontal, X } from "lucide-react";
import type {
  InsumosSellerOption,
  InsumosStoreOption,
  InsumosSupplierOption,
  MaterialBatch,
  RawMaterial,
} from "@/types/insumos";
import { BatchScopeSelector } from "./BatchScopeSelector";
import {
  formatBaseQuantity,
  linearMetersToMm2,
  mm2ToLinearMeters,
} from "@/lib/insumos/unit-conversions";

interface BatchEditAdjustModalProps {
  open: boolean;
  batch: MaterialBatch | null;
  material: RawMaterial | null;
  suppliers: InsumosSupplierOption[];
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  onClose: () => void;
  onSaved: () => void;
}

export function BatchEditAdjustModal({
  open,
  batch,
  material,
  suppliers,
  stores,
  sellers,
  onClose,
  onSaved,
}: BatchEditAdjustModalProps) {
  const [mode, setMode] = useState<"adjust_balance" | "edit_purchase">("adjust_balance");
  const [adjustType, setAdjustType] = useState<"set_exact" | "subtract_loss">("subtract_loss");
  const [adjustValue, setAdjustValue] = useState("0");

  const [codigoLote, setCodigoLote] = useState("");
  const [dataCompra, setDataCompra] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [fornecedor, setFornecedor] = useState("");
  const [custoTotalPago, setCustoTotalPago] = useState("");
  const [qtdInicialFriendly, setQtdInicialFriendly] = useState("");
  const [targetStoreKeys, setTargetStoreKeys] = useState<string[]>([]);
  const [targetSellerIds, setTargetSellerIds] = useState<string[]>([]);
  const [notas, setNotas] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const widthCm = batch?.largura_cm ?? material?.largura_padrao_cm ?? 152;
  const isCoil = material?.unidade_base === "mm2";
  const isLinearM = material?.unidade_base === "cm";

  const friendlyUnitLabel = isCoil
    ? "metros lineares"
    : isLinearM
    ? "metros"
    : material?.unidade_base || "un";

  function baseToFriendly(baseVal: number): number {
    if (isCoil) return mm2ToLinearMeters(baseVal, widthCm);
    if (isLinearM) return Number((baseVal / 100).toFixed(3));
    return Number(baseVal.toFixed(3));
  }

  function friendlyToBase(friendlyVal: number): number {
    if (isCoil) return linearMetersToMm2(friendlyVal, widthCm);
    if (isLinearM) return friendlyVal * 100;
    return friendlyVal;
  }

  useEffect(() => {
    if (!open || !batch || !material) return;
    setError(null);
    setMode("adjust_balance");
    setAdjustType("subtract_loss");
    setAdjustValue("");

    setCodigoLote(batch.codigo_lote);
    setDataCompra(batch.data_compra);
    setSupplierId(batch.supplier_id || "");
    setFornecedor(batch.fornecedor || "");
    setCustoTotalPago(String(batch.custo_total_pago));
    setQtdInicialFriendly(String(baseToFriendly(batch.quantidade_inicial)));
    setTargetStoreKeys(batch.target_store_keys ?? []);
    setTargetSellerIds(batch.target_seller_ids ?? []);
    setNotas(batch.notas || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, batch, material]);

  if (!open || !batch || !material) return null;

  const parsedAdj = Math.max(0, Number.parseFloat(adjustValue.replace(",", ".")) || 0);
  const adjBase = friendlyToBase(parsedAdj);
  const previewNextBalanceBase =
    adjustType === "subtract_loss"
      ? Math.max(0, batch.quantidade_atual - adjBase)
      : Math.max(0, adjBase);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!batch || !material) return;
    setSaving(true);
    setError(null);

    try {
      let payload: Record<string, unknown>;

      if (mode === "adjust_balance") {
        payload = {
          id: batch.id,
          quantidade_atual: previewNextBalanceBase,
          status: previewNextBalanceBase > 0 ? "ativo" : "esgotado",
          notas: notas.trim() || null,
        };
      } else {
        const parsedCost = Number.parseFloat(custoTotalPago.replace(",", "."));
        const parsedInitFriendly = Number.parseFloat(qtdInicialFriendly.replace(",", "."));
        const nextInitBase = friendlyToBase(parsedInitFriendly);
        if (!Number.isFinite(parsedCost) || parsedCost < 0) {
          throw new Error("Informe um custo pago válido.");
        }
        if (!Number.isFinite(nextInitBase) || nextInitBase <= 0) {
          throw new Error("A quantidade inicial deve ser maior que zero.");
        }
        const chosenSup = suppliers.find((s) => s.id === supplierId);
        payload = {
          id: batch.id,
          codigo_lote: codigoLote.trim(),
          data_compra: dataCompra,
          supplier_id: supplierId || null,
          fornecedor: fornecedor.trim() || chosenSup?.trade_name || null,
          custo_total_pago: parsedCost,
          quantidade_inicial: nextInitBase,
          target_store_keys: targetStoreKeys,
          target_seller_ids: targetSellerIds,
          notas: notas.trim() || null,
        };
      }

      const res = await fetch("/api/insumos/batches", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao atualizar lote.");
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar alterações do lote.");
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
        className="w-full max-w-lg bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-xs font-bold">Ajustar Saldo / Editar Lote</h3>
              <p className="text-[10px] text-slate-400 font-mono">{batch.codigo_lote}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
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

          <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded">
            <button
              type="button"
              onClick={() => setMode("adjust_balance")}
              className={`py-1.5 rounded font-bold text-[11px] transition-colors ${
                mode === "adjust_balance"
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600"
              }`}
            >
              Baixa Perda / Inventário
            </button>
            <button
              type="button"
              onClick={() => setMode("edit_purchase")}
              className={`py-1.5 rounded font-bold text-[11px] transition-colors ${
                mode === "edit_purchase"
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600"
              }`}
            >
              Compra / Loja &amp; Vendedor
            </button>
          </div>

          {mode === "adjust_balance" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAdjustType("subtract_loss");
                    setAdjustValue("");
                  }}
                  className={`p-2 rounded border text-left ${
                    adjustType === "subtract_loss"
                      ? "border-amber-500 bg-amber-50/60 text-slate-900"
                      : "border-slate-200 text-slate-600"
                  }`}
                >
                  <div className="font-bold text-[11px]">Descontar Perda / Uso</div>
                  <div className="text-[10px] text-slate-500">Retalho, teste ou avaria</div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAdjustType("set_exact");
                    setAdjustValue(String(baseToFriendly(batch.quantidade_atual)));
                  }}
                  className={`p-2 rounded border text-left ${
                    adjustType === "set_exact"
                      ? "border-sky-600 bg-sky-50/60 text-slate-900"
                      : "border-slate-200 text-slate-600"
                  }`}
                >
                  <div className="font-bold text-[11px]">Definir Saldo Exato</div>
                  <div className="text-[10px] text-slate-500">Contagem na bancada</div>
                </button>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  {adjustType === "subtract_loss"
                    ? `Quantidade perdida/consumida (${friendlyUnitLabel})`
                    : `Novo saldo físico exato (${friendlyUnitLabel})`}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={adjustValue}
                  onChange={(e) => setAdjustValue(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono"
                />
              </div>

              <div className="p-2.5 rounded bg-slate-50 border border-slate-200 space-y-1 font-mono text-[11px]">
                <div className="flex justify-between text-slate-600">
                  <span>Saldo Atual:</span>
                  <strong>
                    {formatBaseQuantity(batch.quantidade_atual, material.unidade_base, {
                      larguraCm: widthCm,
                    })}
                  </strong>
                </div>
                <div className="flex justify-between text-slate-900 pt-1 border-t border-slate-200">
                  <span>Novo Saldo Após Ajuste:</span>
                  <strong className="text-sky-700">
                    {formatBaseQuantity(previewNextBalanceBase, material.unidade_base, {
                      larguraCm: widthCm,
                    })}
                  </strong>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                    Código do Lote *
                  </label>
                  <input
                    type="text"
                    required
                    value={codigoLote}
                    onChange={(e) => setCodigoLote(e.target.value)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                    Data Compra *
                  </label>
                  <input
                    type="date"
                    required
                    value={dataCompra}
                    onChange={(e) => setDataCompra(e.target.value)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                    Qtd Inicial ({friendlyUnitLabel}) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={qtdInicialFriendly}
                    onChange={(e) => setQtdInicialFriendly(e.target.value)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-emerald-800 mb-1">
                    Custo Total Pago (R$) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={custoTotalPago}
                    onChange={(e) => setCustoTotalPago(e.target.value)}
                    className="w-full px-2 py-1.5 border border-emerald-400 rounded text-xs font-mono font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                    Fornecedor
                  </label>
                  <select
                    value={supplierId}
                    onChange={(e) => setSupplierId(e.target.value)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs bg-white"
                  >
                    <option value="">Manual...</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.trade_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                    Nome Fornecedor
                  </label>
                  <input
                    type="text"
                    value={fornecedor}
                    onChange={(e) => setFornecedor(e.target.value)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs"
                  />
                </div>
              </div>

              <BatchScopeSelector
                compact
                stores={stores}
                sellers={sellers}
                selectedStoreKeys={targetStoreKeys}
                selectedSellerIds={targetSellerIds}
                onChangeStoreKeys={setTargetStoreKeys}
                onChangeSellerIds={setTargetSellerIds}
              />
            </div>
          )}

          <div>
            <label className="block text-[10px] font-semibold text-slate-600 mb-1">
              Observação / Motivo do Ajuste
            </label>
            <input
              type="text"
              placeholder="Ex: Perda de corte 30cm ou conferência de estoque..."
              value={notas}
              onChange={(e) => setNotas(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white font-semibold"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              Salvar Ajuste
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
