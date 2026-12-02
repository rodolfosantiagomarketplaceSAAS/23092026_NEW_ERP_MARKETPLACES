"use client";

import React, { useMemo, useState } from "react";
import { Check, Copy, Loader2, Search, X } from "lucide-react";
import type { ListingBomCandidate, ProductRecipe } from "@/types/insumos";

interface CloneRecipeModalProps {
  open: boolean;
  sourceRecipe: ProductRecipe | null;
  listings: ListingBomCandidate[];
  onClose: () => void;
  onCloned: (count: number) => void;
}

export function CloneRecipeModal({
  open,
  sourceRecipe,
  listings,
  onClose,
  onCloned,
}: CloneRecipeModalProps) {
  const [search, setSearch] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const availableTargets = useMemo(() => {
    if (!sourceRecipe) return [];
    const q = search.trim().toLowerCase();
    return listings.filter((l) => {
      if (
        sourceRecipe.external_listing_id &&
        l.external_listing_id.toUpperCase() ===
          sourceRecipe.external_listing_id.toUpperCase() &&
        l.platform === sourceRecipe.platform
      ) {
        return false;
      }
      if (!q) return true;
      return (
        l.title.toLowerCase().includes(q) ||
        l.external_listing_id.toLowerCase().includes(q) ||
        (l.sku || "").toLowerCase().includes(q)
      );
    });
  }, [listings, sourceRecipe, search]);

  if (!open || !sourceRecipe) return null;

  function toggleTarget(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleCloneSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceRecipe || selectedKeys.size === 0) return;
    setBusy(true);
    setError(null);

    try {
      const chosen = listings.filter((l) =>
        selectedKeys.has(`${l.platform}:${l.external_listing_id}`)
      );

      const res = await fetch("/api/insumos/recipes/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_recipe_id: sourceRecipe.id,
          targets: chosen.map((c) => ({
            platform: c.platform,
            external_listing_id: c.external_listing_id,
            variation_id: "",
            sku: c.sku,
            titulo_anuncio_snapshot: c.title,
            preco_venda_referencia: c.price,
            taxa_liquida_referencia: c.net_receive_estimate,
          })),
          sync_cost_template: true,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao clonar Ficha Técnica.");
      }

      setSelectedKeys(new Set());
      onCloned(Number(json.cloned_count || chosen.length));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao clonar receita.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-white border border-slate-300 rounded shadow-2xl overflow-hidden max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-[#0F172A] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Copy className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-xs font-bold tracking-tight">
                Clonar Ficha Técnica para Anúncios Semelhantes
              </h3>
              <p className="text-[10px] text-slate-400 truncate max-w-md">
                Origem: {sourceRecipe.external_listing_id || sourceRecipe.sku} (
                {sourceRecipe.items.length} insumo(s))
              </p>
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

        <form onSubmit={handleCloneSubmit} className="p-4 space-y-3 text-xs flex-1 flex flex-col min-h-0">
          {error && (
            <div className="p-2 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px]">
              {error}
            </div>
          )}

          <div className="relative shrink-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              placeholder="Filtrar anúncios de destino por título, MLB ou SKU..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
            />
          </div>

          <div className="flex-1 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100 min-h-[220px]">
            {availableTargets.length === 0 ? (
              <div className="p-8 text-center text-slate-500">
                Nenhum anúncio encontrado para o filtro informado.
              </div>
            ) : (
              availableTargets.slice(0, 200).map((item) => {
                const key = `${item.platform}:${item.external_listing_id}`;
                const checked = selectedKeys.has(key);
                return (
                  <label
                    key={key}
                    className={`flex items-center gap-2.5 px-3 py-2 cursor-pointer transition-colors ${
                      checked ? "bg-sky-50/70" : "hover:bg-slate-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTarget(key)}
                      className="rounded border-slate-300 text-sky-600"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-slate-800 truncate">{item.title}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {item.external_listing_id}
                        {item.sku ? ` • SKU: ${item.sku}` : ""} • {item.store_name}
                      </div>
                    </div>
                  </label>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200 shrink-0">
            <span className="text-[11px] font-semibold text-slate-600">
              {selectedKeys.size} anúncio(s) selecionado(s)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy || selectedKeys.size === 0}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-semibold"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                Clonar Receita
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
