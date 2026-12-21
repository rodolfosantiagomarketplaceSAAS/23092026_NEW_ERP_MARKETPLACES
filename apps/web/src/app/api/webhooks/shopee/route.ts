import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/security/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { resolveAccountShopeeConfig } from "@/lib/services/marketplaceIntegrations";
import { syncShopeeOrderFromWebhook } from "@/lib/shopee/shopee-sync";
import {
  dispatchTelegramTaskNonBlocking,
  handleShopeeWebhookTelegramAlert,
} from "@/lib/telegram-alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/webhooks/shopee
 * Healthcheck para verificação de URL no Console Shopee Open Platform V2.
 */
export async function GET() {
  return NextResponse.json(
    { ok: true, service: "shopee-webhook", code: 0, msg: "success" },
    { status: 200 }
  );
}

async function resolveShopeePartnerKeysForShop(shopId: string): Promise<string[]> {
  const keys = new Set<string>();
  const envKey = process.env.SHOPEE_PARTNER_KEY?.trim();
  if (envKey) keys.add(envKey);

  if (shopId) {
    try {
      const admin = createSupabaseAdminClient();
      const { data } = await admin
        .from("marketplace_integrations")
        .select("metadata")
        .eq("platform", "shopee")
        .eq("seller_id", shopId)
        .eq("is_active", true)
        .limit(2);

      for (const row of data ?? []) {
        const cfg = resolveAccountShopeeConfig(
          row?.metadata && typeof row.metadata === "object"
            ? (row.metadata as Record<string, unknown>)
            : null
        );
        if (cfg?.partnerKey) keys.add(cfg.partnerKey);
      }
    } catch {
      // Ignora erro de leitura auxiliar
    }
  }

  return Array.from(keys);
}

function verifyShopeePushHmac(params: {
  authorizationHeader: string | null;
  candidateUrls: string[];
  rawBodyText: string;
  partnerKeys: string[];
}): boolean {
  // Se nenhuma Partner Key estiver configurada ainda, aceita apenas se não houver assinatura obrigatória
  if (params.partnerKeys.length === 0) return true;

  const provided = (params.authorizationHeader || "").trim().toLowerCase();
  if (!provided) return false;

  for (const key of params.partnerKeys) {
    for (const url of params.candidateUrls) {
      const baseString = `${url}|${params.rawBodyText}`;
      const expected = crypto
        .createHmac("sha256", key)
        .update(baseString)
        .digest("hex")
        .toLowerCase();
      if (safeEqual(provided, expected)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * POST /api/webhooks/shopee
 * Receptor de Push Mechanism da Shopee Open Platform V2 (`order_status_push`, `return`/`refund`).
 * Responde HTTP 200 rapidamente e isola 100% qualquer erro de envio ao Telegram.
 */
export async function POST(request: NextRequest) {
  const rawBodyText = await request.text().catch(() => "");
  if (!rawBodyText) {
    return NextResponse.json({ code: 0, msg: "empty" }, { status: 200 });
  }

  let parsedBody: Record<string, unknown> | null = null;
  try {
    parsedBody = JSON.parse(rawBodyText) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "JSON inválido." }, { status: 400 });
  }

  const dataObj =
    parsedBody?.data && typeof parsedBody.data === "object"
      ? (parsedBody.data as Record<string, unknown>)
      : {};
  const shopId = String(parsedBody?.shop_id ?? dataObj.shop_id ?? "").trim();

  const partnerKeys = await resolveShopeePartnerKeysForShop(shopId);
  if (partnerKeys.length > 0) {
    const reqUrl = request.url;
    const publicBase = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/$/, "");
    const candidateUrls = Array.from(
      new Set(
        [
          reqUrl,
          publicBase ? `${publicBase}${request.nextUrl.pathname}${request.nextUrl.search}` : "",
        ].filter(Boolean)
      )
    );

    const validSig = verifyShopeePushHmac({
      authorizationHeader: request.headers.get("authorization"),
      candidateUrls,
      rawBodyText,
      partnerKeys,
    });

    if (!validSig) {
      return NextResponse.json(
        { ok: false, error: "Assinatura HMAC Shopee inválida." },
        { status: 401 }
      );
    }
  }

  // Ping de verificação do painel Shopee (`code: 0`)
  if (Number(parsedBody?.code) === 0 && !shopId) {
    return NextResponse.json({ code: 0, msg: "success" }, { status: 200 });
  }

  let syncOutcome: { synced: boolean; ordersUpserted: number; reason?: string } | null = null;
  try {
    syncOutcome = await syncShopeeOrderFromWebhook(parsedBody);
  } catch (err) {
    console.error(
      "[Webhook Shopee] Falha isolada ao sincronizar pedido:",
      err instanceof Error ? err.message : err
    );
  }

  try {
    await dispatchTelegramTaskNonBlocking(() =>
      handleShopeeWebhookTelegramAlert(parsedBody)
    );
  } catch {
    // Isolamento absoluto: jamais falha o retorno HTTP 200 para a Shopee
  }

  return NextResponse.json(
    { code: 0, msg: "success", ...(syncOutcome ? { sync: syncOutcome } : {}) },
    { status: 200 }
  );
}
