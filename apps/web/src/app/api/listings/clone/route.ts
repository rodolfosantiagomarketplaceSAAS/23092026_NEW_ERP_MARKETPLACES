import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { applyTenantFilter, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import { clonePublishRequestSchema } from "@/lib/validators/listing-cloner";
import { executeListingClone } from "@/lib/cloner/listing-cloner-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const sourceListingId = request.nextUrl.searchParams.get("sourceListingId")?.trim();
  const admin = createSupabaseAdminClient();

  let query = applyTenantFilter(
    admin
      .from("listing_clone_logs")
      .select(
        "id, source_listing_id, source_store_name, target_platform, target_store_name, status, created_external_id, created_permalink, published_price, error_message, created_at"
      )
      .order("created_at", { ascending: false })
      .limit(15),
    ctx
  );

  if (sourceListingId) {
    query = query.ilike("source_listing_id", sourceListingId);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingTableError(error)) {
      return NextResponse.json({ success: true, logs: [], migrationPending: true });
    }
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true, logs: data ?? [] });
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext();
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: "Não autenticado." },
        { status: 401 }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = clonePublishRequestSchema.safeParse(rawBody);

    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        {
          success: false,
          error: firstIssue?.message || "Dados inválidos para publicação do anúncio clonado.",
          error_details: parsed.error.issues.map(
            (iss) => `${iss.path.join(".") || "campo"}: ${iss.message}`
          ),
        },
        { status: 400 }
      );
    }

    const result = await executeListingClone(ctx, parsed.data);
    return NextResponse.json(result.body, { status: result.httpStatus });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Erro inesperado ao publicar anúncio clonado.";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
