"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Calculator, Check, Loader2, PackagePlus, X } from "lucide-react";
import type {
  InsumosSellerOption,
  InsumosStoreOption,
  InsumosSupplierOption,
  RawMaterial,
} from "@/types/insumos";
import { BatchScopeSelector } from "./BatchScopeSelector";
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
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  defaultStoreKeys?: string[];
  defaultSellerIds?: string[];
  onClose: () => void;
  onSaved: () => void;
}

export function MaterialBatchPurchaseModal({
  open,
  materials,
  preselectedMaterial,
  suppliers,
  stores,
  sellers,
  defaultStoreKeys = [],
  defaultSellerIds = [],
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

  // Entradas intuitivas por unidade
  const [larguraCm, setLarguraCm] = useState("152");
  const [comprimentoM, setComprimentoM] = useState("15");
  const [qtdEmbalagensCompra, setQtdEmbalagensCompra] = useState("1");
  const [conteudoPorEmbalagem, setConteudoPorEmbalagem] = useState("1000");
  const [inputScale, setInputScale] = useState<"g" | "kg" | "ml" | "L" | "cm" | "m" | "un">("g");

  // Suporte a bobina/galão/rolo já aberto
  const [isOpenedLot, setIsOpenedLot] = useState(false);
  const [saldoRestanteDisplay, setSaldoRestanteDisplay] = useState("");

  // Direcionamento opcional por Loja(s) e Vendedor(es)
  const [targetStoreKeys, setTargetStoreKeys] = useState<string[]>([]);
  const [targetSellerIds, setTargetSellerIds] = useState<string[]>([]);

  // Simulador rápido
  const [simCutWidthCm, setSimCutWidthCm] = useState("20");
  const [simCutLengthCm, setSimCutLengthCm] = useState("100");
  const [simUnitConsume, setSimUnitConsume] = useState("80");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedMaterial = useMemo(
    () => activeMaterials.find((m) => m.id === materialId) ?? null,
    [activeMaterials, materialId]
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTargetStoreKeys(defaultStoreKeys);
    setTargetSellerIds(defaultSellerIds);
    const target = preselectedMaterial ?? activeMaterials[0] ?? null;
    if (target) {
      applyMaterialDefaults(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselectedMaterial, activeMaterials]);

  function applyMaterialDefaults(mat: RawMaterial) {
    setMaterialId(mat.id);
    const nextNum = (mat.batches?.length ?? 0) + 1;
    const prefix =
      mat.unidade_base === "mm2"
        ? "Bobina"
        : mat.unidade_base === "ml"
        ? "Galão"
        : mat.unidade_base === "g" || mat.unidade_base === "cm"
        ? "Rolo"
        : "Lote";
    setCodigoLote(
      `${prefix} ${mat.nome.split(" ").slice(0, 2).join(" ")} #${String(nextNum).padStart(
        2,
        "0"
      )}`
    );
    setLarguraCm(String(mat.largura_padrao_cm ?? 152));
    setComprimentoM(String(mat.comprimento_padrao_m ?? 15));
    setQtdEmbalagensCompra("1");
    setIsOpenedLot(false);
    setCustoTotalPago("");
    setNotaFiscal("");

    if (mat.unidade_base === "g") {
      setInputScale("g");
      setConteudoPorEmbalagem(String(mat.peso_padrao_g ?? 1000));
      setSimUnitConsume("80");
    } else if (mat.unidade_base === "ml") {
      setInputScale("L");
      const liters = (mat.volume_padrao_ml ?? 5000) / 1000;
      setConteudoPorEmbalagem(String(liters));
      setSimUnitConsume("30");
    } else if (mat.unidade_base === "cm") {
      setInputScale("m");
      setConteudoPorEmbalagem("50");
      setSimUnitConsume("50");
    } else {
      setInputScale("un");
      setConteudoPorEmbalagem("100");
      setSimUnitConsume("1");
    }
  }

  if (!open) return null;

  const parsedCusto = Math.max(0, Number.parseFloat(custoTotalPago.replace(",", ".")) || 0);
  const parsedLargura = Math.max(1, Number.parseFloat(larguraCm.replace(",", ".")) || 152);
  const parsedComprM = Math.max(0, Number.parseFloat(comprimentoM.replace(",", ".")) || 0);
  const parsedMulti = Math.max(
    1,
    Number.parseFloat(qtdEmbalagensCompra.replace(",", ".")) || 1
  );
  const parsedConteudo = Math.max(
    0,
    Number.parseFloat(conteudoPorEmbalagem.replace(",", ".")) || 0
  );
  const parsedOpenedVal = Math.max(
    0,
    Number.parseFloat(saldoRestanteDisplay.replace(",", ".")) || 0
  );

  let calculatedBaseQty = 0;
  let currentBalanceBaseQty = 0;

  if (selectedMaterial) {
    if (selectedMaterial.unidade_base === "mm2") {
      calculatedBaseQty = calculateCoilAreaMm2(parsedLargura, parsedComprM * parsedMulti);
      currentBalanceBaseQty = isOpenedLot
        ? calculateCoilAreaMm2(parsedLargura, parsedOpenedVal)
        : calculatedBaseQty;
    } else {
      let scaleMultiplier = 1;
      if (
        (selectedMaterial.unidade_base === "g" && inputScale === "kg") ||
        (selectedMaterial.unidade_base === "ml" && inputScale === "L")
      ) {
        scaleMultiplier = 1000;
      } else if (selectedMaterial.unidade_base === "cm" && inputScale === "m") {
        scaleMultiplier = 100;
      }
      calculatedBaseQty = parsedConteudo * parsedMulti * scaleMultiplier;
      currentBalanceBaseQty = isOpenedLot
        ? parsedOpenedVal * scaleMultiplier
        : calculatedBaseQty;
    }
  }

  currentBalanceBaseQty = Math.min(calculatedBaseQty, currentBalanceBaseQty);
  const unitCostBase = calculatedBaseQty > 0 ? parsedCusto / calculatedBaseQty : 0;

  // Simulador de rendimento por pedido
  let simPieceBaseQty = 0;
  let simLabel = "";
  if (selectedMaterial?.unidade_base === "mm2") {
    const sw = Number.parseFloat(simCutWidthCm.replace(",", ".")) || 20;
    const sl = Number.parseFloat(simCutLengthCm.replace(",", ".")) || 100;
    simPieceBaseQty = calculateRecipeItemBaseQuantity({
      unidadeBase: "mm2",
      modoMedida: "corte_retangular",
      larguraCm: sw,
      comprimentoCm: sl,
    });
    simLabel = `cortes de ${sw}×${sl}cm`;
  } else if (selectedMaterial) {
    const su = Math.max(0.01, Number.parseFloat(simUnitConsume.replace(",", ".")) || 1);
    simPieceBaseQty = su;
    simLabel = `consumos de ${su} ${selectedMaterial.unidade_base}`;
  }

  const estimatedYieldUnits = calculateBatchYieldUnits(currentBalanceBaseQty, simPieceBaseQty);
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
          quantidade_atual: currentBalanceBaseQty,
          largura_cm: selectedMaterial.unidade_base === "mm2" ? parsedLargura : null,
          comprimento_m:
            selectedMaterial.unidade_base === "mm2" ? parsedComprM * parsedMulti : null,
          target_store_keys: targetStoreKeys,
          target_seller_ids: targetSellerIds,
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
                Suporta bobinas, rolos, galões (L/ml), caixas e lotes já abertos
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
                    {m.nome} ({m.unidade_base === "mm2" ? "m²/m" : m.unidade_base})
                  </option>
                ))}
              </select>
            </div>

            <div className="col-span-2 sm:col-span-1">
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Identificação do Lote *
              </label>
              <input
                type="text"
                required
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
                  placeholder="Ex: Distribuidora"
                  value={fornecedorNome}
                  onChange={(e) => setFornecedorNome(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                />
              )}
            </div>
          </div>

          {/* Quantidade Comprada + Custo Pago + Opção de Lote Aberto */}
          {selectedMaterial && (
            <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-800">
                  Quantidade Comprada &amp; Valor Pago
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-900 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={isOpenedLot}
                    onChange={(e) => {
                      setIsOpenedLot(e.target.checked);
                      if (e.target.checked) {
                        setSaldoRestanteDisplay(
                          selectedMaterial.unidade_base === "mm2"
                            ? comprimentoM
                            : conteudoPorEmbalagem
                        );
                      }
                    }}
                    className="rounded border-amber-400 text-amber-600"
                  />
                  <span className="font-semibold">Já está aberto / parcialmente usado</span>
                </label>
              </div>

              {selectedMaterial.unidade_base === "mm2" ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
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
                      Compr. Fechado (m) *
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
                      value={qtdEmbalagensCompra}
                      onChange={(e) => setQtdEmbalagensCompra(e.target.value)}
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
                      placeholder="2799.00"
                      value={custoTotalPago}
                      onChange={(e) => setCustoTotalPago(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-emerald-400 rounded text-xs font-mono font-bold"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Unidade Compra
                    </label>
                    <select
                      value={inputScale}
                      onChange={(e) =>
                        setInputScale(
                          e.target.value as "g" | "kg" | "ml" | "L" | "cm" | "m" | "un"
                        )
                      }
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold"
                    >
                      {selectedMaterial.unidade_base === "g" && (
                        <>
                          <option value="g">Gramas (g)</option>
                          <option value="kg">Quilos (kg)</option>
                        </>
                      )}
                      {selectedMaterial.unidade_base === "ml" && (
                        <>
                          <option value="L">Litros (L)</option>
                          <option value="ml">Mililitros (ml)</option>
                        </>
                      )}
                      {selectedMaterial.unidade_base === "cm" && (
                        <>
                          <option value="m">Metros (m)</option>
                          <option value="cm">Centímetros (cm)</option>
                        </>
                      )}
                      {selectedMaterial.unidade_base === "un" && (
                        <option value="un">Unidades (un)</option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Qtd p/ Volume ({inputScale}) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={conteudoPorEmbalagem}
                      onChange={(e) => setConteudoPorEmbalagem(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Nº Volumes/Rolos
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={qtdEmbalagensCompra}
                      onChange={(e) => setQtdEmbalagensCompra(e.target.value)}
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
              )}

              {isOpenedLot && (
                <div className="pt-1">
                  <label className="block text-[10px] font-bold text-amber-900 mb-1">
                    Saldo Físico Restante Hoje (
                    {selectedMaterial.unidade_base === "mm2" ? "metros lineares" : inputScale}
                    ) — o custo unitário continua baseado na bobina/embalagem cheia:
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={saldoRestanteDisplay}
                    onChange={(e) => setSaldoRestanteDisplay(e.target.value)}
                    className="w-48 px-2.5 py-1.5 bg-amber-50/70 border border-amber-400 rounded text-xs font-mono font-bold"
                  />
                </div>
              )}
            </div>
          )}

          {/* Direcionamento do Lote para Lojas e Vendedores */}
          <BatchScopeSelector
            stores={stores}
            sellers={sellers}
            selectedStoreKeys={targetStoreKeys}
            selectedSellerIds={targetSellerIds}
            onChangeStoreKeys={setTargetStoreKeys}
            onChangeSellerIds={setTargetSellerIds}
          />

          {/* Calculadora Automática de Rendimento */}
          {selectedMaterial && calculatedBaseQty > 0 && (
            <div className="rounded border border-sky-200 bg-sky-50/60 p-3 space-y-2 tabular-nums">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-sky-900">
                  <Calculator className="w-3.5 h-3.5 text-sky-600" />
                  Calculadora de Custo &amp; Rendimento Real
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  {currentBalanceBaseQty.toLocaleString("pt-BR")} {selectedMaterial.unidade_base} disponíveis
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                <div className="bg-white border border-slate-200 rounded p-2">
                  <div className="text-[10px] text-slate-500">Saldo Disponível</div>
                  <div className="text-xs font-bold font-mono text-slate-900 mt-0.5">
                    {formatBaseQuantity(currentBalanceBaseQty, selectedMaterial.unidade_base, {
                      larguraCm: parsedLargura,
                    })}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded p-2">
                  <div className="text-[10px] text-slate-500">Custo Real Unitário</div>
                  <div className="text-xs font-bold font-mono text-emerald-700 mt-0.5">
                    {formatCommercialUnitCost(unitCostBase, selectedMaterial.unidade_base)}
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-1 bg-white border border-slate-200 rounded p-2">
                  <div className="text-[10px] text-slate-500">Rendimento Estimado</div>
                  <div className="text-xs font-bold font-mono text-sky-800 mt-0.5">
                    ~{estimatedYieldUnits} un{" "}
                    <span className="text-[10px] font-normal text-slate-500">
                      (
                      {costPerSimUnit.toLocaleString("pt-BR", {
                        style: "currency",
                        currency: "BRL",
                      })}
                      /un)
                    </span>
                  </div>
                </div>
              </div>

              {selectedMaterial.unidade_base === "mm2" ? (
                <div className="flex items-center gap-2 text-[10px] text-slate-600 pt-0.5">
                  <span>Simular corte:</span>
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
              ) : (
                <div className="flex items-center gap-2 text-[10px] text-slate-600 pt-0.5">
                  <span>Simular consumo por venda:</span>
                  <input
                    type="number"
                    value={simUnitConsume}
                    onChange={(e) => setSimUnitConsume(e.target.value)}
                    className="w-16 px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-center"
                  />
                  <span>
                    {selectedMaterial.unidade_base} ({simLabel})
                  </span>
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
