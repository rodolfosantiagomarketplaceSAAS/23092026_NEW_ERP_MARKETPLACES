"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Calculator, Check, Loader2, PackagePlus, X } from "lucide-react";
import type { InsumosSupplierOption, RawMaterial } from "@/types/insumos";
import {
  calculateBatchYieldUnits,
  calculateCoilAreaMm2,
  calculateRecipeItemBaseQuantity,
  formatBaseQuantity,
  formatCommercialUnitCost,
} from "@/lib/insumos/unit-conversions";

interface MaterialBatchPurchaseModalProps {
  open: boolean;
  materials: RawMaterial[];
  preselectedMaterial: RawMaterial | null;
  suppliers: InsumosSupplierOption[];
  onClose: () => void;
  onSaved: () => void;
}

export function MaterialBatchPurchaseModal({
  open,
  materials,
  preselectedMaterial,
  suppliers,
  onClose,
  onSaved,
}: MaterialBatchPurchaseModalProps) {
  const activeMaterials = useMemo(
    () => materials.filter((m) => m.ativo),
    [materials]
  );

  const [materialId, setMaterialId] = useState("");
  const [codigoLote, setCodigoLote] = useState("");
  const [dataCompra, setDataCompra] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [supplierId, setSupplierId] = useState("");
  const [fornecedorNome, setFornecedorNome] = useState("");
  const [notaFiscal, setNotaFiscal] = useState("");
  const [custoTotalPago, setCustoTotalPago] = useState("");

  // Entradas intuitivas da Calculadora de Rendimento
  const [larguraCm, setLarguraCm] = useState("152");
  const [comprimentoM, setComprimentoM] = useState("15");
  const [qtdRolosOuPacotes, setQtdRolosOuPacotes] = useState("1");
  const [pesoPorRoloG, setPesoPorRoloG] = useState("1000");
  const [qtdDiretaUnOuCm, setQtdDiretaUnOuCm] = useState("100");

  // Simulador rápido de quantos cortes/peças este lote vai render
  const [simCutWidthCm, setSimCutWidthCm] = useState("20");
  const [simCutLengthCm, setSimCutLengthCm] = useState("100");
  const [simFilamentGrams, setSimFilamentGrams] = useState("80");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedMaterial = useMemo(
    () => activeMaterials.find((m) => m.id === materialId) ?? null,
    [activeMaterials, materialId]
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    const target = preselectedMaterial ?? activeMaterials[0] ?? null;
    if (target) {
      applyMaterialDefaults(target);
    }
  }, [open, preselectedMaterial, activeMaterials]);

  function applyMaterialDefaults(mat: RawMaterial) {
    setMaterialId(mat.id);
    const nextNum = (mat.batches?.length ?? 0) + 1;
    const prefix =
      mat.categoria === "bobina_area"
        ? "Bobina"
        : mat.categoria === "filamento_peso"
        ? "Rolo"
        : "Lote";
    setCodigoLote(`${prefix} ${mat.nome.split(" ").slice(0, 2).join(" ")} #${String(nextNum).padStart(2, "0")}`);
    setLarguraCm(String(mat.largura_padrao_cm ?? 152));
    setComprimentoM(String(mat.comprimento_padrao_m ?? 15));
    setQtdRolosOuPacotes("1");
    setPesoPorRoloG(String(mat.peso_padrao_g ?? 1000));
    setQtdDiretaUnOuCm(mat.unidade_base === "cm" ? "5000" : "100");
    setCustoTotalPago("");
    setNotaFiscal("");
  }

  if (!open) return null;

  const parsedCusto = Math.max(0, Number.parseFloat(custoTotalPago.replace(",", ".")) || 0);
  const parsedLargura = Math.max(0, Number.parseFloat(larguraCm.replace(",", ".")) || 0);
  const parsedComprM = Math.max(0, Number.parseFloat(comprimentoM.replace(",", ".")) || 0);
  const parsedMulti = Math.max(1, Number.parseFloat(qtdRolosOuPacotes.replace(",", ".")) || 1);
  const parsedPesoRolo = Math.max(0, Number.parseFloat(pesoPorRoloG.replace(",", ".")) || 0);
  const parsedDireta = Math.max(0, Number.parseFloat(qtdDiretaUnOuCm.replace(",", ".")) || 0);

  let calculatedBaseQty = 0;
  if (selectedMaterial) {
    if (selectedMaterial.categoria === "bobina_area") {
      calculatedBaseQty = calculateCoilAreaMm2(parsedLargura, parsedComprM * parsedMulti);
    } else if (selectedMaterial.categoria === "filamento_peso") {
      calculatedBaseQty = parsedPesoRolo * parsedMulti;
    } else {
      calculatedBaseQty = parsedDireta;
    }
  }

  const unitCostBase = calculatedBaseQty > 0 ? parsedCusto / calculatedBaseQty : 0;

  // Simulador automático de rendimento
  let simPieceBaseQty = 0;
  let simLabel = "";
  if (selectedMaterial?.categoria === "bobina_area") {
    const sw = Number.parseFloat(simCutWidthCm.replace(",", ".")) || 20;
    const sl = Number.parseFloat(simCutLengthCm.replace(",", ".")) || 100;
    simPieceBaseQty = calculateRecipeItemBaseQuantity({
      unidadeBase: "mm2",
      modoMedida: "corte_retangular",
      larguraCm: sw,
      comprimentoCm: sl,
    });
    simLabel = `cortes de ${sw}cm × ${sl}cm`;
  } else if (selectedMaterial?.categoria === "filamento_peso") {
    const sg = Number.parseFloat(simFilamentGrams.replace(",", ".")) || 80;
    simPieceBaseQty = sg;
    simLabel = `peças de ${sg}g`;
  } else if (selectedMaterial) {
    simPieceBaseQty = selectedMaterial.unidade_base === "cm" ? 50 : 1;
    simLabel = selectedMaterial.unidade_base === "cm" ? "envios de 50cm" : "pedidos unitários";
  }

  const estimatedYieldUnits = calculateBatchYieldUnits(calculatedBaseQty, simPieceBaseQty);
  const costPerSimUnit = simPieceBaseQty * unitCostBase;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMaterial) return;
    setSaving(true);
    setError(null);

    try {
      if (calculatedBaseQty <= 0) {
        throw new Error("A quantidade inicial calculada deve ser maior que zero.");
      }
      const chosenSup = suppliers.find((s) => s.id === supplierId);

      const res = await fetch("/api/insumos/batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          raw_material_id: selectedMaterial.id,
          codigo_lote: codigoLote.trim(),
          data_compra: dataCompra,
          supplier_id: supplierId || null,
          fornecedor: fornecedorNome.trim() || chosenSup?.trade_name || null,
          nota_fiscal: notaFiscal.trim() || null,
          custo_total_pago: parsedCusto,
          quantidade_inicial: calculatedBaseQty,
          quantidade_atual: calculatedBaseQty,
          largura_cm:
            selectedMaterial.categoria === "bobina_area" ? parsedLargura : null,
          comprimento_m:
            selectedMaterial.categoria === "bobina_area"
              ? parsedComprM * parsedMulti
              : null,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao registrar lote.");
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar compra.");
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
        className="w-full max-w-xl bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <PackagePlus className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-xs font-bold tracking-tight">
                Nova Compra / Entrada de Lote (Fila PEPS)
              </h3>
              <p className="text-[10px] text-slate-400">
                Calculadora automática de custo real e rendimento físico por lote
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
            aria-label="Fechar modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5 text-xs overflow-y-auto">
          {error && (
            <div className="p-2.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Insumo Comprado *
              </label>
              <select
                required
                value={materialId}
                onChange={(e) => {
                  const found = activeMaterials.find((m) => m.id === e.target.value);
                  if (found) applyMaterialDefaults(found);
                }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white font-medium focus:outline-none focus:border-sky-600"
              >
                {activeMaterials.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nome} ({m.unidade_base === "mm2" ? "m²/mm²" : m.unidade_base})
                  </option>
                ))}
              </select>
            </div>

            <div className="col-span-2 sm:col-span-1">
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Identificação da Bobina / Lote *
              </label>
              <input
                type="text"
                required
                placeholder="Ex: Bobina PPF #04 ou Rolo PLA Branco #02"
                value={codigoLote}
                onChange={(e) => setCodigoLote(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Data da Compra *
              </label>
              <input
                type="date"
                required
                value={dataCompra}
                onChange={(e) => setDataCompra(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Fornecedor
              </label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white"
              >
                <option value="">Digitar manual...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.trade_name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                {supplierId ? "NF / Pedido" : "Nome Fornecedor"}
              </label>
              {supplierId ? (
                <input
                  type="text"
                  placeholder="NF-e opcional"
                  value={notaFiscal}
                  onChange={(e) => setNotaFiscal(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono"
                />
              ) : (
                <input
                  type="text"
                  placeholder="Ex: Fornecedor Têxtil/3D"
                  value={fornecedorNome}
                  onChange={(e) => setFornecedorNome(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                />
              )}
            </div>
          </div>

          {/* Dimensões / Quantidade Comprada + Custo Pago */}
          {selectedMaterial && (
            <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="text-[11px] font-bold text-slate-800">
                Medidas da Entrada & Valor Pago
              </div>

              {selectedMaterial.categoria === "bobina_area" ? (
                <div className="grid grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Largura (cm) *
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="1"
                      required
                      value={larguraCm}
                      onChange={(e) => setLarguraCm(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Compr. (m) *
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      required
                      value={comprimentoM}
                      onChange={(e) => setComprimentoM(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Qtd Bobinas
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={qtdRolosOuPacotes}
                      onChange={(e) => setQtdRolosOuPacotes(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-emerald-800 mb-1">
                      Total Pago (R$) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      placeholder="1800.00"
                      value={custoTotalPago}
                      onChange={(e) => setCustoTotalPago(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-emerald-400 rounded text-xs font-mono font-bold"
                    />
                  </div>
                </div>
              ) : selectedMaterial.categoria === "filamento_peso" ? (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Peso p/ Rolo (g) *
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      required
                      value={pesoPorRoloG}
                      onChange={(e) => setPesoPorRoloG(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Qtd de Rolos *
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      required
                      value={qtdRolosOuPacotes}
                      onChange={(e) => setQtdRolosOuPacotes(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-emerald-800 mb-1">
                      Total Pago (R$) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      placeholder="110.00"
                      value={custoTotalPago}
                      onChange={(e) => setCustoTotalPago(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-emerald-400 rounded text-xs font-mono font-bold"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Quantidade Comprada ({selectedMaterial.unidade_base}) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={qtdDiretaUnOuCm}
                      onChange={(e) => setQtdDiretaUnOuCm(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-emerald-800 mb-1">
                      Valor Total Pago (R$) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      placeholder="85.00"
                      value={custoTotalPago}
                      onChange={(e) => setCustoTotalPago(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-emerald-400 rounded text-xs font-mono font-bold"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Painel da Calculadora Automática de Rendimento */}
          {selectedMaterial && calculatedBaseQty > 0 && (
            <div className="rounded border border-sky-200 bg-sky-50/60 p-3 space-y-2 tabular-nums">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-sky-900">
                  <Calculator className="w-3.5 h-3.5 text-sky-600" />
                  Calculadora de Rendimento & Custo Exato do Lote
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  Base: {calculatedBaseQty.toLocaleString("pt-BR")} {selectedMaterial.unidade_base}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                <div className="bg-white border border-slate-200 rounded p-2">
                  <div className="text-[10px] text-slate-500">Saldo Inicial Convertido</div>
                  <div className="text-xs font-bold font-mono text-slate-900 mt-0.5">
                    {formatBaseQuantity(calculatedBaseQty, selectedMaterial.unidade_base, {
                      larguraCm: parsedLargura,
                    })}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded p-2">
                  <div className="text-[10px] text-slate-500">Custo Comercial Calculado</div>
                  <div className="text-xs font-bold font-mono text-emerald-700 mt-0.5">
                    {formatCommercialUnitCost(unitCostBase, selectedMaterial.unidade_base)}
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-1 bg-white border border-slate-200 rounded p-2">
                  <div className="text-[10px] text-slate-500">Rendimento Estimado</div>
                  <div className="text-xs font-bold font-mono text-sky-800 mt-0.5">
                    ~{estimatedYieldUnits} un{" "}
                    <span className="text-[10px] font-normal text-slate-500">
                      ({costPerSimUnit.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}/un)
                    </span>
                  </div>
                </div>
              </div>

              {selectedMaterial.categoria === "bobina_area" && (
                <div className="flex items-center gap-2 text-[10px] text-slate-600 pt-0.5">
                  <span>Simular corte padrão:</span>
                  <input
                    type="number"
                    value={simCutWidthCm}
                    onChange={(e) => setSimCutWidthCm(e.target.value)}
                    className="w-14 px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-center"
                  />
                  <span>cm ×</span>
                  <input
                    type="number"
                    value={simCutLengthCm}
                    onChange={(e) => setSimCutLengthCm(e.target.value)}
                    className="w-16 px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-center"
                  />
                  <span>cm ({simLabel})</span>
                </div>
              )}

              {selectedMaterial.categoria === "filamento_peso" && (
                <div className="flex items-center gap-2 text-[10px] text-slate-600 pt-0.5">
                  <span>Simular peça 3D com peso:</span>
                  <input
                    type="number"
                    value={simFilamentGrams}
                    onChange={(e) => setSimFilamentGrams(e.target.value)}
                    className="w-16 px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-center"
                  />
                  <span>g ({simLabel})</span>
                </div>
              )}
            </div>
          )}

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
              disabled={saving || !selectedMaterial}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              Confirmar Entrada no PEPS
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
