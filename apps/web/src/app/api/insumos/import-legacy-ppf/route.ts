import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST() {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();

  try {
    const { data, error } = await admin.rpc("fn_import_legacy_ppf_to_raw_materials", {
      p_organization_id: ctx.organizationId ?? null,
      p_user_id: ctx.userId,
    });

    if (error) throw new Error(error.message);

    return NextResponse.json({
      success: true,
      result: data,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Erro ao importar bobinas PPF existentes.";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
