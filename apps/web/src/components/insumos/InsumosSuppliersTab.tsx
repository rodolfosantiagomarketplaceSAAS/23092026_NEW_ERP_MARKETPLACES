"use client";

import React, { useMemo, useState } from "react";
import {
  Building2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { ErpSupplier } from "@/types/erp-products";
import type { MaterialBatch } from "@/types/insumos";
import { SupplierFormModal } from "@/components/produtos/SupplierFormModal";

interface InsumosSuppliersTabProps {
  suppliers: ErpSupplier[];
  batches: MaterialBatch[];
  onRefresh: () => void;
  onShowToast: (msg: string) => void;
}

export function InsumosSuppliersTab({
  suppliers,
  batches,
  onRefresh,
  onShowToast,
}: InsumosSuppliersTabProps) {
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<ErpSupplier | null>(null);

  const batchCountBySupplierId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of batches) {
      if (b.supplier_id) {
        counts.set(b.supplier_id, (counts.get(b.supplier_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [batches]);

  const filteredSuppliers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      (s) =>
        s.trade_name.toLowerCase().includes(q) ||
        (s.legal_name || "").toLowerCase().includes(q) ||
        (s.document_number || "").toLowerCase().includes(q) ||
        (s.code || "").toLowerCase().includes(q) ||
        (s.city || "").toLowerCase().includes(q)
    );
  }, [suppliers, search]);

  async function handleDelete(supplier: ErpSupplier) {
    if (!window.confirm(`Deseja excluir o fornecedor "${supplier.trade_name}"?`)) {
      return;
    }
    try {
      const res = await fetch(`/api/erp/suppliers?id=${supplier.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Não foi possível excluir o fornecedor.");
      }
      onShowToast("Fornecedor removido com sucesso.");
      onRefresh();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : "Erro ao remover fornecedor.");
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            placeholder="Buscar por Nome Fantasia, Razão Social, CNPJ, código ou cidade..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:border-sky-600"
          />
        </div>

        <button
          type="button"
          onClick={() => {
            setEditingSupplier(null);
            setModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-2xs transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Cadastrar Fornecedor / Fabricante
        </button>
      </div>

      {filteredSuppliers.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded p-10 text-center space-y-2">
          <Building2 className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="text-sm font-bold text-slate-800">
            {suppliers.length === 0
              ? "Nenhum fornecedor cadastrado ainda"
              : "Nenhum fornecedor encontrado para a busca"}
          </div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Cadastre seus fornecedores de bobinas PPF, filamentos 3D e embalagens para vincular diretamente às compras de lotes PEPS.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {filteredSuppliers.map((sup) => {
            const lotsCount = batchCountBySupplierId.get(sup.id) ?? 0;
            return (
              <div
                key={sup.id}
                className="bg-white border border-slate-200 rounded p-4 shadow-2xs flex flex-col justify-between gap-3"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start gap-3">
                    {sup.logo_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={sup.logo_url}
                        alt={sup.trade_name}
                        className="w-10 h-10 rounded border border-slate-200 object-contain bg-white shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-400 shrink-0">
                        <Building2 className="w-5 h-5" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-1.5 py-0.2 rounded bg-amber-50 border border-amber-200 text-amber-800 font-mono text-[10px] font-bold">
                          {sup.code}
                        </span>
                        <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 uppercase text-[9px] font-bold">
                          {sup.supplier_type}
                        </span>
                        {!sup.active && (
                          <span className="px-1.5 py-0.2 rounded bg-rose-100 text-rose-700 text-[9px] font-bold">
                            Inativo
                          </span>
                        )}
                      </div>
                      <h4 className="text-xs font-black text-slate-900 mt-1 truncate">
                        {sup.trade_name}
                      </h4>
                      {sup.legal_name && (
                        <p className="text-[11px] text-slate-500 truncate">
                          {sup.legal_name}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-slate-50 border border-slate-100 space-y-1 text-[11px] text-slate-600">
                    {sup.document_number && (
                      <div className="font-mono text-slate-800 font-semibold">
                        CNPJ/CPF: {sup.document_number}
                      </div>
                    )}
                    {(sup.street || sup.city) && (
                      <div className="flex items-start gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                        <span className="leading-snug">
                          {[sup.street, sup.street_number, sup.neighborhood]
                            .filter(Boolean)
                            .join(", ")}
                          {sup.city ? ` • ${sup.city}/${sup.state || ""}` : ""}
                        </span>
                      </div>
                    )}
                    {(sup.whatsapp || sup.phone) && (
                      <div className="flex items-center gap-1.5 font-mono">
                        <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{sup.whatsapp || sup.phone}</span>
                      </div>
                    )}
                    {sup.email && (
                      <div className="flex items-center gap-1.5 truncate">
                        <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">{sup.email}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
                  <span className="text-slate-500 font-mono">
                    {lotsCount} lote(s) PEPS comprado(s)
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSupplier(sup);
                        setModalOpen(true);
                      }}
                      className="p-1.5 rounded border border-slate-200 hover:border-sky-500 hover:text-sky-700 text-slate-500"
                      title="Editar fornecedor"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(sup)}
                      className="p-1.5 rounded border border-slate-200 hover:border-rose-400 hover:text-rose-600 text-slate-400"
                      title="Excluir fornecedor"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <SupplierFormModal
        open={modalOpen}
        supplier={editingSupplier}
        onClose={() => setModalOpen(false)}
        onSaved={() => {
          onShowToast(
            editingSupplier
              ? "Fornecedor atualizado com sucesso."
              : "Fornecedor cadastrado com sucesso!"
          );
          onRefresh();
        }}
      />
    </div>
  );
}
