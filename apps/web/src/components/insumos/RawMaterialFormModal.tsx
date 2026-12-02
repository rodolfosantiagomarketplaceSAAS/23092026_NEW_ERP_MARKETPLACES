"use client";

import React, { useEffect, useState } from "react";
import { Check, Layers, Loader2, X } from "lucide-react";
import type {
  InsumosSupplierOption,
  RawMaterial,
  RawMaterialBaseUnit,
  RawMaterialCategory,
  RawMaterialCostBucket,
} from "@/types/insumos";
import {
  calculateCoilAreaMm2,
  getDefaultUnitAndBucketForCategory,
  m2ToMm2,
  mm2ToM2,
} from "@/lib/insumos/unit-conversions";

interface RawMaterialFormModalProps {
  open: boolean;
  editingMaterial: RawMaterial | null;
  suppliers: InsumosSupplierOption[];
  onClose: () => void;
  onSaved: () => void;
}

export function RawMaterialFormModal({
  open,
  editingMaterial,
  suppliers,
  onClose,
  onSaved,
}: RawMaterialFormModalProps) {
  const [nome, setNome] = useState("");
  const [codigo, setCodigo] = useState("");
  const [categoria, setCategoria] = useState<RawMaterialCategory>("bobina_area");
  const [unidadeBase, setUnidadeBase] = useState<RawMaterialBaseUnit>("mm2");
  const [costBucket, setCostBucket] = useState<RawMaterialCostBucket>("material");

  const [larguraPadraoCm, setLarguraPadraoCm] = useState("152");
  const [comprimentoPadraoM, setComprimentoPadraoM] = useState("15");
  const [pesoPadraoG, setPesoPadraoG] = useState("1000");
  const [perdaPadraoPct, setPerdaPadraoPct] = useState("0");

  // Para `mm2`, o usuário digita o estoque mínimo em m² na tela e convertemos para mm²
  const [estoqueMinDisplay, setEstoqueMinDisplay] = useState("3");
  const [notas, setNotas] = useState("");

  // Lote inicial opcional na criação
  const [addInitialBatch, setAddInitialBatch] = useState(true);
  const [loteCodigo, setLoteCodigo] = useState("");
  const [loteDataCompra, setLoteDataCompra] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [loteSupplierId, setLoteSupplierId] = useState("");
  const [loteFornecedorLivre, setLoteFornecedorLivre] = useState("");
  const [loteCustoTotal, setLoteCustoTotal] = useState("");
  const [loteQtdDireta, setLoteQtdDireta] = useState("1000");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (editingMaterial) {
      setNome(editingMaterial.nome);
      setCodigo(editingMaterial.codigo || "");
      setCategoria(editingMaterial.categoria);
      setUnidadeBase(editingMaterial.unidade_base);
      setCostBucket(editingMaterial.cost_bucket);
      setLarguraPadraoCm(String(editingMaterial.largura_padrao_cm ?? 152));
      setComprimentoPadraoM(String(editingMaterial.comprimento_padrao_m ?? 15));
      setPesoPadraoG(String(editingMaterial.peso_padrao_g ?? 1000));
      setPerdaPadraoPct(String(editingMaterial.perda_padrao_pct ?? 0));
      setEstoqueMinDisplay(
        editingMaterial.unidade_base === "mm2"
          ? String(mm2ToM2(editingMaterial.estoque_minimo_alerta))
          : String(editingMaterial.estoque_minimo_alerta ?? 0)
      );
      setNotas(editingMaterial.notas || "");
      setAddInitialBatch(false);
    } else {
      setNome("");
      setCodigo("");
      setCategoria("bobina_area");
      setUnidadeBase("mm2");
      setCostBucket("material");
      setLarguraPadraoCm("152");
      setComprimentoPadraoM("15");
      setPesoPadraoG("1000");
      setPerdaPadraoPct("0");
      setEstoqueMinDisplay("3");
      setNotas("");
      setAddInitialBatch(true);
      setLoteCodigo("Lote #01");
      setLoteDataCompra(new Date().toISOString().slice(0, 10));
      setLoteSupplierId("");
      setLoteFornecedorLivre("");
      setLoteCustoTotal("");
      setLoteQtdDireta("1000");
    }
  }, [open, editingMaterial]);

  if (!open) return null;

  function handleCategoryChange(nextCat: RawMaterialCategory) {
    setCategoria(nextCat);
    const defaults = getDefaultUnitAndBucketForCategory(nextCat);
    setUnidadeBase(defaults.unidade_base);
    setCostBucket(defaults.cost_bucket);

    if (nextCat === "bobina_area") {
      setEstoqueMinDisplay("3");
      if (!editingMaterial) setLoteCodigo("Bobina #01");
    } else if (nextCat === "filamento_peso") {
      setEstoqueMinDisplay("250");
      setLoteQtdDireta("1000");
      if (!editingMaterial) setLoteCodigo("Rolo #01");
    } else {
      setEstoqueMinDisplay("20");
      setLoteQtdDireta("100");
      if (!editingMaterial) setLoteCodigo("Compra #01");
    }
  }

  const parsedWidth = Number.parseFloat(larguraPadraoCm.replace(",", ".")) || 0;
  const parsedLenM = Number.parseFloat(comprimentoPadraoM.replace(",", ".")) || 0;
  const parsedPesoG = Number.parseFloat(pesoPadraoG.replace(",", ".")) || 0;
  const parsedPerda = Number.parseFloat(perdaPadraoPct.replace(",", ".")) || 0;
  const parsedMinDisplay = Number.parseFloat(estoqueMinDisplay.replace(",", ".")) || 0;

  const minBaseAlert =
    unidadeBase === "mm2" ? m2ToMm2(parsedMinDisplay) : Math.max(0, parsedMinDisplay);

  const initialBatchBaseQty =
    categoria === "bobina_area"
      ? calculateCoilAreaMm2(parsedWidth, parsedLenM)
      : Math.max(0, Number.parseFloat(loteQtdDireta.replace(",", ".")) || 0);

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
        unidade_base: unidadeBase,
        cost_bucket: costBucket,
        largura_padrao_cm: categoria === "bobina_area" && parsedWidth > 0 ? parsedWidth : null,
        comprimento_padrao_m:
          categoria === "bobina_area" && parsedLenM > 0 ? parsedLenM : null,
        peso_padrao_g: categoria === "filamento_peso" && parsedPesoG > 0 ? parsedPesoG : null,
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
        payload.initial_batch = {
          codigo_lote: loteCodigo.trim() || "Lote #01",
          data_compra: loteDataCompra,
          supplier_id: loteSupplierId || null,
          fornecedor: supplierName,
          custo_total_pago: totalPago,
          quantidade_inicial: initialBatchBaseQty,
          quantidade_atual: initialBatchBaseQty,
          largura_cm: categoria === "bobina_area" ? parsedWidth : null,
          comprimento_m: categoria === "bobina_area" ? parsedLenM : null,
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
        className="w-full max-w-xl bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-xs font-bold tracking-tight">
                {editingMaterial ? "Editar Insumo Mestre" : "Novo Insumo Mestre"}
              </h3>
              <p className="text-[10px] text-slate-400">
                Catálogo de Matérias-Primas Variáveis, Filamentos 3D e Embalagens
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

          {/* Seleção rápida de Categoria */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
              1. Categoria Operacional do Insumo
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                {
                  id: "bobina_area" as const,
                  title: "Bobinas / Área",
                  sub: "PPF Brilho/Fosco (mm² / m²)",
                },
                {
                  id: "filamento_peso" as const,
                  title: "Filamentos 3D",
                  sub: "PLA / PETG / ABS (gramas)",
                },
                {
                  id: "embalagem_unidade" as const,
                  title: "Embalagens & Kits",
                  sub: "Caixas, Spray, Espátula, Bolha",
                },
              ].map((opt) => {
                const active = categoria === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={Boolean(editingMaterial)}
                    onClick={() => handleCategoryChange(opt.id)}
                    className={`text-left p-2.5 rounded border transition-all ${
                      active
                        ? "border-sky-600 bg-sky-50/70 text-slate-900 ring-1 ring-sky-600"
                        : "border-slate-200 bg-white hover:border-slate-300 text-slate-600"
                    } ${editingMaterial ? "opacity-75 cursor-not-allowed" : ""}`}
                  >
                    <div className="font-bold text-[11px]">{opt.title}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">{opt.sub}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="col-span-2">
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Nome do Insumo *
              </label>
              <input
                type="text"
                required
                placeholder={
                  categoria === "bobina_area"
                    ? "Ex: Bobina PPF TPU Brilho 1.52m"
                    : categoria === "filamento_peso"
                    ? "Ex: Filamento PLA Branco 1.75mm"
                    : "Ex: Caixa Papelão P / Frasco Spray 30ml"
                }
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Código Interno
              </label>
              <input
                type="text"
                placeholder="Ex: INS-PPF-01"
                value={codigo}
                onChange={(e) => setCodigo(e.target.value.toUpperCase())}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Unidade Base
              </label>
              <select
                value={unidadeBase}
                disabled={Boolean(editingMaterial)}
                onChange={(e) => setUnidadeBase(e.target.value as RawMaterialBaseUnit)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white focus:outline-none focus:border-sky-600 disabled:bg-slate-100"
              >
                {categoria === "bobina_area" && (
                  <option value="mm2">mm² (Exibe em m² / cm×m)</option>
                )}
                {categoria === "filamento_peso" && <option value="g">Gramas (g)</option>}
                {categoria === "embalagem_unidade" && (
                  <>
                    <option value="un">Unidades (un)</option>
                    <option value="cm">Centímetros lineares (cm)</option>
                  </>
                )}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Classificação no Pedido
              </label>
              <select
                value={costBucket}
                onChange={(e) => setCostBucket(e.target.value as RawMaterialCostBucket)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white focus:outline-none focus:border-sky-600"
              >
                <option value="material">Matéria-Prima (Produto)</option>
                <option value="packaging">Embalagem / Caixa / Bolha</option>
                <option value="accessories_kit">Kit Acessórios (Espátula/Spray)</option>
                <option value="printing">Impressão / Etiqueta</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Alerta Mínimo ({unidadeBase === "mm2" ? "m²" : unidadeBase})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={estoqueMinDisplay}
                onChange={(e) => setEstoqueMinDisplay(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs font-mono focus:outline-none focus:border-sky-600"
              />
            </div>
          </div>

          {categoria === "bobina_area" && (
            <div className="grid grid-cols-3 gap-2.5 p-2.5 rounded bg-slate-50 border border-slate-200">
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Largura Padrão Bobina (cm)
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
                  Compr. Padrão Bobina (m)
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
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={addInitialBatch}
                  onChange={(e) => setAddInitialBatch(e.target.checked)}
                  className="rounded border-slate-300 text-sky-600"
                />
                <span className="font-bold text-slate-800 text-[11px]">
                  Já registrar o 1º Lote / Entrada de Compra em Estoque PEPS
                </span>
              </label>

              {addInitialBatch && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Código do Lote *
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
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Custo Total Pago (R$) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required={addInitialBatch}
                      placeholder="Ex: 110.00"
                      value={loteCustoTotal}
                      onChange={(e) => setLoteCustoTotal(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                    />
                  </div>

                  {categoria !== "bobina_area" && (
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                        Qtd Inicial ({unidadeBase}) *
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

                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Fornecedor Cadastrado
                    </label>
                    <select
                      value={loteSupplierId}
                      onChange={(e) => setLoteSupplierId(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs"
                    >
                      <option value="">— Opcional —</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.trade_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                      Ou Nome do Fornecedor
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Distribuidora XP"
                      value={loteFornecedorLivre}
                      onChange={(e) => setLoteFornecedorLivre(e.target.value)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs"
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
              placeholder="Especificações de espessura, gramatura, cor ou fornecedor..."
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
