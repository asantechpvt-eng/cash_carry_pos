// Shared parsing for addon-group request bodies (group + its addons).
import { optInt, reqString } from "@/lib/api";
import { priceToPaisa } from "@/lib/money";

export interface AddonInput {
  name: string;
  price_paisa: number;
  is_active: boolean;
  sort_order: number;
}

export interface AddonGroupInput {
  name: string;
  min_select: number;
  max_select: number;
  sort_order: number;
  addons: AddonInput[] | undefined; // undefined = not provided (PUT keeps)
}

export function parseAddonGroupBody(
  body: Record<string, unknown>,
): AddonGroupInput | { error: string } {
  const name = reqString(body.name, 120);
  if (!name) return { error: "Group name is required" };
  const minSelect = optInt(body.minSelect, 0, 0, 50);
  const maxSelect = optInt(body.maxSelect, 1, 1, 50);
  if (minSelect === null || maxSelect === null) {
    return { error: "minSelect/maxSelect must be integers" };
  }
  if (minSelect > maxSelect) {
    return { error: "minSelect cannot exceed maxSelect" };
  }
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return { error: "sortOrder must be an integer" };

  let addons: AddonInput[] | undefined;
  if (body.addons !== undefined) {
    if (!Array.isArray(body.addons)) return { error: "addons must be an array" };
    addons = [];
    const seen = new Set<string>();
    for (const raw of body.addons) {
      if (!raw || typeof raw !== "object") return { error: "Each addon must be an object" };
      const a = raw as Record<string, unknown>;
      const aName = reqString(a.name, 120);
      if (!aName) return { error: "Each addon needs a name" };
      const key = aName.toLowerCase();
      if (seen.has(key)) return { error: `Duplicate addon name "${aName}"` };
      seen.add(key);
      const price = priceToPaisa(a);
      if (price === null) return { error: `Addon "${aName}": provide price or pricePaisa` };
      const aSort = optInt(a.sortOrder, addons.length, -10000, 10000);
      if (aSort === null) return { error: `Addon "${aName}": invalid sortOrder` };
      addons.push({
        name: aName,
        price_paisa: price,
        is_active: a.isActive !== false,
        sort_order: aSort,
      });
    }
  }
  return { name, min_select: minSelect, max_select: maxSelect, sort_order: sortOrder, addons };
}
