"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Loader2,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Store,
} from "lucide-react";

interface ConnectedStoreSummary {
  id: string;
  platform: "mercadolivre" | "shopee";
  seller_id: string;
  store_key?: string;
  account_name: string;
  status: string;
}

interface TelegramLogEntry {
  id: string;
  platform: "mercadolivre" | "shopee";
  store_id: string;
  event_type: "sale" | "return";
  resource_id: string;
  status: "sent" | "failed";
  error_message: string | null;
  created_at: string;
}

interface TelegramAlertsSettingsTabProps {
  erpUrl: string;
  mlAccounts: ConnectedStoreSummary[];
  shopeeAccounts: ConnectedStoreSummary[];
}

function parseOptionalTopicId(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

export function TelegramAlertsSettingsTab({
  erpUrl,
  mlAccounts,
  shopeeAccounts,
}: TelegramAlertsSettingsTabProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingType, setTestingType] = useState<"sale" | "return" | null>(null);

  const [schemaReady, setSchemaReady] = useState(true);
  const [botTokenConfigured, setBotTokenConfigured] = useState(false);

  const [chatId, setChatId] = useState("");
  const [topicIdSales, setTopicIdSales] = useState("");
  const [topicIdReturns, setTopicIdReturns] = useState("");
  const [topicIdSystem, setTopicIdSystem] = useState("");
  const [notifySales, setNotifySales] = useState(true);
  const [notifyReturns, setNotifyReturns] = useState(true);
  const [storeAliases, setStoreAliases] = useState<Record<string, string>>({});

  const [apiStores, setApiStores] = useState<ConnectedStoreSummary[]>([]);
  const [recentLogs, setRecentLogs] = useState<TelegramLogEntry[]>([]);

  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [copiedKey, setCopiedKey] = useState<"ml" | "shopee" | null>(null);

  const combinedStores = useMemo(() => {
    if (apiStores.length > 0) return apiStores;
    return [...mlAccounts, ...shopeeAccounts];
  }, [apiStores, mlAccounts, shopeeAccounts]);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/telegram/config", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Falha ao carregar configurações do Telegram.");
      }

      setSchemaReady(json.schemaReady !== false);
      setBotTokenConfigured(Boolean(json.botTokenConfigured));
      if (Array.isArray(json.stores)) {
        setApiStores(json.stores);
      }
      if (Array.isArray(json.recentLogs)) {
        setRecentLogs(json.recentLogs);
      }

      if (json.config) {
        setChatId(String(json.config.chat_id ?? ""));
        setTopicIdSales(
          json.config.topic_id_sales != null ? String(json.config.topic_id_sales) : ""
        );
        setTopicIdReturns(
          json.config.topic_id_returns != null ? String(json.config.topic_id_returns) : ""
        );
        setTopicIdSystem(
          json.config.topic_id_system != null ? String(json.config.topic_id_system) : ""
        );
        setNotifySales(json.config.notify_sales !== false);
        setNotifyReturns(json.config.notify_returns !== false);
        setStoreAliases(
          json.config.store_aliases && typeof json.config.store_aliases === "object"
            ? json.config.store_aliases
            : {}
        );
      }
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : "Erro ao consultar configurações de alertas.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  function getAliasKey(store: ConnectedStoreSummary): string {
    return `${store.platform}:${store.seller_id}`;
  }

  function getAliasValue(store: ConnectedStoreSummary): string {
    const compositeKey = getAliasKey(store);
    return storeAliases[compositeKey] ?? storeAliases[store.seller_id] ?? "";
  }

  function handleChangeStoreAlias(store: ConnectedStoreSummary, value: string) {
    const compositeKey = getAliasKey(store);
    setStoreAliases((prev) => ({
      ...prev,
      [compositeKey]: value,
      [store.seller_id]: value,
    }));
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/telegram/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId.trim(),
          topic_id_sales: parseOptionalTopicId(topicIdSales),
          topic_id_returns: parseOptionalTopicId(topicIdReturns),
          topic_id_system: parseOptionalTopicId(topicIdSystem),
          notify_sales: notifySales,
          notify_returns: notifyReturns,
          store_aliases: storeAliases,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao salvar configurações do Telegram.");
      }

      setFeedback({
        type: "success",
        message: "Configurações e apelidos de lojas salvos com sucesso!",
      });
      await loadConfig();
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error ? err.message : "Falha ao salvar configurações.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSend(eventType: "sale" | "return") {
    setTestingType(eventType);
    setFeedback(null);

    try {
      const firstStore = combinedStores[0];
      const sampleAlias = firstStore
        ? getAliasValue(firstStore).trim() || firstStore.account_name
        : "ML - CNPJ Matriz";

      const topicId =
        eventType === "sale"
          ? parseOptionalTopicId(topicIdSales)
          : parseOptionalTopicId(topicIdReturns);

      const res = await fetch("/api/telegram/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_type: eventType,
          chat_id: chatId.trim(),
          topic_id: topicId,
          sample_store_alias: sampleAlias,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(
          json.error || "A API do Telegram recusou o envio da mensagem de teste."
        );
      }

      setFeedback({
        type: "success",
        message: `${json.message}${
          json.messageId ? ` (Message ID: #${json.messageId})` : ""
        }`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error ? err.message : "Erro ao disparar teste no Telegram.",
      });
    } finally {
      setTestingType(null);
    }
  }

  function copyWebhookUrl(kind: "ml" | "shopee", url: string) {
    navigator.clipboard.writeText(url);
    setCopiedKey(kind);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  const baseOrigin = erpUrl.replace(/\/$/, "");
  const mlWebhookUrl = `${baseOrigin}/api/webhooks/mercadolivre`;
  const shopeeWebhookUrl = `${baseOrigin}/api/webhooks/shopee`;

  return (
    <div className="space-y-4">
      {!schemaReady && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-3.5 text-xs text-amber-950 flex items-start gap-3">
          <Database className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-bold">
              Ativação Pendente no Banco de Dados (Supabase SQL Editor)
            </div>
            <p className="text-[11px] text-amber-900 leading-relaxed">
              Execute a nova migration isolada no SQL Editor do Supabase para criar as tabelas{" "}
              <code>telegram_alert_configs</code> e <code>telegram_notification_logs</code>:
            </p>
            <code className="block bg-white border border-amber-200 rounded px-2.5 py-1.5 font-mono text-[11px] text-slate-800">
              supabase/migrations/20261208110000_create_telegram_operational_alerts.sql
            </code>
          </div>
        </div>
      )}

      {!botTokenConfigured && !loading && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-xs text-amber-900 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <strong>Variável TELEGRAM_BOT_TOKEN não detectada no servidor.</strong>
            <p className="text-[11px] text-amber-800 mt-0.5">
              Adicione <code>TELEGRAM_BOT_TOKEN=seu_token_do_botfather</code> nas variáveis de
              ambiente da Vercel (e no <code>.env.local</code>) e adicione o Bot como administrador
              do seu Supergrupo privado no Telegram.
            </p>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          )}
          <div className="font-medium leading-relaxed">{feedback.message}</div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        {/* Formulário Principal de Grupo, Tópicos e Apelidos das 4 Lojas */}
        <form
          onSubmit={handleSaveConfig}
          className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center">
                <Bell className="w-4 h-4 text-sky-600" />
              </div>
              <div>
                <h3 className="text-xs font-bold text-slate-900">
                  Alertas Operacionais no Telegram (Supergrupo &amp; Tópicos)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Monitoramento em tempo real de Novas Vendas e Devoluções/Reclamações para as lojas ML e Shopee
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`text-[10px] px-2.5 py-1 rounded-full border font-bold inline-flex items-center gap-1.5 ${
                  botTokenConfigured
                    ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                    : "bg-slate-100 border-slate-300 text-slate-600"
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {botTokenConfigured ? "Bot Token Ativo" : "Bot Token Pendente"}
              </span>
            </div>
          </div>

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
              <span>Carregando parâmetros do Telegram...</span>
            </div>
          ) : (
            <>
              {/* IDs do Grupo e Tópicos (message_thread_id) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Chat ID do Grupo Privado / Supergrupo *
                  </label>
                  <input
                    type="text"
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                    placeholder="Ex: -1002145678901"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-sky-600"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Supergrupos com Tópicos no Telegram sempre iniciam com <code>-100</code>.
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Topic ID — Novas Vendas (Opcional)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={topicIdSales}
                    onChange={(e) => setTopicIdSales(e.target.value)}
                    placeholder="Ex: 2 (vazio = tópico Geral)"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-sky-600"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Topic ID — Devoluções &amp; Reclamações (Opcional)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={topicIdReturns}
                    onChange={(e) => setTopicIdReturns(e.target.value)}
                    placeholder="Ex: 4 (vazio = tópico Geral)"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-sky-600"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Topic ID — Alertas de Sistema / Tokens (Opcional)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={topicIdSystem}
                    onChange={(e) => setTopicIdSystem(e.target.value)}
                    placeholder="Ex: 6 (reservado para avisos operacionais do sistema)"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-sky-600"
                  />
                </div>
              </div>

              {/* Toggles de Ativação */}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                <div className="text-[11px] font-bold text-slate-800">
                  Eventos Monitorados Automaticamente
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-white border border-slate-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={notifySales}
                      onChange={(e) => setNotifySales(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                    <div>
                      <div className="font-bold text-slate-900 text-[11px]">
                        Alertas de Novas Vendas
                      </div>
                      <div className="text-[10px] text-slate-500">
                        ML (<code>orders_v2</code> pagos) e Shopee (<code>READY_TO_SHIP</code>)
                      </div>
                    </div>
                  </label>

                  <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-white border border-slate-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={notifyReturns}
                      onChange={(e) => setNotifyReturns(e.target.checked)}
                      className="rounded border-slate-300 text-rose-600"
                    />
                    <div>
                      <div className="font-bold text-slate-900 text-[11px]">
                        Alertas de Devoluções / Reclamações
                      </div>
                      <div className="text-[10px] text-slate-500">
                        ML (<code>claims</code>) e Shopee (<code>return</code> / <code>refund</code>)
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              {/* Apelidos de Identificação das Lojas Conectadas (4 CNPJs) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">
                      Identificação Visual das Lojas nas Mensagens ({combinedStores.length}{" "}
                      {combinedStores.length === 1 ? "conta conectada" : "contas conectadas"})
                    </h4>
                    <p className="text-[10px] text-slate-500">
                      Defina como cada CNPJ aparecerá no cabeçalho do alerta (ex: <em>ML - CNPJ Matriz</em>,{" "}
                      <em>Shopee - Conta 1</em>). Se vazio, usa o nome atual da loja no ERP.
                    </p>
                  </div>
                </div>

                {combinedStores.length === 0 ? (
                  <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 text-[11px] text-slate-600">
                    Nenhuma loja conectada ainda. Conecte suas contas na aba{" "}
                    <strong>Contas de Marketplaces</strong> para personalizar os apelidos.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {combinedStores.map((store) => {
                      const isShopee = store.platform === "shopee";
                      return (
                        <div
                          key={`${store.platform}-${store.seller_id}`}
                          className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 truncate">
                              <Store
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  isShopee ? "text-amber-600" : "text-sky-600"
                                }`}
                              />
                              <span className="truncate">{store.account_name}</span>
                            </span>
                            <span
                              className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border shrink-0 ${
                                isShopee
                                  ? "bg-amber-50 border-amber-200 text-amber-900"
                                  : "bg-sky-50 border-sky-200 text-sky-900"
                              }`}
                            >
                              {isShopee ? "Shopee" : "ML"} · {store.seller_id}
                            </span>
                          </div>

                          <input
                            type="text"
                            value={getAliasValue(store)}
                            onChange={(e) => handleChangeStoreAlias(store, e.target.value)}
                            placeholder={`Ex: ${
                              isShopee ? "Shopee" : "ML"
                            } - ${store.account_name}`}
                            className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:outline-none focus:border-sky-600"
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Botões de Ação e Disparo Real de Teste */}
              <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={testingType !== null || !chatId.trim()}
                    onClick={() => handleTestSend("sale")}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-900 text-xs font-bold transition-colors"
                  >
                    {testingType === "sale" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5 text-emerald-700" />
                    )}
                    <span>Testar Envio (Vendas)</span>
                  </button>

                  <button
                    type="button"
                    disabled={testingType !== null || !chatId.trim()}
                    onClick={() => handleTestSend("return")}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-900 text-xs font-bold transition-colors"
                  >
                    {testingType === "return" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5 text-rose-700" />
                    )}
                    <span>Testar Envio (Devoluções)</span>
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-bold shadow-2xs transition-colors"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>Salvar Configurações</span>
                </button>
              </div>
            </>
          )}
        </form>

        {/* Coluna Lateral: Endpoints de Webhook e Últimos Logs */}
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3 text-xs">
            <h4 className="text-xs font-bold text-slate-900">
              URLs de Webhook para os 4 Canais
            </h4>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-700">Mercado Livre DevCenter</span>
                <span className="font-mono text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 rounded">
                  orders_v2 · claims
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  aria-label="Webhook Mercado Livre"
                  value={mlWebhookUrl}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded px-2 py-1.5 font-mono text-[10px] text-slate-800 select-all"
                />
                <button
                  type="button"
                  onClick={() => copyWebhookUrl("ml", mlWebhookUrl)}
                  className="px-2 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-bold inline-flex items-center gap-1"
                >
                  {copiedKey === "ml" ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {copiedKey === "ml" ? "OK" : "Copiar"}
                </button>
              </div>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-700">Shopee Open Platform Push</span>
                <span className="font-mono text-[10px] text-amber-800 bg-amber-50 border border-amber-200 px-1.5 rounded">
                  order_status · return
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  aria-label="Webhook Shopee"
                  value={shopeeWebhookUrl}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded px-2 py-1.5 font-mono text-[10px] text-slate-800 select-all"
                />
                <button
                  type="button"
                  onClick={() => copyWebhookUrl("shopee", shopeeWebhookUrl)}
                  className="px-2 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-bold inline-flex items-center gap-1"
                >
                  {copiedKey === "shopee" ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {copiedKey === "shopee" ? "OK" : "Copiar"}
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-900">
                Últimos Disparos (Idempotência)
              </h4>
              <button
                type="button"
                onClick={loadConfig}
                className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
                title="Atualizar logs"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>

            {recentLogs.length === 0 ? (
              <p className="text-[11px] text-slate-500 py-3">
                Nenhum evento de webhook registrado ainda em{" "}
                <code>telegram_notification_logs</code>.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {recentLogs.map((log) => (
                  <div key={log.id} className="py-2 space-y-0.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-slate-800">
                        {log.event_type === "sale" ? "VENDA" : "DEVOLUÇÃO"} #{log.resource_id}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                          log.status === "sent"
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-rose-50 text-rose-700 border border-rose-200"
                        }`}
                      >
                        {log.status === "sent" ? "Enviado" : "Falhou"}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-500 flex items-center justify-between">
                      <span>
                        {log.platform === "shopee" ? "Shopee" : "ML"} · Loja {log.store_id}
                      </span>
                      <span>
                        {new Date(log.created_at).toLocaleString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    {log.error_message && (
                      <div className="text-[10px] text-rose-700 truncate" title={log.error_message}>
                        {log.error_message}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
