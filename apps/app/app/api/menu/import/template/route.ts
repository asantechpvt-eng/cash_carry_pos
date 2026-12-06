import { requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";

// GET /api/menu/import/template — downloadable CSV template.
const TEMPLATE = [
  "category,item,price,variant,variant_price,addon_group,addon,addon_price,description,sku,name_ur",
  "Burgers,Zinger Burger,380,,,,,,Crisy chicken burger,BRG-001,زنگر برگر",
  "Burgers,Zinger Burger,380,Large,480,,,,,,زنگر برگر",
  "Burgers,Beef Smash,550,,,Extras,Extra Cheese,120,,,",
  "Drinks,Mango Lassi,180,,,,,,,DRK-001,مینگو لسی",
  "Drinks,Mint Margarita,150,,,,,,,,",
].join("\n");

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  return new Response(TEMPLATE, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="menu-import-template.csv"',
    },
  });
}
