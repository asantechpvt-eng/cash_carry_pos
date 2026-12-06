import { requireAdminSession } from "@/lib/guard";
import ProductsCatalog from "./ProductsCatalog";

export const dynamic = "force-dynamic";

// Retail Catalog (Retail POS C1) — the product catalog for retail
// tenants. Signed in AND PIN-verified like every back-office screen;
// who may actually read/write is enforced by the APIs themselves
// (owner / supervisor / cashier read, owner / supervisor write, plus
// the platform "retail_catalog" feature switch behind the 035
// business-type gate — a restaurant tenant gets a 403 from the API
// and never sees the sidebar entry).
export default async function RetailProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; newCategory?: string }>;
}) {
  await requireAdminSession();
  const { category, newCategory } = await searchParams;
  // Deep links from /retail/categories: ?category= filters the list
  // to one category ("" = uncategorised); ?newCategory= prefills
  // the add-product form so the new category becomes real on save.
  return (
    <ProductsCatalog
      initialCategory={category}
      initialNewCategory={newCategory}
    />
  );
}
