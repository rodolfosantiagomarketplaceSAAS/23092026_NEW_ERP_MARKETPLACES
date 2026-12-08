"use client";

import React, { useEffect, useState } from "react";
import { Check, Layers, Loader2, X } from "lucide-react";
import type {
  InsumosSellerOption,
  InsumosStoreOption,
  InsumosSupplierOption,
  RawMaterial,
  RawMaterialBaseUnit,
  RawMaterialCategory,
  RawMaterialCostBucket,
} from "@/types/insumos";
import { BatchScopeSelector } from "./BatchScopeSelector";
import {
  calculateCoilAreaMm2,
  getDefaultUnitAndBucketForCategory,
  linearMetersToMm2,
  m2ToMm2,
  mm2ToLinearMeters,
  mm2ToM2,
} from "@/lib/insumos/unit-conversions";

interface RawMaterialFormModalProps {
  open: boolean;
  editingMaterial: RawMaterial | null;
  suppliers: InsumosSupplierOption[];
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  onClose: () => void;
  onSaved: () => void;
}

const CATEGORY_CARDS: Array<{
  id: RawMaterialCategory;
  title: string;
  sub: string;
}> = [
  { id: "bobina_area", title: "Bobinas & Películas", sub: "PPF, Vinil, Chapas (m / m²)" },
  { id: "filamento_peso", title: "Filamentos & Resinas", sub: "PLA, PETG, Pó/Peso (g / kg)" },
  { id: "liquido_volume", title: "Líquidos & Químicos", sub: "Solução Spray, Álcool (ml / L)" },
  { id: "rolo_linear", title: "Fitas & Rolos Lineares", sub: "Bolha, Dupla Face, Cabos (m / cm)" },
  { id: "embalagem_unidade", title: "Embalagens & Caixas", sub: "Caixas P/M/G, Tubos, Sacolas" },
  { id: "acessorio_kit", title: "Acessórios & Peças", sub: "Espátulas, Frascos, Microfibra" },
  { id: "impressao_etiqueta", title: "Impressão & Etiquetas", sub: "Etiquetas 10x15, Manuais, Tags" },
  { id: "outros", title: "Outros / Personalizado", sub: "Qualquer unidade + categoria livre" },
];

export function RawMaterialFormModal({
  open,
  editingMaterial,
  suppliers,
  stores,
  sellers,
  onClose,
  onSaved,
}: RawMaterialFormModalProps) {
  const [nome, setNome] = useState("");
  const [codigo, setCodigo] = useState("");
  const [categoria, setCategoria] = useState<RawMaterialCategory>("bobina_area");
  const [subcategoria, setSubcategoria] = useState("");
  const [unidadeBase, setUnidadeBase] = useState<RawMaterialBaseUnit>("mm2");
  const [costBucket, setCostBucket] = useState<RawMaterialCostBucket>("material");

  const [larguraPadraoCm, setLarguraPadraoCm] = useState("152");
  const [comprimentoPadraoM, setComprimentoPadraoM] = useState("15");
  const [pesoPadraoG, setPesoPadraoG] = useState("1000");
  const [volumePadraoMl, setVolumePadraoMl] = useState("5000");
  const [perdaPadraoPct, setPerdaPadraoPct] = useState("0");

  // Escala amigável do alerta mínimo (metros lineares vs m² p/ bobina, L vs ml, m vs cm, kg vs g)
  const [minScale, setMinScale] = useState<"linear_m" | "m2" | "L" | "ml" | "m" | "cm" | "kg" | "g" | "un">("linear_m");
  const [estoqueMinDisplay, setEstoqueMinDisplay] = useState("2");
  const [notas, setNotas] = useState("");

  // Lote inicial opcional na criação (com suporte a lote já aberto!)
  const [addInitialBatch, setAddInitialBatch] = useState(true);
  const [isAlreadyOpenedBatch, setIsAlreadyOpenedBatch] = useState(false);
  const [loteCodigo, setLoteCodigo] = useState("Bobina #01");
  const [loteDataCompra, setLoteDataCompra] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [loteSupplierId, setLoteSupplierId] = useState("");
  const [loteFornecedorLivre, setLoteFornecedorLivre] = useState("");
  const [loteCustoTotal, setLoteCustoTotal] = useState("");
  const [loteQtdDireta, setLoteQtdDireta] = useState("1000");
  const [loteSaldoAtualAberto, setLoteSaldoAtualAberto] = useState("");
  const [loteTargetStoreKeys, setLoteTargetStoreKeys] = useState<string[]>([]);
  const [loteTargetSellerIds, setLoteTargetSellerIds] = useState<string[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (editingMaterial) {
      const w = editingMaterial.largura_padrao_cm ?? 152;
      setNome(editingMaterial.nome);
      setCodigo(editingMaterial.codigo || "");
      setCategoria(editingMaterial.categoria);
      setSubcategoria(editingMaterial.subcategoria || "");
      setUnidadeBase(editingMaterial.unidade_base);
      setCostBucket(editingMaterial.cost_bucket);
      setLarguraPadraoCm(String(w));
      setComprimentoPadraoM(String(editingMaterial.comprimento_padrao_m ?? 15));
      setPesoPadraoG(String(editingMaterial.peso_padrao_g ?? 1000));
      setVolumePadraoMl(String(editingMaterial.volume_padrao_ml ?? 5000));
      setPerdaPadraoPct(String(editingMaterial.perda_padrao_pct ?? 0));

      if (editingMaterial.unidade_base === "mm2") {
        setMinScale("linear_m");
        setEstoqueMinDisplay(
          String(mm2ToLinearMeters(editingMaterial.estoque_minimo_alerta, w))
        );
      } else if (editingMaterial.unidade_base === "cm") {
        setMinScale("m");
        setEstoqueMinDisplay(String((editingMaterial.estoque_minimo_alerta || 0) / 100));
      } else if (editingMaterial.unidade_base === "ml") {
        setMinScale("ml");
        setEstoqueMinDisplay(String(editingMaterial.estoque_minimo_alerta ?? 0));
      } else if (editingMaterial.unidade_base === "g") {
        setMinScale("g");
        setEstoqueMinDisplay(String(editingMaterial.estoque_minimo_alerta ?? 0));
      } else {
        setMinScale("un");
        setEstoqueMinDisplay(String(editingMaterial.estoque_minimo_alerta ?? 0));
      }
      setNotas(editingMaterial.notas || "");
      setAddInitialBatch(false);
    } else {
      setNome("");
      setCodigo("");
      setSubcategoria("");
      applyPresetForCategory("bobina_area");
      setNotas("");
      setAddInitialBatch(true);
      setIsAlreadyOpenedBatch(false);
      setLoteDataCompra(new Date().toISOString().slice(0, 10));
      setLoteSupplierId("");
      setLoteFornecedorLivre("");
      setLoteCustoTotal("");
      setLoteSaldoAtualAberto("");
      setLoteTargetStoreKeys([]);
      setLoteTargetSellerIds([]);
    }
  }, [open, editingMaterial]);

  function applyPresetForCategory(nextCat: RawMaterialCategory) {
    setCategoria(nextCat);
    const defaults = getDefaultUnitAndBucketForCategory(nextCat);
    setUnidadeBase(defaults.unidade_base);
    setCostBucket(defaults.cost_bucket);

    if (nextCat === "bobina_area") {
      setLarguraPadraoCm("152");
      setComprimentoPadraoM("15");
      setMinScale("linear_m");
      setEstoqueMinDisplay("2");
      setLoteCodigo("Bobina #01");
      setLoteSaldoAtualAberto("15");
    } else if (nextCat === "filamento_peso") {
      setPesoPadraoG("1000");
      setMinScale("g");
      setEstoqueMinDisplay("250");
      setLoteQtdDireta("1000");
      setLoteSaldoAtualAberto("1000");
      setLoteCodigo("Rolo #01");
    } else if (nextCat === "liquido_volume") {
      setVolumePadraoMl("5000");
      setMinScale("ml");
      setEstoqueMinDisplay("500");
      setLoteQtdDireta("5000");
      setLoteSaldoAtualAberto("5000");
      setLoteCodigo("Galão #01");
    } else if (nextCat === "rolo_linear") {
      setMinScale("m");
      setEstoqueMinDisplay("5");
      setLoteQtdDireta("50"); // 50 metros na entrada amigável -> 5000 cm
      setLoteSaldoAtualAberto("50");
      setLoteCodigo("Rolo #01");
    } else {
      setMinScale("un");
      setEstoqueMinDisplay("20");
      setLoteQtdDireta("100");
      setLoteSaldoAtualAberto("100");
      setLoteCodigo("Lote #01");
    }
  }

  function handleUnitOverride(nextUnit: RawMaterialBaseUnit) {
    setUnidadeBase(nextUnit);
    if (nextUnit === "mm2") setMinScale("m2");
    else if (nextUnit === "cm") setMinScale("m");
    else if (nextUnit === "ml") setMinScale("ml");
    else if (nextUnit === "g") setMinScale("g");
    else setMinScale("un");
  }

  if (!open) return null;

  const parsedWidth = Number.parseFloat(larguraPadraoCm.replace(",", ".")) || 152;
  const parsedLenM = Number.parseFloat(comprimentoPadraoM.replace(",", ".")) || 0;
  const parsedPesoG = Number.parseFloat(pesoPadraoG.replace(",", ".")) || 0;
  const parsedVolMl = Number.parseFloat(volumePadraoMl.replace(",", ".")) || 0;
  const parsedPerda = Number.parseFloat(perdaPadraoPct.replace(",", ".")) || 0;
  const parsedMinDisplay = Math.max(
    0,
    Number.parseFloat(estoqueMinDisplay.replace(",", ".")) || 0
  );

  let minBaseAlert = parsedMinDisplay;
  if (unidadeBase === "mm2") {
    minBaseAlert =
      minScale === "linear_m"
        ? linearMetersToMm2(parsedMinDisplay, parsedWidth)
        : m2ToMm2(parsedMinDisplay);
  } else if (unidadeBase === "cm" && minScale === "m") {
    minBaseAlert = parsedMinDisplay * 100;
  } else if (unidadeBase === "ml" && minScale === "L") {
    minBaseAlert = parsedMinDisplay * 1000;
  } else if (unidadeBase === "g" && minScale === "kg") {
    minBaseAlert = parsedMinDisplay * 1000;
  }

  const rawBatchInput = Math.max(
    0,
    Number.parseFloat(loteQtdDireta.replace(",", ".")) || 0
  );
  const rawOpenedInput = Math.max(
    0,
    Number.parseFloat(loteSaldoAtualAberto.replace(",", ".")) || 0
  );

  let initialBatchBaseQty = rawBatchInput;
  let openedBatchBaseQty = rawOpenedInput;

  if (unidadeBase === "mm2") {
    initialBatchBaseQty = calculateCoilAreaMm2(parsedWidth, parsedLenM);
    openedBatchBaseQty = isAlreadyOpenedBatch
      ? calculateCoilAreaMm2(parsedWidth, rawOpenedInput)
      : initialBatchBaseQty;
  } else if (unidadeBase === "cm" && categoria === "rolo_linear") {
    // Em Rolos Lineares (Bolha/Fita), digita em Metros e converte p/ cm
    initialBatchBaseQty = rawBatchInput * 100;
    openedBatchBaseQty = isAlreadyOpenedBatch ? rawOpenedInput * 100 : initialBatchBaseQty;
  } else if (!isAlreadyOpenedBatch) {
    openedBatchBaseQty = initialBatchBaseQty;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const selectedSupplier = suppliers.find((s) => s.id === loteSupplierId);
      const supplierName =
        loteFornecedorLivre.trim() || selectedSupplier?.trade_name || null;

      const payload: Record<string, unknown> = {
        ...(editingMaterial ? { id: editingMaterial.id } : {}),
        codigo: codigo.trim() || null,
        nome: nome.trim(),
        categoria,
        subcategoria: subcategoria.trim() || null,
        unidade_base: unidadeBase,
        cost_bucket: costBucket,
        largura_padrao_cm: unidadeBase === "mm2" && parsedWidth > 0 ? parsedWidth : null,
        comprimento_padrao_m:
          unidadeBase === "mm2" && parsedLenM > 0 ? parsedLenM : null,
        peso_padrao_g: unidadeBase === "g" && parsedPesoG > 0 ? parsedPesoG : null,
        volume_padrao_ml: unidadeBase === "ml" && parsedVolMl > 0 ? parsedVolMl : null,
        perda_padrao_pct: parsedPerda,
        estoque_minimo_alerta: minBaseAlert,
        notas: notas.trim() || null,
        ativo: true,
      };

      if (!editingMaterial && addInitialBatch) {
        const totalPago = Number.parseFloat(loteCustoTotal.replace(",", "."));
        if (!Number.isFinite(totalPago) || totalPago < 0) {
          throw new Error("Informe o valor pago do lote inicial (ou desmarque a opção).");
        }
        if (initialBatchBaseQty <= 0) {
          throw new Error("A quantidade inicial do lote deve ser maior que zero.");
        }
        const finalCurrentQty = Math.min(initialBatchBaseQty, openedBatchBaseQty);

        payload.initial_batch = {
          codigo_lote: loteCodigo.trim() || "Lote #01",
          data_compra: loteDataCompra,
          supplier_id: loteSupplierId || null,
          fornecedor: supplierName,
          custo_total_pago: totalPago,
          quantidade_inicial: initialBatchBaseQty,
          quantidade_atual: finalCurrentQty,
          largura_cm: unidadeBase === "mm2" ? parsedWidth : null,
          comprimento_m: unidadeBase === "mm2" ? parsedLenM : null,
          target_store_keys: loteTargetStoreKeys,
          target_seller_ids: loteTargetSellerIds,
        };
      }

      const res = await fetch("/api/insumos/materials", {
        method: editingMaterial ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao salvar insumo.");
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar insumo.");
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
        className="w-full max-w-2xl bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[93vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-xs font-bold tracking-tight">
                {editingMaterial ? "Editar Insumo Mestre" : "Novo Insumo / Matéria-Prima"}
              </h3>
              <p className="text-[10px] text-slate-400">
                Bobinas, Filamentos, Líquidos (ml/L), Fitas/Bolha (m), Caixas, Kits, Etiquetas e Outros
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

          {/* 8 Tipos de Insumos */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
              1. Tipo de Insumo
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {CATEGORY_CARDS.map((opt) => {
                const active = categoria === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => applyPresetForCategory(opt.id)}
                    className={`text-left p-2 rounded border transition-all ${
                      active
                        ? "border-sky-600 bg-sky-50/80 text-slate-900 ring-1 ring-sky-600"
                        : "border-slate-200 bg-white hover:border-slate-300 text-slate-600"
                    }`}
                  >
                    <div className="font-bold text-[11px] leading-tight">{opt.title}</div>
                    <div className="text-[9px] text-slate-500 mt-0.5 leading-snug">
                      {opt.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Nome do Insumo *
              </label>
              <input
                type="text"
                required
                placeholder={
                  categoria === "liquido_volume"
                    ? "Ex: Solução Aplicação PPF / Álcool Isopropílico"
                    : categoria === "rolo_linear"
                    ? "Ex: Plástico Bolha 40cm / Fita Dupla Face 3M"
                    : categoria === "bobina_area"
                    ? "Ex: Bobina PPF TPU Brilho 1.52m"
                    : "Ex: Caixa Papelão P / Espátula Feltro / Filamento PLA"
                }
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Subcategoria / Rótulo Livre
              </label>
              <input
                type="text"
                placeholder="Ex: Químicos, Resina, Brinde..."
                value={subcategoria}
                onChange={(e) => setSubcategoria(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Código Interno
              </label>
              <input
                type="text"
                placeholder="Ex: INS-001"
                value={codigo}
                onChange={(e) => setCodigo(e.target.value.toUpperCase())}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Unidade de Controle *
              </label>
              <select
                value={unidadeBase}
                disabled={Boolean(editingMaterial && (editingMaterial.batches?.length ?? 0) > 0)}
                onChange={(e) => handleUnitOverride(e.target.value as RawMaterialBaseUnit)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white focus:outline-none focus:border-sky-600 disabled:bg-slate-100"
              >
                <option value="un">Unidades (un / peça / folha)</option>
                <option value="mm2">Área — Bobinas / Chapas (m² / cm×m)</option>
                <option value="g">Peso — Gramas / Quilos (g / kg)</option>
                <option value="ml">Volume — Mililitros / Litros (ml / L)</option>
                <option value="cm">Linear — Metros / Centímetros (m / cm)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Conta de Custo nas Vendas
              </label>
              <select
                value={costBucket}
                onChange={(e) => setCostBucket(e.target.value as RawMaterialCostBucket)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white focus:outline-none focus:border-sky-600"
              >
                <option value="material">Matéria-Prima (Produto)</option>
                <option value="packaging">Embalagem / Caixa / Bolha</option>
                <option value="accessories_kit">Kit Acessórios (Espátula/Spray/Brinde)</option>
                <option value="printing">Impressão / Etiqueta / Papelaria</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-semibold text-slate-700">
                  Alerta Estoque Mínimo
                </label>
                {unidadeBase === "mm2" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (minScale === "linear_m") {
                        setMinScale("m2");
                        setEstoqueMinDisplay(
                          String(mm2ToM2(linearMetersToMm2(parsedMinDisplay, parsedWidth)))
                        );
                      } else {
                        setMinScale("linear_m");
                        setEstoqueMinDisplay(
                          String(mm2ToLinearMeters(m2ToMm2(parsedMinDisplay), parsedWidth))
                        );
                      }
                    }}
                    className="text-[10px] text-sky-700 font-bold hover:underline"
                  >
                    Digitar em {minScale === "linear_m" ? "m²" : "metros"}
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={estoqueMinDisplay}
                  onChange={(e) => setEstoqueMinDisplay(e.target.value)}
                  className="w-full pl-2.5 pr-16 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
                />
                <span className="absolute right-2.5 top-1.5 text-[10px] font-bold text-slate-500">
                  {unidadeBase === "mm2"
                    ? minScale === "linear_m"
                      ? "m lin."
                      : "m²"
                    : unidadeBase === "cm"
                    ? "metros"
                    : unidadeBase}
                </span>
              </div>
            </div>
          </div>

          {unidadeBase === "mm2" && (
            <div className="grid grid-cols-3 gap-2.5 p-2.5 rounded bg-slate-50 border border-slate-200">
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Largura Padrão Bobina/Chapa (cm)
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="1"
                  value={larguraPadraoCm}
                  onChange={(e) => setLarguraPadraoCm(e.target.value)}
                  className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Compr. Padrão Fechado (m)
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  value={comprimentoPadraoM}
                  onChange={(e) => setComprimentoPadraoM(e.target.value)}
                  className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Margem Perda Padrão (%)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="50"
                  value={perdaPadraoPct}
                  onChange={(e) => setPerdaPadraoPct(e.target.value)}
                  className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
            </div>
          )}

          {/* Cadastro Rápido do 1º Lote na Criação */}
          {!editingMaterial && (
            <div className="border border-slate-200 rounded p-3 bg-slate-50/70 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={addInitialBatch}
                    onChange={(e) => setAddInitialBatch(e.target.checked)}
                    className="rounded border-slate-300 text-sky-600"
                  />
                  <span className="font-bold text-slate-800 text-[11px]">
                    Já lançar o 1º Lote / Estoque Inicial agora
                  </span>
                </label>

                {addInitialBatch && (
                  <label className="flex items-center gap-1.5 cursor-pointer select-none text-[11px] text-amber-900 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                    <input
                      type="checkbox"
                      checked={isAlreadyOpenedBatch}
                      onChange={(e) => setIsAlreadyOpenedBatch(e.target.checked)}
                      className="rounded border-amber-400 text-amber-600"
                    />
                    <span className="font-semibold">
                      Bobina / Lote já está aberto (em uso)
                    </span>
                  </label>
                )}
              </div>

              {addInitialBatch && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Identificação do Lote *
                    </label>
                    <input
                      type="text"
                      required={addInitialBatch}
                      value={loteCodigo}
                      onChange={(e) => setLoteCodigo(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Data da Compra *
                    </label>
                    <input
                      type="date"
                      required={addInitialBatch}
                      value={loteDataCompra}
                      onChange={(e) => setLoteDataCompra(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-emerald-800 mb-1">
                      Valor Pago Fechado (R$) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required={addInitialBatch}
                      placeholder="Ex: 110.00"
                      value={loteCustoTotal}
                      onChange={(e) => setLoteCustoTotal(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-emerald-400 rounded text-xs font-mono font-bold"
                    />
                  </div>

                  {unidadeBase !== "mm2" && (
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                        Qtd Original Comprada (
                        {categoria === "rolo_linear" && unidadeBase === "cm"
                          ? "metros"
                          : unidadeBase}
                        ) *
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required={addInitialBatch}
                        value={loteQtdDireta}
                        onChange={(e) => setLoteQtdDireta(e.target.value)}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                      />
                    </div>
                  )}

                  {isAlreadyOpenedBatch && (
                    <div>
                      <label className="block text-[10px] font-bold text-amber-800 mb-1">
                        Saldo Restante Hoje (
                        {unidadeBase === "mm2"
                          ? "metros lin."
                          : categoria === "rolo_linear" && unidadeBase === "cm"
                          ? "metros"
                          : unidadeBase}
                        ) *
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required={isAlreadyOpenedBatch}
                        value={loteSaldoAtualAberto}
                        onChange={(e) => setLoteSaldoAtualAberto(e.target.value)}
                        className="w-full px-2 py-1.5 bg-amber-50/50 border border-amber-400 rounded text-xs font-mono font-bold"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Fornecedor Cadastrado
                    </label>
                    <select
                      value={loteSupplierId}
                      onChange={(e) => setLoteSupplierId(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs"
                    >
                      <option value="">— Selecionar —</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.trade_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!loteSupplierId && (
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                        Ou Nome Fornecedor
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: Distribuidora"
                        value={loteFornecedorLivre}
                        onChange={(e) => setLoteFornecedorLivre(e.target.value)}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs"
                      />
                    </div>
                  )}

                  <div className="col-span-2 sm:col-span-3 pt-1">
                    <BatchScopeSelector
                      compact
                      stores={stores}
                      sellers={sellers}
                      selectedStoreKeys={loteTargetStoreKeys}
                      selectedSellerIds={loteTargetSellerIds}
                      onChangeStoreKeys={setLoteTargetStoreKeys}
                      onChangeSellerIds={setLoteTargetSellerIds}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Observações Técnicas (Opcional)
            </label>
            <input
              type="text"
              placeholder="Espessura, cor, diluição, gramatura ou observação de compra..."
              value={notas}
              onChange={(e) => setNotas(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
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
              {editingMaterial ? "Salvar Alterações" : "Cadastrar Insumo"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
