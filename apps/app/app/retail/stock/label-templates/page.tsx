import { requireAdminSession } from "@/lib/guard";
import StickerTemplatesApp from "./StickerTemplatesApp";

export const dynamic = "force-dynamic";

// Sticker Templates (owner Dec 9, 2026) — separate page, every
// sticker type at its standard size.
export default async function RetailStickerTemplatesPage() {
  await requireAdminSession();
  return <StickerTemplatesApp />;
}
