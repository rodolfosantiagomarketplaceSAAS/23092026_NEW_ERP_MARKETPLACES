"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  FileSpreadsheet,
  Link2,
  Loader2,
  Plus,
  Scissors,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type {
  ListingBomCandidate,
  ProductRecipe,
  RawMaterial,
  RecipeMeasureMode,
  RecipePlatform,
} from "@/types/insumos";
import {
  calculateRecipeItemBaseQuantity,
  formatBaseQuantity,
  mm2ToM2,
  round2,
} from "@/lib/insumos/unit-conversions";

interface DraftBomLine {
  key: string;
  raw_material_id: string;
  modo_medida: RecipeMeasureMode;
  largura_cm: string;
  comprimento_cm: string;
  quantidade_direta: string;
  multiplicador_pecas: string;
  perda_pct: string;
}

interface ProductRecipeModalProps {
  open: boolean;
  materials: RawMaterial[];
  existingRecipes: ProductRecipe[];
  listings?: ListingBomCandidate[];
  editingRecipe: ProductRecipe | null;
  targetListing: ListingBomCandidate | null;
  onClose: () => void;
  onSaved: () => void;
}

function formatBRL(v: number): string {
  return Number(v || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function makeDefaultDraftLine(mat: RawMaterial): DraftBomLine {
  const isCoil = mat.unidade_base === "mm2";
  const isLinearCm = mat.unidade_base === "cm";
  const isLiquidMl = mat.unidade_base === "ml";
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    raw_material_id: mat.id,
    modo_medida: isCoil
      ? "corte_retangular"
      : isLinearCm
      ? "comprimento_linear"
      : "direto",
    largura_cm: isCoil ? "20" : "",
    comprimento_cm: isCoil ? "100" : isLinearCm ? "50" : "",
    quantidade_direta:
      mat.unidade_base === "g"
        ? "80"
        : isLiquidMl
        ? "30"
        : isLinearCm
        ? "50"
        : isCoil
        ? "0.20"
        : "1",
    multiplicador_pecas: "1",
    perda_pct: String(mat.perda_padrao_pct ?? 0),
  };
}

export function ProductRecipeModal({
  open,
  materials,
  existingRecipes,
  listings = [],
  editingRecipe,
  targetListing,
  onClose,
  onSaved,
}: ProductRecipeModalProps) {
  const activeMaterials = useMemo(
    () => materials.filter((m) => m.ativo),
    [materials]
  );
  const materialsById = useMemo(
    () => new Map(materials.map((m) => [m.id, m])),
    [materials]
  );

  const [listingSearch, setListingSearch] = useState("");
  const [selectedCandidate, setSelectedCandidate] = useState<ListingBomCandidate | null>(
    null
  );
  const [applyToSiblings, setApplyToSiblings] = useState(true);

  const [platform, setPlatform] = useState<RecipePlatform>("mercadolivre");
  const [externalListingId, setExternalListingId] = useState("");
  const [sku, setSku] = useState("");
  const [tituloSnapshot, setTituloSnapshot] = useState("");
  const [precoRef, setPrecoRef] = useState("0");
  const [repasseLiquidoRef, setRepasseLiquidoRef] = useState("0");
  const [taxSimPct, setTaxSimPct] = useState("4");
  const [syncCostTemplate, setSyncCostTemplate] = useState(true);
  const [notas, setNotas] = useState("");
  const [lines, setLines] = useState<DraftBomLine[]>([]);
  const [copySourceId, setCopySourceId] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCopySourceId("");
    setListingSearch("");
    setApplyToSiblings(true);
    setSelectedCandidate(targetListing);

    if (editingRecipe) {
      setPlatform(editingRecipe.platform);
      setExternalListingId(editingRecipe.external_listing_id || "");
      setSku(editingRecipe.sku || targetListing?.sku || "");
      setTituloSnapshot(
        editingRecipe.titulo_anuncio_snapshot || targetListing?.title || ""
      );
      const p = targetListing?.price ?? editingRecipe.preco_venda_referencia ?? 0;
      const net =
        targetListing?.net_receive_estimate ??
        editingRecipe.taxa_liquida_referencia ??
        round2(p * 0.84);
      setPrecoRef(String(p));
      setRepasseLiquidoRef(String(net));
      setNotas(editingRecipe.notas || "");
      setLines(
        editingRecipe.items.map((it, idx) => {
          const mat = materialsById.get(it.raw_material_id);
          const directVal =
            mat?.unidade_base === "mm2"
              ? String(mm2ToM2(it.quantidade_base))
              : String(it.quantidade_base / Math.max(1, it.multiplicador_pecas || 1));
          return {
            key: `${it.id || idx}`,
            raw_material_id: it.raw_material_id,
            modo_medida: it.modo_medida,
            largura_cm: it.largura_cm ? String(it.largura_cm) : "",
            comprimento_cm: it.comprimento_cm ? String(it.comprimento_cm) : "",
            quantidade_direta: directVal,
            multiplicador_pecas: String(it.multiplicador_pecas || 1),
            perda_pct: String(it.perda_pct || 0),
          };
        })
      );
    } else if (targetListing) {
      applyListingSelection(targetListing);
      setNotas("");
      setLines(activeMaterials[0] ? [makeDefaultDraftLine(activeMaterials[0])] : []);
    } else {
      setPlatform("mercadolivre");
      setExternalListingId("");
      setSku("");
      setTituloSnapshot("");
      setPrecoRef("0");
      setRepasseLiquidoRef("0");
      setNotas("");
      setLines(activeMaterials[0] ? [makeDefaultDraftLine(activeMaterials[0])] : []);
    }
  }, [open, editingRecipe, targetListing, activeMaterials, materialsById]);

  function applyListingSelection(item: ListingBomCandidate) {
    setSelectedCandidate(item);
    setPlatform(item.platform);
    setExternalListingId(item.external_listing_id);
    setSku(item.sku || "");
    setTituloSnapshot(
      item.variation_name ? `${item.title} — ${item.variation_name}` : item.title
    );
    setPrecoRef(String(item.price));
    setRepasseLiquidoRef(String(item.net_receive_estimate));
    setListingSearch("");
  }

  const searchSuggestions = useMemo(() => {
    const q = listingSearch.trim().toLowerCase();
    if (!q || listings.length === 0) return [];
    return listings
      .filter(
        (l) =>
          l.title.toLowerCase().includes(q) ||
          l.external_listing_id.toLowerCase().includes(q) ||
          (l.sku || "").toLowerCase().includes(q) ||
          (l.variation_name || "").toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [listings, listingSearch]);

  if (!open) return null;

  function handleAddLine() {
    const firstMat = activeMaterials[0];
    if (!firstMat) return;
    setLines((prev) => [...prev, makeDefaultDraftLine(firstMat)]);
  }

  function handleRemoveLine(key: string) {
    setLines((prev) => prev.filter((l) => l.key !== key));
  }

  function handleChangeMaterial(key: string, nextMatId: string) {
    const mat = materialsById.get(nextMatId);
    if (!mat) return;
    const fresh = makeDefaultDraftLine(mat);
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...fresh, key: l.key } : l))
    );
  }

  function updateLine(key: string, patch: Partial<DraftBomLine>) {
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, ...patch } : l))
    );
  }

  function handleImportFromAnotherRecipe(recipeId: string) {
    setCopySourceId(recipeId);
    const src = existingRecipes.find((r) => r.id === recipeId);
    if (!src) return;
    setLines(
      src.items.map((it, idx) => {
        const mat = materialsById.get(it.raw_material_id);
        const directVal =
          mat?.unidade_base === "mm2"
            ? String(mm2ToM2(it.quantidade_base))
            : String(it.quantidade_base / Math.max(1, it.multiplicador_pecas || 1));
        return {
          key: `copied-${idx}-${Date.now()}`,
          raw_material_id: it.raw_material_id,
          modo_medida: it.modo_medida,
          largura_cm: it.largura_cm ? String(it.largura_cm) : "",
          comprimento_cm: it.comprimento_cm ? String(it.comprimento_cm) : "",
          quantidade_direta: directVal,
          multiplicador_pecas: String(it.multiplicador_pecas || 1),
          perda_pct: String(it.perda_pct || 0),
        };
      })
    );
  }

  const computedLines = lines.map((line) => {
    const mat = materialsById.get(line.raw_material_id);
    const w = Number.parseFloat(line.largura_cm.replace(",", ".")) || 0;
    const l = Number.parseFloat(line.comprimento_cm.replace(",", ".")) || 0;
    const d = Number.parseFloat(line.quantidade_direta.replace(",", ".")) || 0;
    const mult = Math.max(
      0.01,
      Number.parseFloat(line.multiplicador_pecas.replace(",", ".")) || 1
    );
    const perda = Math.max(0, Number.parseFloat(line.perda_pct.replace(",", ".")) || 0);

    const baseQty = mat
      ? calculateRecipeItemBaseQuantity({
          unidadeBase: mat.unidade_base,
          modoMedida: line.modo_medida,
          larguraCm: w,
          comprimentoCm: l,
          quantidadeDireta: d,
          multiplicadorPecas: mult,
          perdaPct: perda,
          larguraPadraoInsumoCm: mat.largura_padrao_cm,
        })
      : 0;

    const unitCost = Number(mat?.custo_unitario_vigente ?? 0);
    const lineCost = round2(baseQty * unitCost);

    return {
      line,
      mat,
      w,
      l,
      mult,
      perda,
      baseQty,
      lineCost,
    };
  });

  const totalBomCost = round2(
    computedLines.reduce((acc, c) => acc + c.lineCost, 0)
  );
  const parsedPrice = Number.parseFloat(precoRef.replace(",", ".")) || 0;
  const parsedNetReceive = Number.parseFloat(repasseLiquidoRef.replace(",", ".")) || 0;
  const parsedTaxPct = Number.parseFloat(taxSimPct.replace(",", ".")) || 0;
  const simTaxAmount = round2(parsedPrice * (parsedTaxPct / 100));
  const simNetProfit = round2(parsedNetReceive - simTaxAmount - totalBomCost);
  const simMarginPct = parsedPrice > 0 ? round2((simNetProfit / parsedPrice) * 100) : 0;

  const activeSiblings = selectedCandidate?.sibling_listing_ids ?? [];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      if (computedLines.length === 0) {
        throw new Error("Adicione pelo menos 1 insumo na Ficha Técnica.");
      }
      if (computedLines.some((c) => c.baseQty <= 0)) {
        throw new Error("Preencha medidas/quantidades maiores que zero em todos os insumos.");
      }

      const res = await fetch("/api/insumos/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingRecipe?.id ?? null,
          platform,
          external_listing_id: externalListingId.trim() || null,
          variation_id: "",
          sku: sku.trim() || null,
          titulo_anuncio_snapshot: tituloSnapshot.trim() || null,
          preco_venda_referencia: parsedPrice > 0 ? parsedPrice : null,
          taxa_liquida_referencia: parsedNetReceive > 0 ? parsedNetReceive : null,
          ativo: true,
          sync_cost_template: syncCostTemplate,
          also_apply_to_siblings:
            applyToSiblings && activeSiblings.length > 0 ? activeSiblings : [],
          notas: notas.trim() || null,
          items: computedLines.map((c, idx) => ({
            raw_material_id: c.line.raw_material_id,
            modo_medida: c.line.modo_medida,
            largura_cm:
              c.line.modo_medida === "corte_retangular" && c.w > 0 ? c.w : null,
            comprimento_cm:
              (c.line.modo_medida === "corte_retangular" ||
                c.line.modo_medida === "comprimento_linear") &&
              c.l > 0
                ? c.l
                : null,
            multiplicador_pecas: c.mult,
            perda_pct: c.perda,
            quantidade_base: c.baseQty,
            ordem: idx,
          })),
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao salvar Ficha Técnica.");
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar Ficha Técnica.");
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
        className="w-full max-w-3xl bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[93vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-xs font-bold tracking-tight">
                {editingRecipe
                  ? "Editar Ficha Técnica (Composição BOM)"
                  : "Configurar Ficha Técnica do Anúncio / SKU"}
              </h3>
              <p className="text-[10px] text-slate-400">
                Defina os insumos e medidas exatas consumidas a cada 1 unidade vendida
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

        <form onSubmit={handleSubmit} className="p-4 space-y-4 text-xs overflow-y-auto">
          {error && (
            <div className="p-2.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium">
              {error}
            </div>
          )}

          {/* Buscador Autocomplete de Anúncios (elimina digitação manual de MLB) */}
          {!targetListing && !editingRecipe && listings.length > 0 && (
            <div className="relative">
              <label className="block text-[11px] font-bold text-slate-800 mb-1">
                Busca Rápida de Anúncio Sincronizado (ML / Shopee)
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  placeholder="Digite título do anúncio, MLB, ID Shopee ou SKU para preencher tudo automaticamente..."
                  value={listingSearch}
                  onChange={(e) => setListingSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 border border-sky-300 bg-sky-50/40 rounded text-xs focus:outline-none focus:border-sky-600"
                />
              </div>

              {searchSuggestions.length > 0 && (
                <div className="absolute z-20 mt-1 w-full bg-white border border-slate-300 rounded shadow-xl divide-y divide-slate-100 max-h-60 overflow-y-auto">
                  {searchSuggestions.map((sug) => (
                    <button
                      key={`${sug.platform}:${sug.external_listing_id}`}
                      type="button"
                      onClick={() => applyListingSelection(sug)}
                      className="w-full text-left px-3 py-2 hover:bg-sky-50 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          {sug.title}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {sug.store_name} • {sug.external_listing_id}
                          {sug.channel_label ? ` (${sug.channel_label})` : ""}
                          {sug.sku ? ` • SKU: ${sug.sku}` : ""}
                        </div>
                      </div>
                      <span className="font-mono font-bold text-emerald-700 shrink-0">
                        {formatBRL(sug.price)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Identificação do Anúncio ou SKU */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 bg-slate-50 border border-slate-200 rounded p-3">
            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                Plataforma
              </label>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as RecipePlatform)}
                className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs"
              >
                <option value="mercadolivre">Mercado Livre</option>
                <option value="shopee">Shopee</option>
                <option value="universal">Universal (por SKU)</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                Código Anúncio (MLB / ID)
              </label>
              <input
                type="text"
                placeholder="Ex: MLB34928172"
                value={externalListingId}
                onChange={(e) => setExternalListingId(e.target.value.toUpperCase())}
                className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                SKU (Opcional / Fallback)
              </label>
              <input
                type="text"
                placeholder="Ex: PPF-CONCHA-4P"
                value={sku}
                onChange={(e) => setSku(e.target.value.toUpperCase())}
                className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                Copiar de outro anúncio
              </label>
              <div className="relative">
                <Copy className="w-3 h-3 text-slate-400 absolute left-2 top-2" />
                <select
                  value={copySourceId}
                  onChange={(e) => handleImportFromAnotherRecipe(e.target.value)}
                  className="w-full pl-6 pr-2 py-1.5 bg-white border border-slate-300 rounded text-[11px]"
                >
                  <option value="">Selecionar receita...</option>
                  {existingRecipes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.external_listing_id || r.sku} —{" "}
                      {(r.titulo_anuncio_snapshot || "Receita").slice(0, 32)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="sm:col-span-4">
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                Título de Referência do Anúncio / Produto
              </label>
              <input
                type="text"
                placeholder="Ex: Kit PPF Película Protetora Brilho + Espátula + Solução 30ml"
                value={tituloSnapshot}
                onChange={(e) => setTituloSnapshot(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs"
              />
            </div>

            {/* Par Clássico + Premium automático */}
            {activeSiblings.length > 0 && (
              <div className="sm:col-span-4 pt-1">
                <label className="flex items-center gap-2 p-2 rounded bg-sky-50 border border-sky-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={applyToSiblings}
                    onChange={(e) => setApplyToSiblings(e.target.checked)}
                    className="rounded border-sky-400 text-sky-600"
                  />
                  <Link2 className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                  <span className="text-[11px] text-sky-950 font-medium">
                    Aplicar automaticamente esta mesma Ficha Técnica ao anúncio irmão (Clássico/Premium:{" "}
                    <strong className="font-mono">{activeSiblings.join(", ")}</strong>) para não configurar duas vezes
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Itens da Composição (BOM) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-800">
                Insumos Necessários para Produzir e Expedir 1 Unidade Vendida
              </span>
              <button
                type="button"
                onClick={handleAddLine}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                Adicionar Insumo
              </button>
            </div>

            <div className="space-y-2">
              {computedLines.map(({ line, mat, baseQty, lineCost }, index) => {
                const isCoilArea = mat?.unidade_base === "mm2";
                const isLinearCm = mat?.unidade_base === "cm";

                return (
                  <div
                    key={line.key}
                    className="p-2.5 rounded border border-slate-200 bg-white hover:border-slate-300 space-y-2"
                  >
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="flex-1 min-w-[200px]">
                        <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                          #{index + 1} Insumo *
                        </label>
                        <select
                          value={line.raw_material_id}
                          onChange={(e) => handleChangeMaterial(line.key, e.target.value)}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs bg-white font-medium"
                        >
                          {activeMaterials.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.nome} (
                              {m.unidade_base === "mm2"
                                ? "Bobina m²"
                                : m.unidade_base === "ml"
                                ? "Líquido ml"
                                : m.unidade_base}
                              )
                            </option>
                          ))}
                        </select>
                      </div>

                      {isCoilArea && (
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                            Modo de Medida
                          </label>
                          <select
                            value={line.modo_medida}
                            onChange={(e) =>
                              updateLine(line.key, {
                                modo_medida: e.target.value as RecipeMeasureMode,
                              })
                            }
                            className="px-2 py-1.5 border border-slate-300 rounded text-xs bg-white"
                          >
                            <option value="corte_retangular">Corte L × C (cm)</option>
                            <option value="direto">Área Direta (m²)</option>
                          </select>
                        </div>
                      )}

                      {line.modo_medida === "corte_retangular" ? (
                        <>
                          <div className="w-24">
                            <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                              Largura (cm)
                            </label>
                            <input
                              type="number"
                              step="0.1"
                              min="0.1"
                              value={line.largura_cm}
                              onChange={(e) =>
                                updateLine(line.key, { largura_cm: e.target.value })
                              }
                              className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                            />
                          </div>
                          <div className="pb-2 text-slate-400 font-bold">×</div>
                          <div className="w-24">
                            <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                              Compr. (cm)
                            </label>
                            <input
                              type="number"
                              step="0.1"
                              min="0.1"
                              value={line.comprimento_cm}
                              onChange={(e) =>
                                updateLine(line.key, { comprimento_cm: e.target.value })
                              }
                              className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                            />
                          </div>
                        </>
                      ) : line.modo_medida === "comprimento_linear" || isLinearCm ? (
                        <div className="w-28">
                          <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                            Compr. (cm)
                          </label>
                          <input
                            type="number"
                            step="0.1"
                            min="0.1"
                            value={line.comprimento_cm}
                            onChange={(e) =>
                              updateLine(line.key, { comprimento_cm: e.target.value })
                            }
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                          />
                        </div>
                      ) : (
                        <div className="w-28">
                          <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                            Qtd ({mat?.unidade_base === "mm2" ? "m²" : mat?.unidade_base})
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={line.quantidade_direta}
                            onChange={(e) =>
                              updateLine(line.key, { quantidade_direta: e.target.value })
                            }
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                          />
                        </div>
                      )}

                      <div className="w-16">
                        <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                          Mult.
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="1"
                          value={line.multiplicador_pecas}
                          onChange={(e) =>
                            updateLine(line.key, { multiplicador_pecas: e.target.value })
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono text-center"
                        />
                      </div>

                      {isCoilArea && (
                        <div className="w-20">
                          <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                            Perda (%)
                          </label>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            max="50"
                            value={line.perda_pct}
                            onChange={(e) =>
                              updateLine(line.key, { perda_pct: e.target.value })
                            }
                            className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono text-center"
                          />
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={computedLines.length <= 1}
                        onClick={() => handleRemoveLine(line.key)}
                        className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30"
                        title="Remover insumo"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {mat && (
                      <div className="flex items-center justify-between text-[10px] text-slate-500 pt-1 border-t border-slate-100 font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Scissors className="w-3 h-3 text-slate-400" />
                          Consumo convertido:{" "}
                          <strong className="text-slate-800">
                            {formatBaseQuantity(baseQty, mat.unidade_base, { compact: true })}
                          </strong>
                        </span>
                        <span className="font-bold text-slate-900">
                          Custo item: {formatBRL(lineCost)}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Simulador de Custo Real de Produção vs Margem Líquida do Anúncio */}
          <div className="rounded bg-slate-50 border border-slate-200 p-3 space-y-2.5 tabular-nums">
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Preço Venda Anúncio (R$)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={precoRef}
                  onChange={(e) => setPrecoRef(e.target.value)}
                  className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Repasse Pós-Taxas/Frete (R$)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={repasseLiquidoRef}
                  onChange={(e) => setRepasseLiquidoRef(e.target.value)}
                  className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-1">
                  Imposto Simulado (%)
                </label>
                <input
                  type="number"
                  step="0.1"
                  value={taxSimPct}
                  onChange={(e) => setTaxSimPct(e.target.value)}
                  className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
              <div>
                <div className="text-[10px] uppercase font-bold text-slate-500">
                  Custo Total de Insumos (PEPS Vigente)
                </div>
                <div className="text-base font-black font-mono text-slate-900">
                  {formatBRL(totalBomCost)}
                </div>
              </div>

              {parsedPrice > 0 && (
                <div className="text-right">
                  <div className="text-[10px] uppercase font-bold text-slate-500">
                    Lucro &amp; Margem Líquida Estimada
                  </div>
                  <div
                    className={`text-base font-black font-mono ${
                      simNetProfit >= 0 ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    {formatBRL(simNetProfit)} ({simMarginPct.toFixed(1)}%)
                  </div>
                </div>
              )}
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={syncCostTemplate}
              onChange={(e) => setSyncCostTemplate(e.target.checked)}
              className="rounded border-slate-300 text-sky-600"
            />
            <span className="text-[11px] text-slate-600">
              Sincronizar também este custo nos templates padrão de vendas futuras deste anúncio
            </span>
          </label>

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
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              Salvar Ficha Técnica
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
