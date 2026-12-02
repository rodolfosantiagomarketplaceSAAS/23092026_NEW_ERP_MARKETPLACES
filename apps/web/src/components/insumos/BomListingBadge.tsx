"use client";

import React from "react";
import { FileSpreadsheet, Plus } from "lucide-react";
import type { ProductRecipe } from "@/types/insumos";

interface BomListingBadgeProps {
  recipe: ProductRecipe | null;
  saleQuantity?: number;
  onClick: () => void;
}

function formatBRL(v: number) {
  return Number(v || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export function BomListingBadge({
  recipe,
  saleQuantity = 1,
  onClick,
}: BomListingBadgeProps) {
  if (!recipe) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold text-slate-600 hover:text-sky-700 bg-slate-50 hover:bg-sky-50 border border-dashed border-slate-300 hover:border-sky-400 transition-colors"
        title="Configurar Ficha Técnica (BOM) de insumos e embalagens para este anúncio"
      >
        <Plus className="w-2.5 h-2.5 text-sky-600" />
        Ficha Técnica (BOM)
      </button>
    );
  }

  const mult = Math.max(1, saleQuantity);
  const totalCost = recipe.computed_bom_cost * mult;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 transition-colors text-left"
      title={`Ficha Técnica ativa (${recipe.items.length} insumo(s)) — clique para ver ou editar`}
    >
      <FileSpreadsheet className="w-3 h-3 text-emerald-600 shrink-0" />
      <span>BOM PEPS</span>
      <span className="font-mono font-bold text-emerald-800">
        • {formatBRL(totalCost)}
      </span>
      <span className="text-[9px] text-emerald-700">
        ({recipe.items.length})
      </span>
    </button>
  );
}
