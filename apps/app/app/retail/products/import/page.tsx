import { requireAdminSession } from "@/lib/guard";
import ImportProducts from "./ImportProducts";

export const dynamic = "force-dynamic";

// Retail Catalog bulk import (Retail POS C1). Session + PIN via
// requireAdminSession; the writes go through POST /api/retail/products,
// which enforces the retail_catalog feature (behind the 035
// business-type gate) and the owner/supervisor write roles.
export default async function RetailProductsImportPage() {
  await requireAdminSession();
  return <ImportProducts />;
}
