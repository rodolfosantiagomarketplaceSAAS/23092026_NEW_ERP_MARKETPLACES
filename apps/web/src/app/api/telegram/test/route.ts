import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { sendTelegramTestAlert } from "@/lib/telegram-alerts";

export const dynamic = "force-dynamic";

const testTelegramSchema = z.object({
  event_type: z.enum(["sale", "return"]),
  chat_id: z.string().trim().min(1, "Informe o Chat ID do grupo antes de testar.").max(64),
  topic_id: z
    .union([z.number().int().positive(), z.null(), z.undefined()])
    .transform((v) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null)),
  sample_store_alias: z.string().trim().max(120).optional(),
});

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = testTelegramSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Parâmetros de teste inválidos.",
      },
      { status: 400 }
    );
  }

  const result = await sendTelegramTestAlert({
    chatId: parsed.data.chat_id,
    topicId: parsed.data.topic_id,
    eventType: parsed.data.event_type,
    sampleStoreAlias: parsed.data.sample_store_alias,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        success: false,
        error: result.error,
      },
      { status: 400 }
    );
  }

  return NextResponse.json({
    success: true,
    messageId: result.messageId,
    message:
      parsed.data.event_type === "sale"
        ? "Mensagem de teste de Venda enviada com sucesso para o Telegram!"
        : "Mensagem de teste de Devolução / Reclamação enviada com sucesso para o Telegram!",
  });
}
