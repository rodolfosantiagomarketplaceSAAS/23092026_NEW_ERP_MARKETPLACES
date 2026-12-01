"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Package,
  RefreshCw,
  Scale,
  Trash2,
  X,
} from "lucide-react";
import type {
  CloneInitialStatus,
  CloneMarketplacePlatform,
  ClonePreviewResponse,
  ClonePublishResponse,
  CloneTargetAccountOption,
  TargetValidationSummary,
  UnifiedListingAttribute,
  UnifiedListingDraft,
} from "@/types/listing-cloner";

export interface CloneSourceTrigger {
  externalId: string;
  sellerId?: string | null;
  sourceAccountId?: string | null;
  platform?: CloneMarketplacePlatform;
  title?: string;
}

interface MultiStoreCloneDrawerProps {
  open: boolean;
  source: CloneSourceTrigger | null;
  onClose: () => void;
  onPublished?: (result: ClonePublishResponse) => void;
}

function formatBRL(val: number): string {
  return val.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function trimToWordBoundary(text: string, maxLen: number): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(" ");
  return (lastSpace > 10 ? sliced.slice(0, lastSpace) : sliced).trim();
}

function fitWithSuffix(base: string, suffix: string, maxChars: number): string {
  const clean = base.trim().replace(/\s+/g, " ");
  if (clean.toLowerCase().endsWith(suffix.trim().toLowerCase())) {
    return trimToWordBoundary(clean, maxChars);
  }
  const available = Math.max(10, maxChars - suffix.length);
  const head = trimToWordBoundary(clean, available);
  return `${head}${suffix}`.slice(0, maxChars).trim();
}

export function generateAntiDuplicateTitle(
  baseTitle: string,
  currentTitle: string,
  maxChars: number,
  variantIndex: number
): string {
  const cleanBase = baseTitle.trim().replace(/\s+/g, " ");
  const words = cleanBase.split(" ");

  const reordered =
    words.length >= 5
      ? trimToWordBoundary(
          [...words.slice(0, 2), ...words.slice(-2), ...words.slice(2, -2)].join(" "),
          maxChars
        )
      : trimToWordBoundary([...words.slice(1), words[0]].join(" "), maxChars);

  const candidates = [
    fitWithSuffix(cleanBase, " Original", maxChars),
    fitWithSuffix(cleanBase, " Premium", maxChars),
    fitWithSuffix(cleanBase, " Pronta Entrega", maxChars),
    reordered,
    fitWithSuffix(cleanBase, " Novo", maxChars),
  ];

  // Escolhe a variação do ciclo que seja efetivamente diferente do título atual
  for (let offset = 0; offset < candidates.length; offset++) {
    const pick = candidates[(variantIndex + offset) % candidates.length];
    if (pick && pick.toLowerCase() !== currentTitle.trim().toLowerCase()) {
      return pick;
    }
  }

  return candidates[0] || trimToWordBoundary(cleanBase, maxChars);
}

export function MultiStoreCloneDrawer({
  open,
  source,
  onClose,
  onPublished,
}: MultiStoreCloneDrawerProps) {
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [validatingTarget, setValidatingTarget] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [draft, setDraft] = useState<UnifiedListingDraft | null>(null);
  const [validation, setValidation] = useState<TargetValidationSummary | null>(null);
  const [targetAccounts, setTargetAccounts] = useState<CloneTargetAccountOption[]>([]);

  // Campos editáveis do formulário de revisão
  const [targetAccountId, setTargetAccountId] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [sku, setSku] = useState<string>("");
  const [baseSourcePrice, setBaseSourcePrice] = useState<number>(0);
  const [price, setPrice] = useState<number>(0);
  const [adjustMode, setAdjustMode] = useState<"pct" | "brl">("pct");
  const [adjustValue, setAdjustValue] = useState<string>("0");

  const [stock, setStock] = useState<number>(1);
  const [listingType, setListingType] = useState<"gold_special" | "gold_pro">("gold_special");
  const [freeShipping, setFreeShipping] = useState<boolean>(false);
  const [initialStatus, setInitialStatus] = useState<CloneInitialStatus>("active");
  const [linkErpProduct, setLinkErpProduct] = useState<boolean>(true);

  const [categoryId, setCategoryId] = useState<string>("");
  const [pictures, setPictures] = useState<string[]>([]);
  const [attributes, setAttributes] = useState<UnifiedListingAttribute[]>([]);
  const [showAllAttributes, setShowAllAttributes] = useState<boolean>(false);
  const [description, setDescription] = useState<string>("");

  // Dimensões e Peso (obrigatório quando destino = Shopee)
  const [weightGrams, setWeightGrams] = useState<string>("");
  const [lengthCm, setLengthCm] = useState<string>("");
  const [widthCm, setWidthCm] = useState<string>("");
  const [heightCm, setHeightCm] = useState<string>("");

  // Execução de publicação e feedback
  const [publishing, setPublishing] = useState<boolean>(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishErrorDetails, setPublishErrorDetails] = useState<string[]>([]);
  const [publishSuccess, setPublishSuccess] = useState<ClonePublishResponse | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [titleVariantIdx, setTitleVariantIdx] = useState<number>(0);
  const [titleAdjustedFeedback, setTitleAdjustedFeedback] = useState<boolean>(false);
  const [categoryFeedback, setCategoryFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const selectedTargetAccount = useMemo(
    () => targetAccounts.find((a) => a.id === targetAccountId) ?? null,
    [targetAccounts, targetAccountId]
  );

  const targetPlatform: CloneMarketplacePlatform =
    selectedTargetAccount?.platform ?? "mercadolivre";
  const maxTitleChars = targetPlatform === "shopee" ? 120 : 60;

  // Carrega rascunho completo da origem ao abrir o Drawer
  useEffect(() => {
    if (!open || !source?.externalId) return;

    let cancelled = false;
    setLoadingPreview(true);
    setPreviewError(null);
    setPublishError(null);
    setPublishErrorDetails([]);
    setPublishSuccess(null);
    setToastMessage(null);
    setShowAllAttributes(false);

    const qs = new URLSearchParams();
    if (source.sourceAccountId) qs.set("sourceAccountId", source.sourceAccountId);
    if (source.sellerId) qs.set("sourceSellerId", source.sellerId);

    fetch(
      `/api/listings/${encodeURIComponent(source.externalId)}/clone-preview?${qs.toString()}`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (ClonePreviewResponse & { error?: string })
          | null;
        if (!res.ok || !json?.success || !json.draft) {
          throw new Error(json?.error || "Falha ao carregar dados do anúncio de origem.");
        }
        if (cancelled) return;

        const d = json.draft;
        setDraft(d);
        setValidation(json.validation);
        setTargetAccounts(json.available_target_accounts || []);

        const initialTarget =
          json.validation.target_account_id ||
          json.available_target_accounts.find((a) => !a.is_same_as_source && a.status === "online")
            ?.id ||
          json.available_target_accounts[0]?.id ||
          "";

        setTargetAccountId(initialTarget);
        setTitle(d.title);
        setSku(d.sku || "");
        setBaseSourcePrice(d.price);
        setPrice(Number(d.price.toFixed(2)));
        setAdjustMode("pct");
        setAdjustValue("0");
        setStock(Math.max(1, d.available_quantity));
        setListingType(d.listing_type_id);
        setFreeShipping(d.free_shipping);
        setInitialStatus("active");
        setLinkErpProduct(Boolean(d.erp_context));
        setCategoryId(json.validation.category_id || d.category_id);
        setPictures(d.pictures);
        setAttributes(d.attributes);
        setDescription(d.plain_text_description);

        setWeightGrams(
          d.package_dimensions.weight_grams ? String(d.package_dimensions.weight_grams) : ""
        );
        setLengthCm(
          d.package_dimensions.length_cm ? String(d.package_dimensions.length_cm) : ""
        );
        setWidthCm(
          d.package_dimensions.width_cm ? String(d.package_dimensions.width_cm) : ""
        );
        setHeightCm(
          d.package_dimensions.height_cm ? String(d.package_dimensions.height_cm) : ""
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewError(
            err instanceof Error ? err.message : "Erro ao consultar anúncio de origem."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, source?.externalId, source?.sellerId, source?.sourceAccountId]);

  const revalidateForTarget = useCallback(
    async (nextAccountId: string, overrideCatId?: string, showFeedback = false) => {
      if (!source?.externalId) return;
      const effectiveAccountId = nextAccountId || targetAccountId;
      if (!effectiveAccountId) {
        if (showFeedback) {
          setCategoryFeedback({
            type: "error",
            text: "Selecione uma conta de destino antes de validar a categoria.",
          });
        }
        return;
      }

      setValidatingTarget(true);
      if (showFeedback) setCategoryFeedback(null);

      try {
        const qs = new URLSearchParams();
        qs.set("targetAccountId", effectiveAccountId);
        if (source.sellerId) qs.set("sourceSellerId", source.sellerId);
        if (overrideCatId !== undefined && overrideCatId.trim() !== "") {
          qs.set("categoryId", overrideCatId.trim());
        }

        const res = await fetch(
          `/api/listings/${encodeURIComponent(source.externalId)}/clone-preview?${qs.toString()}`,
          { cache: "no-store" }
        );
        const json = (await res.json().catch(() => null)) as
          | (ClonePreviewResponse & { error?: string })
          | null;

        if (!res.ok || !json?.success || !json.validation) {
          if (showFeedback) {
            setCategoryFeedback({
              type: "error",
              text: json?.error || `Falha ao validar categoria (HTTP ${res.status}).`,
            });
          }
          return;
        }

        setValidation(json.validation);
        if (overrideCatId === undefined) {
          setCategoryId(json.validation.category_id || "");
        }

        if (showFeedback) {
          const catLabel = json.validation.category_name
            ? `${json.validation.category_id} (${json.validation.category_name})`
            : json.validation.category_id || "Informada";
          setCategoryFeedback({
            type: "success",
            text: `Categoria ${catLabel} validada — ${json.validation.required_attributes.length} atributo(s) obrigatório(s) verificado(s).`,
          });
        }
      } catch (err) {
        if (showFeedback) {
          setCategoryFeedback({
            type: "error",
            text:
              err instanceof Error
                ? err.message
                : "Erro de rede ao validar categoria.",
          });
        }
      } finally {
        setValidatingTarget(false);
      }
    },
    [source?.externalId, source?.sellerId, targetAccountId]
  );

  const handleTargetAccountChange = (nextId: string) => {
    setTargetAccountId(nextId);
    setPublishSuccess(null);
    setPublishError(null);
    setPublishErrorDetails([]);
    revalidateForTarget(nextId);
  };

  // Ajuste rápido de preço (% ou R$)
  const applyQuickPriceAdjustment = (mode: "pct" | "brl", rawVal: string) => {
    setAdjustMode(mode);
    setAdjustValue(rawVal);
    const num = Number(rawVal.replace(",", "."));
    if (!Number.isFinite(num) || baseSourcePrice <= 0) return;

    const computed =
      mode === "pct" ? baseSourcePrice * (1 + num / 100) : baseSourcePrice + num;
    setPrice(Math.max(0.5, Number(computed.toFixed(2))));
  };

  // Atualização de atributo individual
  const upsertAttributeValue = (
    attrId: string,
    attrName: string,
    nextValueName: string,
    nextValueId?: string | null
  ) => {
    const cleanId = attrId.trim().toUpperCase();
    setAttributes((prev) => {
      const idx = prev.findIndex((a) => a.id.toUpperCase() === cleanId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = {
          ...copy[idx],
          value_name: nextValueName,
          ...(nextValueId !== undefined ? { value_id: nextValueId } : {}),
        };
        return copy;
      }
      return [
        ...prev,
        {
          id: cleanId,
          name: attrName || cleanId,
          value_id: nextValueId ?? null,
          value_name: nextValueName,
        },
      ];
    });
  };

  // Calcula status em tempo real dos atributos obrigatórios conforme edição do usuário
  const liveRequiredAttributes = useMemo(() => {
    if (!validation) return [];
    const byId = new Map<string, UnifiedListingAttribute>();
    for (const a of attributes) {
      byId.set(a.id.toUpperCase(), a);
    }

    return validation.required_attributes.map((req) => {
      const edited = byId.get(req.id.toUpperCase());
      const currentVal = edited ? edited.value_name?.trim() || "" : req.current_value;
      const isFilled = currentVal.length > 0 || edited?.value_id === "-1";
      return {
        ...req,
        current_value: currentVal,
        filled: isFilled,
      };
    });
  }, [validation, attributes]);

  const missingRequiredAttrs = useMemo(
    () => liveRequiredAttributes.filter((r) => !r.filled),
    [liveRequiredAttributes]
  );

  // Reordenação e remoção de fotos
  const movePicture = (index: number, direction: -1 | 1) => {
    setPictures((prev) => {
      const targetIdx = index + direction;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
  };

  const removePicture = (index: number) => {
    setPictures((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;

    setPublishError(null);
    setPublishErrorDetails([]);

    if (!targetAccountId) {
      setPublishError("Selecione uma conta de destino para publicar.");
      return;
    }
    if (pictures.length === 0) {
      setPublishError("Mantenha pelo menos 1 imagem na galeria para publicar o anúncio.");
      return;
    }
    if (title.trim().length < 5) {
      setPublishError("Informe um título válido com pelo menos 5 caracteres.");
      return;
    }
    if (targetPlatform === "shopee") {
      if (
        !Number(weightGrams) ||
        !Number(lengthCm) ||
        !Number(widthCm) ||
        !Number(heightCm)
      ) {
        setPublishError(
          "Para publicar na Shopee, preencha Peso (g) e Dimensões (Comprimento, Largura e Altura em cm)."
        );
        return;
      }
    }

    setPublishing(true);

    try {
      const res = await fetch("/api/listings/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_listing_id: draft.source_listing_id,
          source_platform: draft.source_platform,
          source_account_id: draft.source_account_id,
          source_seller_id: draft.source_seller_id,
          target_account_id: targetAccountId,
          title: title.trim().slice(0, maxTitleChars),
          sku: sku.trim() || null,
          price: Number(price),
          available_quantity: Math.max(1, Math.floor(Number(stock) || 1)),
          category_id: categoryId.trim(),
          listing_type_id: listingType,
          condition: draft.condition,
          free_shipping: freeShipping,
          plain_text_description: description,
          pictures,
          attributes,
          sale_terms: draft.sale_terms,
          package_dimensions: {
            weight_grams: weightGrams ? Number(weightGrams) : null,
            length_cm: lengthCm ? Number(lengthCm) : null,
            width_cm: widthCm ? Number(widthCm) : null,
            height_cm: heightCm ? Number(heightCm) : null,
          },
          initial_status: initialStatus,
          link_erp_product: linkErpProduct,
          erp_product_id: draft.erp_context?.product_id ?? null,
        }),
      });

      const json = (await res.json().catch(() => null)) as ClonePublishResponse | null;

      if (!res.ok || !json?.success) {
        setPublishError(
          json?.error || "Não foi possível publicar o anúncio na loja de destino."
        );
        setPublishErrorDetails(json?.error_details ?? []);
        return;
      }

      setPublishSuccess(json);
      setToastMessage(
        `Anúncio ${json.created_external_id} publicado com sucesso em ${json.target_store_name}!`
      );
      onPublished?.(json);
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : "Falha de comunicação ao publicar anúncio."
      );
    } finally {
      setPublishing(false);
    }
  };

  if (!open || !source) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/55 backdrop-blur-xs">
      {/* Toast flutuante de sucesso */}
      {toastMessage && (
        <div className="fixed top-4 right-4 z-[60] max-w-md bg-emerald-900 text-white px-4 py-3 rounded-lg shadow-xl border border-emerald-700 flex items-center gap-2.5 text-xs">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="font-semibold flex-1">{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-emerald-300 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="bg-white w-full max-w-2xl h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden">
        {/* HEADER DO DRAWER */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-bold uppercase tracking-wide">
                Clonador Multi-Loja
              </span>
              <span className="text-[11px] font-mono text-slate-500">
                Origem: #{source.externalId}
              </span>
              {draft?.source_store_name && (
                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-bold">
                  {draft.source_platform === "shopee" ? "Shopee" : "ML"} •{" "}
                  {draft.source_store_name}
                </span>
              )}
            </div>
            <h2 className="text-sm font-bold text-slate-900 mt-1 line-clamp-1">
              {draft?.title || source.title || `Clonar Anúncio ${source.externalId}`}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
            aria-label="Fechar clonador"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* CORPO */}
        {loadingPreview ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <Loader2 className="w-7 h-7 text-[#3483FA] animate-spin" />
            <div className="text-xs font-bold text-slate-800">
              Extraindo fotos em alta resolução, ficha técnica e descrição da origem...
            </div>
            <p className="text-[11px] text-slate-500 max-w-sm">
              Consultando API oficial e validando atributos obrigatórios da categoria de destino.
            </p>
          </div>
        ) : previewError ? (
          <div className="flex-1 p-6 flex flex-col items-center justify-center text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-rose-500" />
            <div className="text-xs font-bold text-slate-900">
              Falha ao preparar clonagem do anúncio
            </div>
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded p-3 max-w-md">
              {previewError}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-slate-800 text-white rounded text-xs font-semibold cursor-pointer"
            >
              Fechar
            </button>
          </div>
        ) : draft ? (
          <form onSubmit={handlePublish} className="flex-1 flex flex-col min-h-0">
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* CARD DE SUCESSO PÓS-PUBLICAÇÃO */}
              {publishSuccess && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-300 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 text-emerald-900 font-bold text-xs">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>
                        Publicado com sucesso em {publishSuccess.target_store_name}!
                      </span>
                    </div>
                    <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800">
                      #{publishSuccess.created_external_id}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-emerald-800">
                    <span>
                      Status inicial:{" "}
                      <strong>
                        {publishSuccess.initial_status === "paused"
                          ? "Pausado / Não listado"
                          : "Ativo"}
                      </strong>
                    </span>
                    {publishSuccess.erp_linked && (
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-semibold inline-flex items-center gap-1">
                        <Link2 className="w-3 h-3" />
                        Vinculado ao mesmo Produto/Kit no ERP
                      </span>
                    )}
                  </div>

                  {publishSuccess.warnings && publishSuccess.warnings.length > 0 && (
                    <div className="p-2 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-0.5">
                      {publishSuccess.warnings.map((w, idx) => (
                        <div key={idx}>• {w}</div>
                      ))}
                    </div>
                  )}

                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    {publishSuccess.created_permalink && (
                      <a
                        href={publishSuccess.created_permalink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs inline-flex items-center gap-1.5 transition-colors"
                      >
                        <span>Abrir Novo Anúncio Criado</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setPublishSuccess(null)}
                      className="px-3 py-1.5 rounded bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100 font-semibold text-xs cursor-pointer"
                    >
                      Clonar para Outra Loja
                    </button>
                  </div>
                </div>
              )}

              {/* EXIBIÇÃO CLARA DE ERROS DA API */}
              {publishError && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-300 text-rose-900 space-y-1.5">
                  <div className="flex items-start gap-2 font-bold text-xs">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{publishError}</span>
                  </div>
                  {publishErrorDetails.length > 0 && (
                    <ul className="pl-6 list-disc text-[11px] text-rose-800 space-y-0.5">
                      {publishErrorDetails.map((det, idx) => (
                        <li key={idx}>{det}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* VÍNCULO ERP CENTRALIZADO (TINY / BLING) */}
              {draft.erp_context && (
                <div className="p-3 rounded-lg bg-sky-50/80 border border-sky-200 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Package className="w-4 h-4 text-sky-700 shrink-0" />
                    <div className="min-w-0">
                      <div className="font-bold text-sky-950 truncate">
                        Produto Mestre ERP: {draft.erp_context.product_name} (SKU:{" "}
                        {draft.erp_context.product_sku})
                      </div>
                      <div className="text-[11px] text-sky-800">
                        Custo apurado:{" "}
                        <strong>{formatBRL(draft.erp_context.computed_total_cost)}</strong> • Qtd/venda:{" "}
                        {draft.erp_context.quantity_per_sale}
                      </div>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-1.5 shrink-0 font-semibold text-[11px] text-sky-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={linkErpProduct}
                      onChange={(e) => setLinkErpProduct(e.target.checked)}
                      className="rounded border-sky-400 text-sky-600"
                    />
                    <span>Herdar vínculo ERP</span>
                  </label>
                </div>
              )}

              {/* 1. SELETOR DA CONTA DE DESTINO */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-800">
                    1. Conta / Loja de Destino
                  </label>
                  {validatingTarget && (
                    <span className="text-[11px] text-sky-600 inline-flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Validando destino...
                    </span>
                  )}
                </div>

                <select
                  value={targetAccountId}
                  onChange={(e) => handleTargetAccountChange(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#3483FA]"
                >
                  {targetAccounts.length === 0 && (
                    <option value="">Nenhuma conta conectada encontrada</option>
                  )}
                  {targetAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.platform === "shopee" ? "[Shopee]" : "[Mercado Livre]"}{" "}
                      {acc.account_name} (ID: {acc.seller_id})
                      {acc.is_same_as_source ? " — Mesma conta da origem" : ""}
                      {acc.status !== "online" ? ` — [${acc.status}]` : ""}
                    </option>
                  ))}
                </select>

                {selectedTargetAccount?.is_same_as_source && (
                  <div className="p-2 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>
                      Você selecionou a mesma loja da origem. Ajuste levemente o título ou tipo de anúncio (ex: Clássico vs Premium) para evitar bloqueio por duplicidade.
                    </span>
                  </div>
                )}
              </section>

              {/* 2. TÍTULO E ANTI-DUPLICIDADE */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="font-bold text-slate-800">
                    2. Título do Anúncio no Destino
                  </label>
                  <div className="flex items-center gap-2">
                    {titleAdjustedFeedback && (
                      <span className="text-[10.5px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                        ✓ Título ajustado
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const nextTitle = generateAntiDuplicateTitle(
                          draft.title,
                          title,
                          maxTitleChars,
                          titleVariantIdx
                        );
                        setTitle(nextTitle);
                        setTitleVariantIdx((prev) => (prev + 1) % 5);
                        setTitleAdjustedFeedback(true);
                        setTimeout(() => setTitleAdjustedFeedback(false), 2200);
                      }}
                      className="text-[11px] font-semibold text-[#3483FA] hover:underline cursor-pointer"
                    >
                      Ajuste rápido anti-duplicidade
                    </button>
                    {title !== draft.title && (
                      <button
                        type="button"
                        onClick={() => setTitle(draft.title)}
                        className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Restaurar
                      </button>
                    )}
                    <span
                      className={`font-mono text-[11px] font-bold ${
                        title.length > maxTitleChars
                          ? "text-rose-600"
                          : title.length > maxTitleChars - 6
                          ? "text-amber-600"
                          : "text-slate-500"
                      }`}
                    >
                      {title.length}/{maxTitleChars}
                    </span>
                  </div>
                </div>

                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={maxTitleChars + 20}
                  className={`w-full bg-white border rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none ${
                    title.length > maxTitleChars
                      ? "border-rose-400 focus:border-rose-600"
                      : "border-slate-300 focus:border-[#3483FA]"
                  }`}
                  required
                />
                {title.length > maxTitleChars && (
                  <p className="text-[11px] text-rose-600 font-medium">
                    O título será truncado em {maxTitleChars} caracteres no envio para{" "}
                    {targetPlatform === "shopee" ? "a Shopee" : "o Mercado Livre"}.
                  </p>
                )}
              </section>

              {/* 3. PREÇO E REGRA RÁPIDA DE AJUSTE */}
              <section className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="font-bold text-slate-800">
                    3. Preço & Regra Rápida de Ajuste
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Preço na origem: <strong>{formatBRL(baseSourcePrice)}</strong>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Preço Final na Loja Destino (R$)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.5"
                      value={price}
                      onChange={(e) => setPrice(Number(e.target.value) || 0)}
                      className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:border-[#3483FA]"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Ajuste sobre Origem (% ou R$)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <div className="inline-flex rounded-lg border border-slate-300 bg-white overflow-hidden shrink-0">
                        <button
                          type="button"
                          onClick={() => applyQuickPriceAdjustment("pct", adjustValue)}
                          className={`px-2.5 py-1.5 text-[11px] font-bold cursor-pointer ${
                            adjustMode === "pct"
                              ? "bg-[#3483FA] text-white"
                              : "text-slate-600 hover:bg-slate-100"
                          }`}
                        >
                          %
                        </button>
                        <button
                          type="button"
                          onClick={() => applyQuickPriceAdjustment("brl", adjustValue)}
                          className={`px-2.5 py-1.5 text-[11px] font-bold cursor-pointer ${
                            adjustMode === "brl"
                              ? "bg-[#3483FA] text-white"
                              : "text-slate-600 hover:bg-slate-100"
                          }`}
                        >
                          R$
                        </button>
                      </div>
                      <input
                        type="number"
                        step="0.5"
                        value={adjustValue}
                        onChange={(e) => applyQuickPriceAdjustment(adjustMode, e.target.value)}
                        placeholder="Ex: 5 ou -3"
                        className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[#3483FA]"
                      />
                    </div>
                  </div>
                </div>

                {/* Atalhos de compensação de tarifa */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10.5px] text-slate-500 mr-1">Atalhos:</span>
                  {[-5, 0, 5, 8, 12].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => applyQuickPriceAdjustment("pct", String(pct))}
                      className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-sky-50 hover:border-sky-300 text-[10.5px] font-semibold text-slate-700 cursor-pointer"
                    >
                      {pct === 0 ? "Original (0%)" : pct > 0 ? `+${pct}%` : `${pct}%`}
                    </button>
                  ))}
                </div>
              </section>

              {/* 4. ESTOQUE, SKU, MODALIDADE E STATUS INICIAL */}
              <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Estoque
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={stock}
                    onChange={(e) => setStock(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-900"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    SKU Interno
                  </label>
                  <input
                    type="text"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="Ex: PPF-001"
                    className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-900"
                  />
                </div>

                {targetPlatform === "mercadolivre" ? (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Tipo ML
                    </label>
                    <select
                      value={listingType}
                      onChange={(e) =>
                        setListingType(e.target.value as "gold_special" | "gold_pro")
                      }
                      className="w-full bg-white border border-slate-300 rounded-lg px-2 py-2 text-xs font-semibold text-slate-900"
                    >
                      <option value="gold_special">Clássico</option>
                      <option value="gold_pro">Premium</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Canal
                    </label>
                    <div className="px-2.5 py-2 rounded-lg bg-orange-50 border border-orange-200 text-[#EE4D2D] font-bold text-xs">
                      Shopee V2
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Status Inicial
                  </label>
                  <select
                    value={initialStatus}
                    onChange={(e) => setInitialStatus(e.target.value as CloneInitialStatus)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-2 py-2 text-xs font-semibold text-slate-900"
                  >
                    <option value="active">Ativo imediato</option>
                    <option value="paused">Pausado / Revisão</option>
                  </select>
                </div>
              </section>

              {targetPlatform === "mercadolivre" && (
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={freeShipping}
                    onChange={(e) => setFreeShipping(e.target.checked)}
                    className="rounded border-slate-300 text-[#3483FA]"
                  />
                  <span>Oferecer Frete Grátis por minha conta (Mercado Envios ME2)</span>
                </label>
              )}

              {/* 5. GALERIA DE FOTOS (REMOVER / REORDENAR) */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-800">
                    5. Galeria de Fotos ({pictures.length}{" "}
                    {targetPlatform === "shopee" ? "/ máx. 9 Shopee" : "/ máx. 12 ML"})
                  </label>
                  {pictures.length !== draft.pictures.length && (
                    <button
                      type="button"
                      onClick={() => setPictures(draft.pictures)}
                      className="text-[11px] font-semibold text-[#3483FA] hover:underline cursor-pointer"
                    >
                      Restaurar todas ({draft.pictures.length})
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5">
                  {pictures.map((url, idx) => (
                    <div
                      key={`${url}-${idx}`}
                      className="relative group rounded-lg border border-slate-200 bg-white p-1 flex flex-col items-center shadow-2xs"
                    >
                      {idx === 0 && (
                        <span className="absolute top-1 left-1 z-10 px-1.5 py-0.2 rounded bg-emerald-600 text-white text-[9px] font-bold">
                          CAPA
                        </span>
                      )}
                      <div className="w-full aspect-square overflow-hidden rounded flex items-center justify-center bg-slate-50">
                        <img
                          src={url}
                          alt={`Foto ${idx + 1}`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="mt-1 w-full flex items-center justify-between gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => movePicture(idx, -1)}
                          className="p-1 rounded hover:bg-slate-100 disabled:opacity-30 text-slate-600 cursor-pointer"
                          title="Mover para esquerda"
                        >
                          <ArrowLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removePicture(idx)}
                          className="p-1 rounded hover:bg-rose-50 text-rose-600 cursor-pointer"
                          title="Remover foto"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === pictures.length - 1}
                          onClick={() => movePicture(idx, 1)}
                          className="p-1 rounded hover:bg-slate-100 disabled:opacity-30 text-slate-600 cursor-pointer"
                          title="Mover para direita"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* 6. CATEGORIA E ATRIBUTOS OBRIGATÓRIOS */}
              <section className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-bold text-slate-800">
                    6. Categoria & Ficha Técnica Obrigatória
                  </span>

                  {missingRequiredAttrs.length === 0 && categoryId.trim() ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10.5px] font-bold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                      Atributos obrigatórios completos ({liveRequiredAttributes.length})
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10.5px] font-bold inline-flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 text-amber-700" />
                      {missingRequiredAttrs.length} campo(s) obrigatório(s) pendente(s)
                    </span>
                  )}
                </div>

                {/* Linha de Categoria */}
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      ID da Categoria ({targetPlatform === "shopee" ? "Shopee" : "Mercado Livre"})
                      {validation?.category_name ? ` — ${validation.category_name}` : ""}
                    </label>
                    <input
                      type="text"
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      placeholder={targetPlatform === "shopee" ? "Ex: 100636" : "Ex: MLB271599"}
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-900"
                      required
                    />
                  </div>
                  <button
                    type="button"
                    disabled={validatingTarget || !categoryId.trim()}
                    onClick={() => revalidateForTarget(targetAccountId, categoryId, true)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${validatingTarget ? "animate-spin text-[#3483FA]" : ""}`}
                    />
                    <span>{validatingTarget ? "Validando..." : "Validar Categoria"}</span>
                  </button>
                </div>

                {categoryFeedback && (
                  <div
                    className={`p-2 rounded text-[11px] font-semibold flex items-center gap-1.5 ${
                      categoryFeedback.type === "success"
                        ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
                        : "bg-rose-50 border border-rose-200 text-rose-800"
                    }`}
                  >
                    {categoryFeedback.type === "success" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                    )}
                    <span>{categoryFeedback.text}</span>
                  </div>
                )}

                {/* Sugestões de categoria Shopee */}
                {targetPlatform === "shopee" &&
                  validation?.shopee_recommended_categories &&
                  validation.shopee_recommended_categories.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10.5px] text-slate-500">Sugeridas pela Shopee:</span>
                      {validation.shopee_recommended_categories.map((rec) => (
                        <button
                          key={rec.category_id}
                          type="button"
                          onClick={() => {
                            const idStr = String(rec.category_id);
                            setCategoryId(idStr);
                            revalidateForTarget(targetAccountId, idStr);
                          }}
                          className={`px-2 py-0.5 rounded border text-[10.5px] font-mono font-semibold cursor-pointer ${
                            categoryId === String(rec.category_id)
                              ? "bg-orange-100 border-orange-400 text-[#EE4D2D]"
                              : "bg-slate-50 border-slate-300 text-slate-700 hover:bg-orange-50"
                          }`}
                        >
                          #{rec.category_id}
                        </button>
                      ))}
                    </div>
                  )}

                {/* Avisos de validação */}
                {validation?.warnings && validation.warnings.length > 0 && (
                  <div className="p-2.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
                    {validation.warnings.map((w, idx) => (
                      <div key={idx}>• {w}</div>
                    ))}
                  </div>
                )}

                {/* Destaque em amarelo apenas para atributos obrigatórios faltantes */}
                {missingRequiredAttrs.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-50/90 border border-amber-300 space-y-2.5">
                    <div className="text-[11px] font-bold text-amber-950">
                      Preencha os atributos obrigatórios pendentes desta categoria:
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {missingRequiredAttrs.map((req) => (
                        <div key={req.id}>
                          <label className="block text-[11px] font-bold text-amber-950 mb-1">
                            {req.name} <span className="text-rose-600">*</span>
                          </label>
                          {req.allowed_values && req.allowed_values.length > 0 ? (
                            <select
                              value={req.current_value}
                              onChange={(e) => {
                                const selectedOpt = req.allowed_values?.find(
                                  (o) => o.name === e.target.value
                                );
                                upsertAttributeValue(
                                  req.id,
                                  req.name,
                                  e.target.value,
                                  selectedOpt?.id ?? null
                                );
                              }}
                              className="w-full bg-white border border-amber-400 rounded px-2.5 py-1.5 text-xs text-slate-900"
                            >
                              <option value="">Selecione...</option>
                              {req.allowed_values.map((opt) => (
                                <option key={opt.id} value={opt.name}>
                                  {opt.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={req.current_value}
                              onChange={(e) =>
                                upsertAttributeValue(req.id, req.name, e.target.value)
                              }
                              placeholder={req.hint || `Informe ${req.name}`}
                              className="w-full bg-white border border-amber-400 rounded px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Botão expansível para inspecionar todos os atributos herdados da origem */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAllAttributes((prev) => !prev)}
                    className="text-[11px] font-semibold text-slate-600 hover:text-[#3483FA] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>
                      {showAllAttributes
                        ? "Ocultar ficha técnica herdada"
                        : `Revisar ficha técnica herdada (${attributes.length} atributos limpos)`}
                    </span>
                    {showAllAttributes ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {showAllAttributes && (
                    <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto p-2.5 bg-slate-50 rounded border border-slate-200">
                      {attributes.map((attr) => (
                        <div key={attr.id}>
                          <label className="block text-[10.5px] font-semibold text-slate-600 truncate">
                            {attr.name || attr.id}
                          </label>
                          <input
                            type="text"
                            value={attr.value_name || ""}
                            onChange={(e) =>
                              upsertAttributeValue(attr.id, attr.name, e.target.value)
                            }
                            className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-[11px] text-slate-800 mt-0.5"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* 7. DIMENSÕES E PESO DO PACOTE (OBRIGATÓRIO NA SHOPEE) */}
              <section
                className={`p-3.5 rounded-lg border space-y-2.5 ${
                  targetPlatform === "shopee"
                    ? "bg-orange-50/50 border-orange-200"
                    : "bg-slate-50 border-slate-200"
                }`}
              >
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="font-bold text-slate-800 inline-flex items-center gap-1.5">
                    <Scale className="w-3.5 h-3.5 text-slate-600" />
                    <span>
                      7. Peso & Dimensões da Embalagem{" "}
                      {targetPlatform === "shopee" ? "(Obrigatório na Shopee)" : "(Opcional ML)"}
                    </span>
                  </span>
                  {draft.package_dimensions.source === "erp_product" && (
                    <span className="text-[10.5px] font-semibold text-emerald-700">
                      Pré-preenchido do Produto ERP
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      Peso (gramas) {targetPlatform === "shopee" && "*"}
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={weightGrams}
                      onChange={(e) => setWeightGrams(e.target.value)}
                      placeholder="Ex: 350"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      Comprimento (cm) {targetPlatform === "shopee" && "*"}
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.1"
                      value={lengthCm}
                      onChange={(e) => setLengthCm(e.target.value)}
                      placeholder="Ex: 25"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      Largura (cm) {targetPlatform === "shopee" && "*"}
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.1"
                      value={widthCm}
                      onChange={(e) => setWidthCm(e.target.value)}
                      placeholder="Ex: 18"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                      Altura (cm) {targetPlatform === "shopee" && "*"}
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.1"
                      value={heightCm}
                      onChange={(e) => setHeightCm(e.target.value)}
                      placeholder="Ex: 8"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                </div>
              </section>

              {/* 8. DESCRIÇÃO EM TEXTO PLANO */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-800">8. Descrição do Anúncio</label>
                  <span className="text-[10.5px] text-slate-400">
                    {description.length.toLocaleString("pt-BR")} caracteres
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Descrição comercial e especificações do produto..."
                  className="w-full bg-white border border-slate-300 rounded-lg p-3 text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-[#3483FA]"
                />
              </section>
            </div>

            {/* FOOTER FIXO DE EXECUÇÃO */}
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <div className="text-[11px] text-slate-500 truncate">
                {selectedTargetAccount ? (
                  <span>
                    Destino:{" "}
                    <strong className="text-slate-800">
                      {selectedTargetAccount.account_name}
                    </strong>{" "}
                    • {formatBRL(price)}
                  </span>
                ) : (
                  <span>Selecione a loja de destino acima</span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={publishing}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold text-xs transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={publishing || !targetAccountId}
                  className={`px-4 py-2 rounded-lg text-white font-bold text-xs shadow-2xs inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 ${
                    targetPlatform === "shopee"
                      ? "bg-[#EE4D2D] hover:bg-[#d84122]"
                      : "bg-[#3483FA] hover:bg-sky-700"
                  }`}
                >
                  {publishing ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Publicando na Loja Destino...</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Publicar na Loja Destino</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
