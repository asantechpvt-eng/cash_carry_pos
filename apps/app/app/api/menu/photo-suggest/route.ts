import { NextResponse } from "next/server";
import { badRequest, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { PhotoSuggestError, searchSuggestedPhotos } from "@/lib/photo-suggest";

// GET /api/menu/photo-suggest?q=zinger+burger — stock-photo search for
// the item form's "Suggest image" picker (providers fan out
// server-side: Openverse + Wikimedia Commons, plus Pexels when a key
// is configured — see lib/photo-suggest.ts). Same access as every menu
// read (any signed-in tenant user); the picker itself only appears in
// the owner/supervisor item form. The response carries thumbnails and
// credits only — the downloadable URL stays server-side behind the
// suggestion id (see lib/photo-suggest.ts).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  if (q.length < 2) return badRequest("Type at least 2 characters to search photos");
  if (q.length > 80) return badRequest("Search text is too long — shorten it a little");
  try {
    const photos = await searchSuggestedPhotos(session.tenantId, q);
    return NextResponse.json({ photos });
  } catch (err) {
    if (err instanceof PhotoSuggestError) {
      return NextResponse.json(
        { error: err.userMessage },
        { status: err.status },
      );
    }
    throw err;
  }
}
