"use client";

import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Archive,
  Box,
  Download,
  Layers,
  Loader2,
  PackagePlus,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Wallet,
} from "lucide-react";
import type {
  InsumosOverviewResponse,
  InsumosSupplierOption,
  MaterialBatch,
  RawMaterial,
  RawMaterialCategory,
} from "@/types/insumos";
import {
  formatBaseQuantity,
  formatCommercialUnitCost,
  getCategoryLabel,
  getCostBucketLabel,
} from "@/lib/insumos/unit-conversions";
import { RawMaterialFormModal } from "./RawMaterialFormModal";
import { MaterialBatchPurchaseModal } from "./MaterialBatchPurchaseModal";
import { BatchTraceabilityDrawer } from "./BatchTraceabilityDrawer";
import { BatchEditAdjustModal } from "./BatchEditAdjustModal";

interface InsumosLotsTabProps {
  overview: InsumosOverviewResponse;
  suppliers: InsumosSupplierOption[];
  onRefresh: () => void;
  onShowToast: (msg: string) => void;
}

function formatBRL(v: number): string {
  return Number(v || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export function InsumosLotsTab({
  overview,
  suppliers,
  onRefresh,
  onShowToast,
}: InsumosLotsTabProps) {
  const [search, setSearch] = useState("");
  const [catFilter, setCatFilter] = useState<"all" | RawMaterialCategory | "alerts">("all");
  const [showExhaustedBatches, setShowExhaustedBatches] = useState(false);

  const [materialModalOpen, setMaterialModalOpen] = useState(false);
  const [editingMaterial, setEditingMaterial] = useState<RawMaterial | null>(null);

  const [purchaseModalOpen, setPurchaseModalOpen] = useState(false);
  const [purchasePreselected, setPurchasePreselected] = useState<RawMaterial | null>(null);

  const [adjustTarget, setAdjustTarget] = useState<{
    batch: MaterialBatch;
    material: RawMaterial;
  } | null>(null);

  const [traceBatchId, setTraceBatchId] = useState<string | null>(null);
  const [importingLegacy, setImportingLegacy] = useState(false);

  const filteredMaterials = useMemo(() => {
    const q = search.trim().toLowerCase();
    return overview.materials.filter((m) => {
      if (!m.ativo) return false;

      if (catFilter === "alerts") {
        const isBelowMin =
          m.estoque_minimo_alerta > 0 && m.saldo_total_atual <= m.estoque_minimo_alerta;
        const hasLowLot = (m.batches ?? []).some(
          (b) =>
            b.status === "ativo" &&
            b.quantidade_inicial > 0 &&
            (b.quantidade_atual / b.quantidade_inicial) * 100 < 15
        );
        const hasDeficit = m.deficit_pendente > 0;
        if (!isBelowMin && !hasLowLot && !hasDeficit) return false;
      } else if (catFilter !== "all" && m.categoria !== catFilter) {
        return false;
      }

      if (!q) return true;
      return (
        m.nome.toLowerCase().includes(q) ||
        (m.subcategoria || "").toLowerCase().includes(q) ||
        (m.codigo || "").toLowerCase().includes(q) ||
        (m.batches ?? []).some(
          (b) =>
            b.codigo_lote.toLowerCase().includes(q) ||
            (b.fornecedor || "").toLowerCase().includes(q)
        )
      );
    });
  }, [overview.materials, search, catFilter]);

  async function handleImportLegacyPpf() {
    setImportingLegacy(true);
    try {
      const res = await fetch("/api/insumos/import-legacy-ppf", { method: "POST" });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Falha ao importar bobinas PPF.");
      }
      onShowToast(
        `Importação concluída: ${json.result?.imported_materials ?? 0} bobina(s) e ${
          json.result?.imported_batches ?? 0
        } lote(s) trazidos com sucesso.`
      );
      onRefresh();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : "Erro ao importar bobinas.");
    } finally {
      setImportingLegacy(false);
    }
  }

  async function handleDeleteMaterial(mat: RawMaterial) {
    if (
      !window.confirm(
        `Deseja remover/inativar o insumo "${mat.nome}"? (Históricos de vendas anteriores permanecem preservados)`
      )
    ) {
      return;
    }
    const res = await fetch(`/api/insumos/materials?id=${mat.id}`, {
      method: "DELETE",
    });
    const json = await res.json();
    if (res.ok && json.success) {
      onShowToast(json.message || "Insumo removido com sucesso.");
      onRefresh();
    } else {
      onShowToast(json.error || "Erro ao remover insumo.");
    }
  }

  async function handleDeleteBatch(batch: MaterialBatch) {
    if (
      !window.confirm(
        `Deseja remover ou arquivar o lote "${batch.codigo_lote}"?`
      )
    ) {
      return;
    }
    const res = await fetch(`/api/insumos/batches?id=${batch.id}`, {
      method: "DELETE",
    });
    const json = await res.json();
    if (res.ok && json.success) {
      onShowToast(json.message || "Lote removido com sucesso.");
      onRefresh();
    } else {
      onShowToast(json.error || "Erro ao remover lote.");
    }
  }

  return (
    <div className="space-y-4">
      {overview.legacyPpfCount > 0 && (
        <div className="bg-white border border-sky-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs">
            <Download className="w-4 h-4 text-sky-600 shrink-0" />
            <div>
              <span className="font-bold text-slate-900">
                Detectamos {overview.legacyPpfCount} bobina(s) PPF no cadastro anterior.
              </span>{" "}
              <span className="text-slate-600">
                Deseja copiá-las automaticamente (com seus lotes e saldos convertidos para metros/m²) em 1 clique?
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={importingLegacy}
            onClick={handleImportLegacyPpf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold"
          >
            {importingLegacy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            Importar Bobinas &amp; Lotes Atuais
          </button>
        </div>
      )}

      {/* 4 Cards Superiores de Alertas Visuais de Reposição e Valor em Estoque */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <button
          type="button"
          onClick={() => setCatFilter(catFilter === "alerts" ? "all" : "alerts")}
          className={`text-left bg-white border rounded p-3.5 transition-all ${
            overview.alerts.belowMinStockCount > 0
              ? "border-amber-300 hover:border-amber-500"
              : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
            <span>Abaixo do Estoque Mínimo</span>
            <AlertTriangle
              className={`w-4 h-4 ${
                overview.alerts.belowMinStockCount > 0 ? "text-amber-600" : "text-slate-300"
              }`}
            />
          </div>
          <div
            className={`text-xl font-black font-mono mt-1 ${
              overview.alerts.belowMinStockCount > 0 ? "text-amber-700" : "text-slate-900"
            }`}
          >
            {overview.alerts.belowMinStockCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {overview.alerts.belowMinStockCount > 0
              ? "Requerem compra de reposição"
              : "Todos os insumos acima do mínimo"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setCatFilter(catFilter === "alerts" ? "all" : "alerts")}
          className={`text-left bg-white border rounded p-3.5 transition-all ${
            overview.alerts.lowBatchBalanceCount > 0
              ? "border-rose-300 hover:border-rose-500"
              : "border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
            <span>Lotes / Bobinas &lt; 15% Saldo</span>
            <Layers
              className={`w-4 h-4 ${
                overview.alerts.lowBatchBalanceCount > 0 ? "text-rose-600" : "text-slate-300"
              }`}
            />
          </div>
          <div
            className={`text-xl font-black font-mono mt-1 ${
              overview.alerts.lowBatchBalanceCount > 0 ? "text-rose-700" : "text-slate-900"
            }`}
          >
            {overview.alerts.lowBatchBalanceCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Lotes prestes a esgotar na fila PEPS
          </div>
        </button>

        <div
          className={`bg-white border rounded p-3.5 ${
            overview.alerts.deficitMaterialsCount > 0
              ? "border-rose-400 bg-rose-50/40"
              : "border-slate-200"
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
            <span>Ruptura / Saldo Pendente</span>
            <AlertOctagon
              className={`w-4 h-4 ${
                overview.alerts.deficitMaterialsCount > 0 ? "text-rose-600" : "text-slate-300"
              }`}
            />
          </div>
          <div
            className={`text-xl font-black font-mono mt-1 ${
              overview.alerts.deficitMaterialsCount > 0 ? "text-rose-700" : "text-slate-900"
            }`}
          >
            {overview.alerts.deficitMaterialsCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {overview.alerts.deficitMaterialsCount > 0
              ? "Vendas sem lote físico disponível!"
              : "Nenhuma ruptura registrada"}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded p-3.5">
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
            <span>Capital em Estoque PEPS</span>
            <Wallet className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-xl font-black font-mono text-emerald-800 mt-1">
            {formatBRL(overview.kpis.totalInventoryValue)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {overview.kpis.totalActiveBatches} lote(s) ativo(s) em{" "}
            {overview.kpis.totalActiveMaterials} insumo(s)
          </div>
        </div>
      </div>

      {/* Barra de Filtros Dinâmicos e Ações Rápidas */}
      <div className="bg-white border border-slate-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              placeholder="Buscar insumo, subcategoria, código ou lote..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {[
              { id: "all" as const, label: "Todos" },
              { id: "bobina_area" as const, label: "Bobinas / Área" },
              { id: "filamento_peso" as const, label: "Filamentos & Peso" },
              { id: "liquido_volume" as const, label: "Líquidos (ml/L)" },
              { id: "rolo_linear" as const, label: "Fitas & Bolha (m)" },
              { id: "embalagem_unidade" as const, label: "Caixas & Emb." },
              { id: "acessorio_kit" as const, label: "Acessórios" },
              { id: "impressao_etiqueta" as const, label: "Impressão" },
              { id: "outros" as const, label: "Outros" },
              { id: "alerts" as const, label: "Com Alerta" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCatFilter(tab.id)}
                className={`px-2 py-1 rounded font-semibold transition-colors ${
                  catFilter === tab.id
                    ? "bg-[#0F172A] text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer ml-1 select-none">
            <input
              type="checkbox"
              checked={showExhaustedBatches}
              onChange={(e) => setShowExhaustedBatches(e.target.checked)}
              className="rounded border-slate-300 text-sky-600"
            />
            <span>Mostrar esgotados</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditingMaterial(null);
              setMaterialModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors"
          >
            <Plus className="w-3.5 h-3.5 text-sky-600" />
            Novo Insumo
          </button>

          <button
            type="button"
            disabled={overview.materials.length === 0}
            onClick={() => {
              setPurchasePreselected(null);
              setPurchaseModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-2xs transition-colors"
          >
            <PackagePlus className="w-3.5 h-3.5" />
            + Nova Compra / Novo Lote
          </button>
        </div>
      </div>

      {/* Lista de Insumos e Lotes PEPS */}
      {filteredMaterials.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded p-10 text-center space-y-2.5">
          <Box className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="text-sm font-bold text-slate-800">
            {overview.materials.length === 0
              ? "Nenhum insumo cadastrado ainda"
              : "Nenhum insumo encontrado para o filtro atual"}
          </div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Cadastre bobinas PPF, filamentos 3D, soluções líquidas (ml/L), fitas/plástico bolha (m), caixas, espátulas, etiquetas ou qualquer outro tipo de insumo.
          </p>
          {overview.materials.length === 0 && (
            <button
              type="button"
              onClick={() => {
                setEditingMaterial(null);
                setMaterialModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
            >
              <Plus className="w-4 h-4" />
              Cadastrar Primeiro Insumo
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredMaterials.map((mat) => {
            const isBelowMin =
              mat.estoque_minimo_alerta > 0 &&
              mat.saldo_total_atual <= mat.estoque_minimo_alerta;
            const visibleBatches = (mat.batches ?? []).filter((b) =>
              showExhaustedBatches ? b.status !== "arquivado" : b.status === "ativo"
            );
            const activeBatchesQueue = (mat.batches ?? []).filter(
              (b) => b.status === "ativo" && b.quantidade_atual > 0
            );

            return (
              <div
                key={mat.id}
                className={`bg-white border rounded shadow-2xs overflow-hidden ${
                  mat.deficit_pendente > 0
                    ? "border-rose-400"
                    : isBelowMin
                    ? "border-amber-300"
                    : "border-slate-200"
                }`}
              >
                <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black text-slate-900">{mat.nome}</span>
                      {mat.codigo && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700 font-mono text-[10px] font-bold">
                          {mat.codigo}
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-800 text-[10px] font-semibold">
                        {getCategoryLabel(mat.categoria, mat.subcategoria)}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600 text-[10px]">
                        {getCostBucketLabel(mat.cost_bucket)}
                      </span>
                      {isBelowMin && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                          <AlertTriangle className="w-3 h-3" />
                          Abaixo do Mínimo (
                          {formatBaseQuantity(mat.estoque_minimo_alerta, mat.unidade_base, {
                            larguraCm: mat.largura_padrao_cm,
                          })}
                          )
                        </span>
                      )}
                      {mat.deficit_pendente > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 border border-rose-300 text-rose-800 text-[10px] font-bold">
                          <AlertOctagon className="w-3 h-3" />
                          Ruptura:{" "}
                          {formatBaseQuantity(mat.deficit_pendente, mat.unidade_base, {
                            compact: true,
                          })}
                        </span>
                      )}
                    </div>

                    <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-3 font-mono tabular-nums">
                      <span>
                        Saldo Total:{" "}
                        <strong className="text-slate-900">
                          {formatBaseQuantity(mat.saldo_total_atual, mat.unidade_base, {
                            larguraCm: mat.largura_padrao_cm,
                          })}
                        </strong>
                      </span>
                      <span>•</span>
                      <span>
                        Custo PEPS Vigente:{" "}
                        <strong className="text-emerald-700">
                          {formatCommercialUnitCost(
                            mat.custo_unitario_vigente,
                            mat.unidade_base
                          )}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setPurchasePreselected(mat);
                        setPurchaseModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                    >
                      <PackagePlus className="w-3 h-3" />
                      Novo Lote
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMaterial(mat);
                        setMaterialModalOpen(true);
                      }}
                      className="p-1.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-600"
                      title="Editar cadastro do insumo"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteMaterial(mat)}
                      className="p-1.5 rounded border border-slate-200 bg-white hover:border-rose-300 hover:text-rose-600 text-slate-400"
                      title="Remover / inativar insumo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {visibleBatches.length === 0 ? (
                  <div className="px-4 py-3 text-[11px] text-slate-500 flex items-center justify-between">
                    <span>
                      Nenhum lote ativo com saldo para este insumo. Clique em{" "}
                      <strong>Novo Lote</strong> para dar entrada em estoque.
                    </span>
                    {(mat.batches?.length ?? 0) > 0 && !showExhaustedBatches && (
                      <button
                        type="button"
                        onClick={() => setShowExhaustedBatches(true)}
                        className="text-sky-700 hover:underline font-semibold"
                      >
                        Ver {mat.batches?.length} lote(s) esgotado(s)
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {visibleBatches.map((batch) => {
                      const queueIdx = activeBatchesQueue.findIndex((ab) => ab.id === batch.id);
                      const remainingPct =
                        batch.quantidade_inicial > 0
                          ? Math.min(
                              100,
                              Math.max(0, (batch.quantidade_atual / batch.quantidade_inicial) * 100)
                            )
                          : 0;
                      const consumedPct = Math.max(0, 100 - remainingPct);
                      const isCriticalLot = batch.status === "ativo" && remainingPct < 15;

                      return (
                        <div
                          key={batch.id}
                          className={`px-4 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs ${
                            batch.status === "esgotado"
                              ? "bg-slate-50/60 opacity-75"
                              : isCriticalLot
                              ? "bg-rose-50/25"
                              : ""
                          }`}
                        >
                          <div className="min-w-[230px] space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-slate-900">
                                {batch.codigo_lote}
                              </span>
                              {queueIdx === 0 ? (
                                <span className="px-1.5 py-0.2 rounded-xs bg-emerald-100 border border-emerald-300 text-emerald-900 text-[9px] font-black uppercase">
                                  1º Em Uso (PEPS)
                                </span>
                              ) : queueIdx > 0 ? (
                                <span className="px-1.5 py-0.2 rounded-xs bg-sky-50 border border-sky-200 text-sky-800 text-[9px] font-bold">
                                  Fila #{queueIdx + 1}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-xs bg-slate-200 text-slate-600 text-[9px] font-bold">
                                  <Archive className="w-2.5 h-2.5" />
                                  Esgotado
                                </span>
                              )}
                              {isCriticalLot && (
                                <span className="px-1.5 py-0.2 rounded-xs bg-rose-100 border border-rose-300 text-rose-800 text-[9px] font-bold">
                                  &lt; 15% Saldo
                                </span>
                              )}
                            </div>

                            <div className="text-[10px] text-slate-500">
                              Compra:{" "}
                              {new Date(`${batch.data_compra}T12:00:00`).toLocaleDateString(
                                "pt-BR"
                              )}
                              {batch.fornecedor ? ` • ${batch.fornecedor}` : ""} • Pago:{" "}
                              <strong className="font-mono text-slate-700">
                                {formatBRL(batch.custo_total_pago)}
                              </strong>{" "}
                              (
                              {formatCommercialUnitCost(
                                batch.custo_unitario_calculado,
                                mat.unidade_base
                              )}
                              )
                            </div>
                          </div>

                          <div className="flex-1 max-w-md space-y-1 tabular-nums">
                            <div className="flex items-center justify-between text-[11px] font-mono">
                              <span className="font-semibold text-slate-800">
                                Saldo:{" "}
                                {formatBaseQuantity(batch.quantidade_atual, mat.unidade_base, {
                                  larguraCm: batch.largura_cm ?? mat.largura_padrao_cm,
                                })}
                              </span>
                              <span className="text-[10px] text-slate-500">
                                {consumedPct.toFixed(0)}% usado ({remainingPct.toFixed(0)}% livre)
                              </span>
                            </div>
                            <div className="w-full h-2.5 bg-slate-100 border border-slate-200 rounded-xs overflow-hidden">
                              <div
                                className={`h-full transition-all ${
                                  batch.status === "esgotado"
                                    ? "bg-slate-400"
                                    : remainingPct < 15
                                    ? "bg-rose-500"
                                    : remainingPct < 35
                                    ? "bg-amber-500"
                                    : "bg-emerald-500"
                                }`}
                                style={{ width: `${remainingPct}%` }}
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-2 shrink-0 font-mono tabular-nums">
                            <div className="text-right text-[10px] mr-1">
                              <div className="font-bold text-slate-700">
                                {batch.pedidos_atendidos_count} pedido(s)
                              </div>
                              <div className="text-slate-500">
                                {formatBRL(batch.custo_consumido_acumulado)}
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => setAdjustTarget({ batch, material: mat })}
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded border border-slate-300 bg-white hover:border-amber-500 hover:text-amber-800 text-[11px] font-sans font-semibold text-slate-700 transition-colors"
                              title="Baixar perda/retalho ou editar dados da compra deste lote"
                            >
                              <SlidersHorizontal className="w-3 h-3 text-amber-600" />
                              Ajustar
                            </button>

                            <button
                              type="button"
                              onClick={() => setTraceBatchId(batch.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:border-sky-600 hover:text-sky-700 text-[11px] font-sans font-semibold text-slate-700 transition-colors"
                            >
                              <Activity className="w-3.5 h-3.5 text-sky-600" />
                              Rastrear
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeleteBatch(batch)}
                              className="p-1.5 rounded border border-slate-200 bg-white hover:border-rose-300 hover:text-rose-600 text-slate-400"
                              title="Remover / arquivar lote"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <RawMaterialFormModal
        open={materialModalOpen}
        editingMaterial={editingMaterial}
        suppliers={suppliers}
        onClose={() => setMaterialModalOpen(false)}
        onSaved={() => {
          onShowToast(
            editingMaterial
              ? "Insumo atualizado com sucesso."
              : "Insumo cadastrado com sucesso."
          );
          onRefresh();
        }}
      />

      <MaterialBatchPurchaseModal
        open={purchaseModalOpen}
        materials={overview.materials}
        preselectedMaterial={purchasePreselected}
        suppliers={suppliers}
        onClose={() => setPurchaseModalOpen(false)}
        onSaved={() => {
          onShowToast("Novo lote registrado na fila PEPS com sucesso!");
          onRefresh();
        }}
      />

      <BatchEditAdjustModal
        open={Boolean(adjustTarget)}
        batch={adjustTarget?.batch ?? null}
        material={adjustTarget?.material ?? null}
        suppliers={suppliers}
        onClose={() => setAdjustTarget(null)}
        onSaved={() => {
          onShowToast("Lote ajustado/atualizado com sucesso!");
          onRefresh();
        }}
      />

      <BatchTraceabilityDrawer
        batchId={traceBatchId}
        onClose={() => setTraceBatchId(null)}
      />
    </div>
  );
}
