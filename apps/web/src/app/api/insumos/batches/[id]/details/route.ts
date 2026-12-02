import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: { id: string } }
) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const batchId = context.params.id;
  if (!batchId) {
    return NextResponse.json({ success: false, error: "Lote não informado." }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const { data, error } = await admin.rpc("fn_get_material_batch_details", {
      p_batch_id: batchId,
      p_organization_id: ctx.organizationId ?? null,
      p_user_id: ctx.userId,
    });

    if (error) {
      throw new Error(error.message);
    }
    if (!data) {
      return NextResponse.json(
        { success: false, error: "Lote não encontrado." },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, details: data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao consultar rastreabilidade do lote.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
