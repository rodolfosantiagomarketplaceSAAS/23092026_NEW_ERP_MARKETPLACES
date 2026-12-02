"use client";

import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  Loader2,
  Pencil,
  Play,
  Plus,
  Search,
  Store,
  Trash2,
} from "lucide-react";
import type {
  InsumosOverviewResponse,
  ListingBomCandidate,
  ProductRecipe,
} from "@/types/insumos";
import { formatBaseQuantity, round2 } from "@/lib/insumos/unit-conversions";
import { ProductRecipeModal } from "./ProductRecipeModal";
import { CloneRecipeModal } from "./CloneRecipeModal";

interface ProductBomTabProps {
  overview: InsumosOverviewResponse;
  onRefresh: () => void;
  onShowToast: (msg: string) => void;
}

function formatBRL(v: number): string {
  return Number(v || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

interface UnifiedBomRow {
  rowKey: string;
  platform: "mercadolivre" | "shopee" | "universal";
  store_key: string | null;
  store_name: string;
  external_listing_id: string | null;
  sku: string | null;
  variation_name: string | null;
  channel_label: string | null;
  title: string;
  thumbnail_url: string | null;
  price: number;
  net_receive_estimate: number;
  sold_quantity: number;
  listingCandidate: ListingBomCandidate | null;
  recipe: ProductRecipe | null;
  bomCost: number;
  estimatedTax: number;
  estimatedNetProfit: number;
  estimatedMarginPct: number;
}

export function ProductBomTab({
  overview,
  onRefresh,
  onShowToast,
}: ProductBomTabProps) {
  const [search, setSearch] = useState("");
  const [storeFilter, setStoreFilter] = useState<string>("all");
  const [filterMode, setFilterMode] = useState<
    "all" | "with_bom" | "without_bom" | "low_margin"
  >("all");

  // Reprocessamento rápido de vendas recentes por período
  const [periodFrom, setPeriodFrom] = useState(() => {
    const d = new Date(Date.now() - 6 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [periodTo, setPeriodTo] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [applyingPeriod, setApplyingPeriod] = useState(false);

  const [recipeModalOpen, setRecipeModalOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<ProductRecipe | null>(null);
  const [targetListing, setTargetListing] = useState<ListingBomCandidate | null>(null);

  const [cloneSourceRecipe, setCloneSourceRecipe] = useState<ProductRecipe | null>(
    null
  );

  const unifiedRows = useMemo<UnifiedBomRow[]>(() => {
    const recipeByListingKey = new Map<string, ProductRecipe>();
    const recipeBySku = new Map<string, ProductRecipe>();
    const matchedRecipeIds = new Set<string>();

    for (const r of overview.recipes) {
      if (!r.ativo) continue;
      if (r.external_listing_id) {
        recipeByListingKey.set(
          `${r.platform}:${r.external_listing_id.toUpperCase()}`,
          r
        );
      }
      if (r.sku) {
        recipeBySku.set(r.sku.toUpperCase(), r);
      }
    }

    const rows: UnifiedBomRow[] = [];

    for (const l of overview.listings) {
      const byListing =
        recipeByListingKey.get(`${l.platform}:${l.external_listing_id.toUpperCase()}`) ??
        null;
      const bySku =
        !byListing && l.sku ? recipeBySku.get(l.sku.toUpperCase()) ?? null : null;
      const matched = byListing ?? bySku;
      if (matched) matchedRecipeIds.add(matched.id);

      const bomCost = matched?.computed_bom_cost ?? 0;
      const estTax = round2(l.price * 0.04);
      const estProfit = round2(l.net_receive_estimate - estTax - bomCost);
      const estMargin = l.price > 0 ? round2((estProfit / l.price) * 100) : 0;

      rows.push({
        rowKey: `listing:${l.platform}:${l.external_listing_id}`,
        platform: l.platform,
        store_key: l.store_key,
        store_name: l.store_name,
        external_listing_id: l.external_listing_id,
        sku: l.sku ?? matched?.sku ?? null,
        variation_name: l.variation_name,
        channel_label: l.channel_label,
        title: l.title,
        thumbnail_url: l.thumbnail_url,
        price: l.price,
        net_receive_estimate: l.net_receive_estimate,
        sold_quantity: l.sold_quantity,
        listingCandidate: l,
        recipe: matched,
        bomCost,
        estimatedTax: estTax,
        estimatedNetProfit: estProfit,
        estimatedMarginPct: estMargin,
      });
    }

    for (const r of overview.recipes) {
      if (matchedRecipeIds.has(r.id)) continue;
      const price = Number(r.preco_venda_referencia ?? 0);
      const net = Number(r.taxa_liquida_referencia ?? round2(price * 0.84));
      const estTax = round2(price * 0.04);
      const estProfit = round2(net - estTax - r.computed_bom_cost);
      const estMargin = price > 0 ? round2((estProfit / price) * 100) : 0;

      rows.push({
        rowKey: `recipe:${r.id}`,
        platform: r.platform,
        store_key: null,
        store_name:
          r.platform === "shopee"
            ? "Shopee"
            : r.platform === "universal"
            ? "Universal SKU"
            : "Mercado Livre",
        external_listing_id: r.external_listing_id,
        sku: r.sku,
        variation_name: null,
        channel_label: null,
        title:
          r.titulo_anuncio_snapshot ||
          r.external_listing_id ||
          r.sku ||
          "Ficha Técnica por SKU",
        thumbnail_url: null,
        price,
        net_receive_estimate: net,
        sold_quantity: 0,
        listingCandidate: null,
        recipe: r,
        bomCost: r.computed_bom_cost,
        estimatedTax: estTax,
        estimatedNetProfit: estProfit,
        estimatedMarginPct: estMargin,
      });
    }

    return rows;
  }, [overview.listings, overview.recipes]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return unifiedRows.filter((row) => {
      if (storeFilter !== "all" && row.store_key !== storeFilter) return false;
      if (filterMode === "with_bom" && !row.recipe) return false;
      if (filterMode === "without_bom" && row.recipe) return false;
      if (
        filterMode === "low_margin" &&
        (!row.recipe || row.price <= 0 || row.estimatedMarginPct >= 15)
      ) {
        return false;
      }

      if (!q) return true;
      return (
        row.title.toLowerCase().includes(q) ||
        (row.external_listing_id || "").toLowerCase().includes(q) ||
        (row.sku || "").toLowerCase().includes(q) ||
        (row.variation_name || "").toLowerCase().includes(q)
      );
    });
  }, [unifiedRows, search, storeFilter, filterMode]);

  async function handleDeleteRecipe(recipe: ProductRecipe) {
    if (!window.confirm("Deseja remover a Ficha Técnica deste anúncio/SKU?")) return;
    const res = await fetch(`/api/insumos/recipes?id=${recipe.id}`, {
      method: "DELETE",
    });
    const json = await res.json();
    if (res.ok && json.success) {
      onShowToast("Ficha Técnica removida.");
      onRefresh();
    }
  }

  async function handleApplyBomToPeriod() {
    setApplyingPeriod(true);
    try {
      const res = await fetch("/api/insumos/consumptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_period",
          date_from: periodFrom,
          date_to: periodTo,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao aplicar BOM nas vendas do período.");
      }
      const c = json.result?.consumed_orders ?? 0;
      const a = json.result?.already_processed_orders ?? 0;
      onShowToast(
        `Processamento concluído: ${c} venda(s) apurada(s) com PEPS (${a} já estavam baixadas).`
      );
      onRefresh();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : "Erro ao processar período.");
    } finally {
      setApplyingPeriod(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Barra de Filtro Multi-Loja + Aplicação Rápida em Vendas Recentes */}
      <div className="bg-white border border-slate-200 rounded p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 mr-1">
            <Store className="w-3.5 h-3.5 text-sky-600" />
            Loja:
          </span>
          <button
            type="button"
            onClick={() => setStoreFilter("all")}
            className={`px-2.5 py-1 rounded text-[11px] font-semibold ${
              storeFilter === "all"
                ? "bg-sky-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            Todas as Lojas
          </button>
          {(overview.stores ?? []).map((st) => (
            <button
              key={st.store_key}
              type="button"
              onClick={() => setStoreFilter(st.store_key)}
              className={`px-2.5 py-1 rounded text-[11px] font-semibold ${
                storeFilter === st.store_key
                  ? "bg-sky-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {st.account_name}
            </button>
          ))}
        </div>

        {/* Aplicar BOM retroativamente nas vendas de um período (idempotente) */}
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
          <span className="text-[10px] font-bold text-slate-600">
            Apurar Vendas do Período:
          </span>
          <input
            type="date"
            value={periodFrom}
            onChange={(e) => setPeriodFrom(e.target.value)}
            className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-[11px]"
          />
          <span className="text-slate-400">a</span>
          <input
            type="date"
            value={periodTo}
            onChange={(e) => setPeriodTo(e.target.value)}
            className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-[11px]"
          />
          <button
            type="button"
            disabled={applyingPeriod || overview.recipes.length === 0}
            onClick={handleApplyBomToPeriod}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold"
            title="Aplica as Fichas Técnicas ativas nas vendas válidas deste intervalo sem duplicar pedidos já baixados"
          >
            {applyingPeriod ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Play className="w-3 h-3" />
            )}
            Aplicar BOM
          </button>
        </div>
      </div>

      {/* Barra de Busca, Status e Nova Receita */}
      <div className="bg-white border border-slate-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              placeholder="Buscar anúncio, variação, MLB, ID Shopee ou SKU..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {[
              { id: "all" as const, label: `Todos (${unifiedRows.length})` },
              {
                id: "with_bom" as const,
                label: `Com BOM (${unifiedRows.filter((r) => r.recipe).length})`,
              },
              {
                id: "without_bom" as const,
                label: `Sem BOM (${unifiedRows.filter((r) => !r.recipe).length})`,
              },
              { id: "low_margin" as const, label: "Margem < 15%" },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterMode(f.id)}
                className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                  filterMode === f.id
                    ? "bg-[#0F172A] text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          disabled={overview.materials.length === 0}
          onClick={() => {
            setEditingRecipe(null);
            setTargetListing(null);
            setRecipeModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-bold"
        >
          <Plus className="w-3.5 h-3.5" />
          + Nova Ficha Técnica (Busca / SKU)
        </button>
      </div>

      {overview.materials.length === 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-900 font-medium">
          Cadastre primeiro seus insumos na aba{" "}
          <strong>Insumos &amp; Lotes</strong> para montar as Fichas Técnicas dos anúncios.
        </div>
      )}

      {/* Tabela de Anúncios, Custos de Insumos e Margem Líquida Estimada */}
      <div className="bg-white border border-slate-200 rounded shadow-2xs overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs min-w-[1050px] tabular-nums">
          <thead>
            <tr className="bg-slate-900 text-slate-200 uppercase text-[10px] font-bold tracking-wider">
              <th className="py-2.5 px-3 min-w-[300px]">Anúncio / Variação / SKU</th>
              <th className="py-2.5 px-3 min-w-[280px]">
                Composição da Ficha Técnica (1 un vendida)
              </th>
              <th className="py-2.5 px-3 text-right">Preço Venda</th>
              <th className="py-2.5 px-3 text-right">Custo Insumos (PEPS)</th>
              <th className="py-2.5 px-3 text-right">Lucro &amp; Margem Est.</th>
              <th className="py-2.5 px-3 text-right">Ações</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100">
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-slate-500">
                  <FileSpreadsheet className="w-7 h-7 text-slate-300 mx-auto mb-1.5" />
                  Nenhum anúncio ou Ficha Técnica encontrada para o filtro selecionado.
                </td>
              </tr>
            ) : (
              filteredRows.slice(0, 300).map((row) => (
                <tr key={row.rowKey} className="hover:bg-slate-50/90 transition-colors">
                  <td className="py-2.5 px-3 align-top">
                    <div className="flex items-start gap-2.5">
                      {row.thumbnail_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={row.thumbnail_url}
                          alt={row.title}
                          className="w-9 h-9 rounded border border-slate-200 object-cover shrink-0 bg-white"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded border border-slate-200 bg-slate-100 flex items-center justify-center text-slate-400 text-[10px] font-bold shrink-0">
                          BOM
                        </div>
                      )}
                      <div className="min-w-0">
                        <div
                          className="font-semibold text-slate-900 leading-snug line-clamp-2"
                          title={row.title}
                        >
                          {row.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] font-mono text-slate-500">
                          <span
                            className={`px-1.5 py-0.2 rounded font-sans font-bold text-[9px] ${
                              row.platform === "shopee"
                                ? "bg-orange-100 text-orange-800"
                                : row.platform === "universal"
                                ? "bg-slate-200 text-slate-700"
                                : "bg-amber-100 text-amber-900"
                            }`}
                          >
                            {row.store_name}
                          </span>
                          {row.channel_label && (
                            <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 font-sans font-semibold text-[9px]">
                              {row.channel_label}
                            </span>
                          )}
                          {row.external_listing_id && (
                            <span className="font-bold text-slate-700">
                              {row.external_listing_id}
                            </span>
                          )}
                          {row.variation_name && (
                            <span className="text-sky-800 font-sans font-semibold">
                              • {row.variation_name}
                            </span>
                          )}
                          {row.sku && <span>• SKU: {row.sku}</span>}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="py-2.5 px-3 align-top">
                    {row.recipe ? (
                      <div className="flex flex-wrap gap-1">
                        {row.recipe.items.map((it) => {
                          const mat = it.raw_material;
                          const labelMedida =
                            it.modo_medida === "corte_retangular" &&
                            it.largura_cm &&
                            it.comprimento_cm
                              ? `${it.largura_cm}×${it.comprimento_cm}cm`
                              : mat
                              ? formatBaseQuantity(it.quantidade_base, mat.unidade_base, {
                                  compact: true,
                                })
                              : `${it.quantidade_base}`;
                          return (
                            <span
                              key={it.id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] text-slate-700"
                            >
                              <strong className="text-slate-900">
                                {mat?.nome || "Insumo"}:
                              </strong>
                              <span className="font-mono">{labelMedida}</span>
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400 italic">
                        Sem Ficha Técnica vinculada
                      </span>
                    )}
                  </td>

                  <td className="py-2.5 px-3 text-right align-top font-mono whitespace-nowrap">
                    {row.price > 0 ? (
                      <>
                        <div className="font-bold text-slate-900">
                          {formatBRL(row.price)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          Líq. {formatBRL(row.net_receive_estimate)}
                        </div>
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>

                  <td className="py-2.5 px-3 text-right align-top font-mono whitespace-nowrap">
                    {row.recipe ? (
                      <div>
                        <span className="inline-flex items-center gap-1 font-black text-slate-900">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          {formatBRL(row.bomCost)}
                        </span>
                        <div className="text-[9px] text-slate-400">
                          {row.recipe.items.length} item(ns) PEPS
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>

                  <td className="py-2.5 px-3 text-right align-top font-mono whitespace-nowrap">
                    {row.recipe && row.price > 0 ? (
                      <div>
                        <div
                          className={`font-black ${
                            row.estimatedNetProfit >= 0
                              ? "text-emerald-700"
                              : "text-rose-700"
                          }`}
                        >
                          {formatBRL(row.estimatedNetProfit)}
                        </div>
                        <div
                          className={`text-[10px] font-bold ${
                            row.estimatedMarginPct >= 20
                              ? "text-emerald-700"
                              : row.estimatedMarginPct >= 10
                              ? "text-amber-700"
                              : "text-rose-700"
                          }`}
                        >
                          {row.estimatedMarginPct.toFixed(1)}% margem
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>

                  <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      {row.recipe ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRecipe(row.recipe);
                              setTargetListing(row.listingCandidate);
                              setRecipeModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:border-sky-600 hover:text-sky-700 text-[11px] font-semibold text-slate-700"
                          >
                            <Pencil className="w-3 h-3" />
                            Editar
                          </button>

                          <button
                            type="button"
                            onClick={() => setCloneSourceRecipe(row.recipe)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:border-emerald-600 hover:text-emerald-700 text-[11px] font-semibold text-slate-700"
                            title="Clonar esta Ficha Técnica para outros anúncios semelhantes"
                          >
                            <Copy className="w-3 h-3" />
                            Clonar
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteRecipe(row.recipe!)}
                            className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Excluir Ficha Técnica"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={overview.materials.length === 0}
                          onClick={() => {
                            setEditingRecipe(null);
                            setTargetListing(row.listingCandidate);
                            setRecipeModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-[11px] font-semibold"
                        >
                          <Plus className="w-3 h-3" />
                          Montar BOM
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <ProductRecipeModal
        open={recipeModalOpen}
        materials={overview.materials}
        existingRecipes={overview.recipes}
        listings={overview.listings}
        editingRecipe={editingRecipe}
        targetListing={targetListing}
        onClose={() => setRecipeModalOpen(false)}
        onSaved={() => {
          onShowToast("Ficha Técnica salva e vinculada à baixa PEPS automática!");
          onRefresh();
        }}
      />

      <CloneRecipeModal
        open={Boolean(cloneSourceRecipe)}
        sourceRecipe={cloneSourceRecipe}
        listings={overview.listings}
        onClose={() => setCloneSourceRecipe(null)}
        onCloned={(count) => {
          onShowToast(`Ficha Técnica clonada para ${count} anúncio(s) com sucesso!`);
          onRefresh();
        }}
      />
    </div>
  );
}
