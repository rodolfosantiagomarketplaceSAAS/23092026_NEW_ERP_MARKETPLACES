"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Header } from "@/components/layout/Header";
import {
  Building2,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  Layers,
  Loader2,
  RefreshCw,
} from "lucide-react";
import type { InsumosOverviewResponse } from "@/types/insumos";
import { InsumosLotsTab } from "./InsumosLotsTab";
import { ProductBomTab } from "./ProductBomTab";
import { InsumosSuppliersTab } from "./InsumosSuppliersTab";

type ActiveModuleTab = "insumos_lotes" | "ficha_tecnica" | "fornecedores";

export function InsumosBomWorkspace() {
  const [activeTab, setActiveTab] = useState<ActiveModuleTab>("insumos_lotes");
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<InsumosOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4500);
  }, []);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/insumos/overview", { cache: "no-store" });
      const json = (await res.json()) as InsumosOverviewResponse & { error?: string };
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao carregar Insumos e Fichas Técnicas.");
      }
      setOverview(json);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Erro inesperado ao carregar módulo."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  return (
    <>
      <Header platformName="Insumos, Lotes (PEPS) & Ficha Técnica (BOM)" />

      <main className="p-4 flex-1 min-w-0 space-y-4 bg-[#F4F6F8]">
        {toast && (
          <div className="fixed bottom-4 right-4 z-50 bg-[#0F172A] text-white border border-slate-700 rounded shadow-xl px-4 py-2.5 flex items-center gap-2 text-xs font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {/* Barra Superior de Sub-Abas do Módulo */}
        <div className="bg-white border border-slate-200 rounded px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab("insumos_lotes")}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded text-xs font-bold transition-colors ${
                activeTab === "insumos_lotes"
                  ? "bg-[#0F172A] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Layers className="w-4 h-4 text-sky-500" />
              <span>Insumos &amp; Lotes (PEPS / FIFO)</span>
              {overview && overview.alerts.lowBatchBalanceCount + overview.alerts.belowMinStockCount > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-amber-500 text-white text-[10px] font-mono">
                  {overview.alerts.lowBatchBalanceCount + overview.alerts.belowMinStockCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("ficha_tecnica")}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded text-xs font-bold transition-colors ${
                activeTab === "ficha_tecnica"
                  ? "bg-[#0F172A] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-500" />
              <span>Ficha Técnica / Composição de Custos (BOM)</span>
              {overview && (
                <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-800 text-[10px] font-mono">
                  {overview.kpis.totalRecipesConfigured}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("fornecedores")}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded text-xs font-bold transition-colors ${
                activeTab === "fornecedores"
                  ? "bg-[#0F172A] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Building2 className="w-4 h-4 text-amber-500" />
              <span>Fornecedores</span>
              {overview && (
                <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-800 text-[10px] font-mono">
                  {overview.fullSuppliers?.length ?? overview.suppliers.length}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={fetchOverview}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Atualizar Saldos
          </button>
        </div>

        {loading && !overview && (
          <div className="bg-white border border-slate-200 rounded p-12 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
            <Loader2 className="w-6 h-6 animate-spin text-sky-600" />
            <span>Carregando catálogo de insumos, fila PEPS e fichas técnicas...</span>
          </div>
        )}

        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded p-4 text-xs text-rose-800 font-medium">
            {error}
          </div>
        )}

        {overview && !overview.schemaReady && (
          <div className="bg-white border border-amber-300 rounded p-6 space-y-2.5 text-xs">
            <div className="flex items-center gap-2 text-amber-800 font-bold text-sm">
              <Database className="w-5 h-5 text-amber-600" />
              <span>Ativação do Banco de Dados Pendente no Supabase</span>
            </div>
            <p className="text-slate-600 leading-relaxed">
              Para habilitar as novas tabelas unificadas (<code>raw_materials</code>,{" "}
              <code>material_batches</code>, <code>product_recipes</code> e{" "}
              <code>sale_material_consumptions</code>) e os triggers transacionais PEPS no
              PostgreSQL, execute o arquivo de migration no{" "}
              <strong>SQL Editor do Supabase Dashboard</strong>:
            </p>
            <div className="p-2.5 rounded bg-slate-900 text-emerald-300 font-mono text-[11px]">
              supabase/migrations/20261202100000_create_raw_materials_batches_bom_fifo.sql
            </div>
          </div>
        )}

        {overview && overview.schemaReady && (
          <>
            {activeTab === "insumos_lotes" ? (
              <InsumosLotsTab
                overview={overview}
                suppliers={overview.suppliers}
                onRefresh={fetchOverview}
                onShowToast={showToast}
              />
            ) : activeTab === "ficha_tecnica" ? (
              <ProductBomTab
                overview={overview}
                onRefresh={fetchOverview}
                onShowToast={showToast}
              />
            ) : (
              <InsumosSuppliersTab
                suppliers={overview.fullSuppliers ?? []}
                batches={overview.batches}
                onRefresh={fetchOverview}
                onShowToast={showToast}
              />
            )}
          </>
        )}
      </main>
    </>
  );
}
