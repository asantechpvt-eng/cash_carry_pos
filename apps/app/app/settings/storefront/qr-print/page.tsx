import { requireAdminSession } from "@/lib/guard";
import QrPrintSheet from "./QrPrintSheet";

export const dynamic = "force-dynamic";

// The QR-card print sheet. Deliberately NOT part of the receipt
// print path: its own page, its own print CSS (QrPrintSheet carries
// a scoped <style>), A4 paper — the global 80mm receipt rules never
// see a .receipt-print element here and stay inert.
export default async function QrPrintPage() {
  await requireAdminSession();
  return <QrPrintSheet />;
}
