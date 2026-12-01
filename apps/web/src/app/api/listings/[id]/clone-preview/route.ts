import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { buildListingClonePreview } from "@/lib/cloner/listing-cloner-service";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const ctx = await getAuthContext();
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: "Não autenticado." },
        { status: 401 }
      );
    }

    const rawId = decodeURIComponent(context.params.id || "").trim();
    if (!rawId) {
      return NextResponse.json(
        { success: false, error: "ID do anúncio de origem não informado." },
        { status: 400 }
      );
    }

    const { searchParams } = request.nextUrl;
    const sourceAccountId = searchParams.get("sourceAccountId") || null;
    const sourceSellerId = searchParams.get("sourceSellerId") || null;
    const targetAccountId = searchParams.get("targetAccountId") || null;
    const overrideCategoryId = searchParams.get("categoryId") || null;

    const preview = await buildListingClonePreview(ctx, {
      listingId: rawId,
      sourceAccountId,
      sourceSellerId,
      targetAccountId,
      overrideCategoryId,
    });

    return NextResponse.json(preview);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Não foi possível carregar os dados para clonagem do anúncio.";
    return NextResponse.json(
      { success: false, error: message },
      { status: 400 }
    );
  }
}
