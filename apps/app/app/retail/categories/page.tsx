import { requireAdminSession } from "@/lib/guard";
import CategoriesApp from "./CategoriesApp";

export const dynamic = "force-dynamic";

// Retail Product Categories (Xona full-parity, Nov 2026) — the
// dedicated categories page Xona has. Categories are DERIVED
// from the products that carry them (GET /api/retail/categories)
// — there is no categories table, so an empty category cannot
// exist; "Add New Category" opens the catalog with the new name
// prefilled. Rename is a bulk update of the products carrying
// the old name. Retail tenants only: the API gates on
// retail_catalog, and /retail/categories is on the retail nav
// allowlist.
export default async function RetailCategoriesPage() {
  await requireAdminSession();
  return <CategoriesApp />;
}
