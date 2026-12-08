import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getMarketplaceIntegrations } from "@/lib/services/marketplaceIntegrations";
import { isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import {
  loadTelegramAlertConfigForScope,
  type TelegramNotificationLogRecord,
} from "@/lib/telegram-alerts";

export const dynamic = "force-dynamic";

const nullableTopicIdSchema = z
  .union([z.number().int().positive(), z.null(), z.undefined()])
  .transform((v) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null));

const saveTelegramConfigSchema = z.object({
  chat_id: z
    .string()
    .trim()
    .max(64, "Chat ID muito longo.")
    .refine(
      (val) => val === "" || /^-?\d+$/.test(val),
      "O Chat ID do grupo no Telegram deve ser numérico (ex: -1001234567890)."
    ),
  topic_id_sales: nullableTopicIdSchema,
  topic_id_returns: nullableTopicIdSchema,
  topic_id_system: nullableTopicIdSchema,
  notify_sales: z.boolean().default(true),
  notify_returns: z.boolean().default(true),
  store_aliases: z.record(z.string().max(120), z.string().trim().max(120)).default({}),
});

export async function GET() {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const scope = {
    userId: ctx.userId,
    organizationId: ctx.organizationId,
  };

  try {
    const [configResult, stores, logsRes] = await Promise.all([
      loadTelegramAlertConfigForScope(scope),
      getMarketplaceIntegrations(scope).catch(() => []),
      (async () => {
        const admin = createSupabaseAdminClient();
        let q = admin
          .from("telegram_notification_logs")
          .select(
            "id, platform, store_id, event_type, resource_id, status, error_message, created_at"
          )
          .order("created_at", { ascending: false })
          .limit(15);

        q = ctx.organizationId
          ? q.eq("organization_id", ctx.organizationId)
          : q.eq("user_id", ctx.userId);

        return q;
      })(),
    ]);

    const recentLogs: TelegramNotificationLogRecord[] =
      !logsRes.error && Array.isArray(logsRes.data)
        ? (logsRes.data as Array<Record<string, unknown>>).map((row) => ({
            id: String(row.id),
            platform:
              row.platform === "shopee" ? "shopee" : "mercadolivre",
            store_id: String(row.store_id),
            event_type: row.event_type === "return" ? "return" : "sale",
            resource_id: String(row.resource_id),
            status: row.status === "failed" ? "failed" : "sent",
            error_message: row.error_message ? String(row.error_message) : null,
            created_at: String(row.created_at),
          }))
        : [];

    return NextResponse.json({
      success: true,
      schemaReady: configResult.schemaReady,
      botTokenConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
      config: configResult.config,
      stores: stores.map((s) => ({
        id: s.id,
        platform: s.platform,
        seller_id: s.seller_id,
        store_key: s.store_key,
        account_name: s.account_name,
        status: s.status,
      })),
      recentLogs,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Erro ao carregar configurações do Telegram.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = saveTelegramConfigSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Dados de configuração inválidos.",
      },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  try {
    const existing = await loadTelegramAlertConfigForScope({
      userId: ctx.userId,
      organizationId: ctx.organizationId,
    });

    if (!existing.schemaReady) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Execute a migration 20261208110000_create_telegram_operational_alerts.sql no SQL Editor do Supabase antes de salvar.",
        },
        { status: 409 }
      );
    }

    const cleanAliases: Record<string, string> = {};
    for (const [key, val] of Object.entries(d.store_aliases)) {
      const k = key.trim();
      const v = val.trim();
      if (k && v) cleanAliases[k] = v;
    }

    const record = {
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      chat_id: d.chat_id,
      topic_id_sales: d.topic_id_sales,
      topic_id_returns: d.topic_id_returns,
      topic_id_system: d.topic_id_system,
      notify_sales: d.notify_sales,
      notify_returns: d.notify_returns,
      store_aliases: cleanAliases,
      updated_at: nowIso,
    };

    const res = existing.config?.id
      ? await admin
          .from("telegram_alert_configs")
          .update(record)
          .eq("id", existing.config.id)
          .select("*")
          .single()
      : await admin.from("telegram_alert_configs").insert(record).select("*").single();

    if (res.error) {
      if (isMissingTableError(res.error)) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Execute a migration 20261208110000_create_telegram_operational_alerts.sql no SQL Editor do Supabase antes de salvar.",
          },
          { status: 409 }
        );
      }
      throw new Error(res.error.message);
    }

    return NextResponse.json({
      success: true,
      config: res.data,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Erro ao salvar configurações do Telegram.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
