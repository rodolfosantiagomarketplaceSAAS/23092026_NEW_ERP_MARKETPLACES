"use client";

import React from "react";
import { Check, Globe, Store, Users } from "lucide-react";
import type { InsumosSellerOption, InsumosStoreOption } from "@/types/insumos";

interface BatchScopeSelectorProps {
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  selectedStoreKeys: string[];
  selectedSellerIds: string[];
  onChangeStoreKeys: (next: string[]) => void;
  onChangeSellerIds: (next: string[]) => void;
  compact?: boolean;
}

function formatStoreShortLabel(store: InsumosStoreOption): string {
  const prefix = store.platform === "shopee" ? "Shopee" : "ML";
  return `${prefix} · ${store.account_name}`;
}

export function BatchScopeSelector({
  stores,
  sellers,
  selectedStoreKeys,
  selectedSellerIds,
  onChangeStoreKeys,
  onChangeSellerIds,
  compact = false,
}: BatchScopeSelectorProps) {
  const visibleSellers = sellers.filter(
    (s) => s.active || selectedSellerIds.includes(s.id)
  );

  function toggleStore(storeKey: string) {
    if (selectedStoreKeys.includes(storeKey)) {
      onChangeStoreKeys(selectedStoreKeys.filter((k) => k !== storeKey));
    } else {
      onChangeStoreKeys([...selectedStoreKeys, storeKey]);
    }
  }

  function toggleSeller(sellerId: string) {
    if (selectedSellerIds.includes(sellerId)) {
      onChangeSellerIds(selectedSellerIds.filter((id) => id !== sellerId));
    } else {
      onChangeSellerIds([...selectedSellerIds, sellerId]);
    }
  }

  const selectedStoreNames = selectedStoreKeys.map((key) => {
    const found = stores.find((s) => s.store_key === key);
    return found ? found.account_name : key;
  });

  const selectedSellerNames = selectedSellerIds.map((id) => {
    const found = sellers.find((s) => s.id === id);
    return found ? found.name : id;
  });

  const isGeneralScope =
    selectedStoreKeys.length === 0 && selectedSellerIds.length === 0;

  return (
    <div
      className={`rounded border border-slate-200 bg-slate-50/80 ${
        compact ? "p-2.5 space-y-2" : "p-3 space-y-2.5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-[11px] font-bold text-slate-800">
          Direcionamento deste Lote (Lojas &amp; Vendedores)
        </span>
        <span className="text-[10px] text-slate-500">
          Selecione 1 ou mais opções (vazio = Uso Geral)
        </span>
      </div>

      {/* Seleção Multi-Loja */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-600">
          <Store className="w-3 h-3 text-sky-600" />
          <span>Para vendas de qual Loja?</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onChangeStoreKeys([])}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold transition-colors ${
              selectedStoreKeys.length === 0
                ? "bg-[#0F172A] border-[#0F172A] text-white"
                : "bg-white border-slate-300 text-slate-600 hover:border-slate-400"
            }`}
          >
            <Globe className="w-3 h-3" />
            <span>Todas as Lojas</span>
          </button>

          {stores.map((store) => {
            const active = selectedStoreKeys.includes(store.store_key);
            return (
              <button
                key={store.store_key}
                type="button"
                onClick={() => toggleStore(store.store_key)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold transition-colors ${
                  active
                    ? "bg-sky-600 border-sky-700 text-white shadow-2xs"
                    : "bg-white border-slate-300 text-slate-700 hover:border-sky-500"
                }`}
              >
                {active && <Check className="w-3 h-3 shrink-0" />}
                <span>{formatStoreShortLabel(store)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Seleção Multi-Vendedor */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-600">
          <Users className="w-3 h-3 text-emerald-600" />
          <span>Para vendas de qual Vendedor?</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onChangeSellerIds([])}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold transition-colors ${
              selectedSellerIds.length === 0
                ? "bg-[#0F172A] border-[#0F172A] text-white"
                : "bg-white border-slate-300 text-slate-600 hover:border-slate-400"
            }`}
          >
            <Globe className="w-3 h-3" />
            <span>Todos os Vendedores</span>
          </button>

          {visibleSellers.length === 0 ? (
            <span className="text-[10px] text-slate-400 italic px-1">
              Nenhum vendedor cadastrado na Gestão Diária ainda
            </span>
          ) : (
            visibleSellers.map((seller) => {
              const active = selectedSellerIds.includes(seller.id);
              return (
                <button
                  key={seller.id}
                  type="button"
                  onClick={() => toggleSeller(seller.id)}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] font-semibold transition-colors ${
                    active
                      ? "bg-emerald-700 border-emerald-800 text-white shadow-2xs"
                      : "bg-white border-slate-300 text-slate-700 hover:border-emerald-600"
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0 border border-white/60"
                    style={{ backgroundColor: seller.color_hex || "#0284C7" }}
                  />
                  <span>{seller.name}</span>
                  {active && <Check className="w-3 h-3 shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Resumo claro da regra PEPS aplicada */}
      <div
        className={`rounded px-2.5 py-1.5 text-[10px] border ${
          isGeneralScope
            ? "bg-white border-slate-200 text-slate-600"
            : "bg-emerald-50/70 border-emerald-200 text-emerald-950"
        }`}
      >
        {isGeneralScope ? (
          <span>
            <strong>Regra PEPS (Uso Geral):</strong> este lote poderá atender vendas de qualquer loja e qualquer vendedor (ou servir de reserva quando um lote exclusivo acabar).
          </span>
        ) : (
          <span>
            <strong>Regra PEPS Exclusiva:</strong> consumido prioritariamente nas vendas de{" "}
            <strong>
              {selectedStoreNames.length > 0
                ? selectedStoreNames.join(" + ")
                : "Todas as Lojas"}
            </strong>{" "}
            •{" "}
            <strong>
              {selectedSellerNames.length > 0
                ? `Vendedor(es): ${selectedSellerNames.join(" + ")}`
                : "Todos os Vendedores"}
            </strong>
            . Bloqueado para outras lojas/vendedores.
          </span>
        )}
      </div>
    </div>
  );
}

interface BatchScopeBadgesProps {
  targetStoreKeys?: string[];
  targetSellerIds?: string[];
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  showGeneralBadge?: boolean;
}

export function BatchScopeBadges({
  targetStoreKeys = [],
  targetSellerIds = [],
  stores,
  sellers,
  showGeneralBadge = true,
}: BatchScopeBadgesProps) {
  const hasStores = targetStoreKeys.length > 0;
  const hasSellers = targetSellerIds.length > 0;

  if (!hasStores && !hasSellers) {
    if (!showGeneralBadge) return null;
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-xs bg-slate-100 border border-slate-200 text-slate-600 text-[9px] font-semibold"
        title="Lote de Uso Geral: atende qualquer loja e qualquer vendedor"
      >
        <Globe className="w-2.5 h-2.5 text-slate-400" />
        Uso Geral
      </span>
    );
  }

  return (
    <>
      {targetStoreKeys.map((storeKey) => {
        const found = stores.find((s) => s.store_key === storeKey);
        const isShopee =
          found?.platform === "shopee" || storeKey.startsWith("shopee:");
        const label = found
          ? `${isShopee ? "Shopee" : "ML"} · ${found.account_name}`
          : storeKey;
        return (
          <span
            key={`store-${storeKey}`}
            className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded-xs border text-[9px] font-bold ${
              isShopee
                ? "bg-amber-50 border-amber-300 text-amber-900"
                : "bg-sky-50 border-sky-300 text-sky-900"
            }`}
            title={`Direcionado para vendas da loja ${label}`}
          >
            <Store className="w-2.5 h-2.5 shrink-0" />
            {label}
          </span>
        );
      })}

      {targetSellerIds.map((sellerId) => {
        const found = sellers.find((s) => s.id === sellerId);
        const label = found ? found.name : "Vendedor";
        const dotColor = found?.color_hex || "#0284C7";
        return (
          <span
            key={`seller-${sellerId}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-xs bg-slate-100 border border-slate-300 text-slate-900 text-[9px] font-bold"
            title={`Direcionado para vendas do vendedor ${label}`}
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: dotColor }}
            />
            {label}
          </span>
        );
      })}
    </>
  );
}
