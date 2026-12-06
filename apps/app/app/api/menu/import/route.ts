import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import { badRequest, requireRole, requireSession, unauthorized, requireRestaurantTenant } from "@/lib/api";
import { parseCsv } from "@/lib/csv";
import { rupeesToPaisa } from "@/lib/money";

// POST /api/menu/import — bulk-create menu data from CSV.
// Accepts JSON { csv: "..." } or multipart form-data with a "file" field.
//
// Columns (header row required, case-insensitive):
//   category,item,price            — required
//   variant                         — optional variant name for the item
//   variant_price                   — optional absolute price for the variant
//   addon_group,addon,addon_price   — optional addon to create + attach
//   description,sku                 — optional item fields
//   name_ur                         — optional Urdu item name (schema 018);
//                                     set when the item is created (existing
//                                     items are skipped, never overwritten)
//
// Idempotent per tenant: an existing category/item/variant/addon (matched
// case-insensitively) is skipped, never duplicated and never overwritten —
// re-running the same file is safe.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;

  let csvText: string | null = null;
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (file && typeof file === "object" && "text" in file) {
      csvText = await (file as File).text();
    }
  } else {
    const body = (await req.json().catch(() => null)) as { csv?: unknown } | null;
    if (typeof body?.csv === "string") csvText = body.csv;
  }
  if (!csvText) return badRequest("Provide a CSV file or a JSON { csv } body");

  const rows = parseCsv(csvText);
  if (rows.length < 2) return badRequest("CSV needs a header row and at least one data row");

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const ciCategory = col("category");
  const ciItem = col("item");
  const ciPrice = col("price");
  if (ciCategory < 0 || ciItem < 0 || ciPrice < 0) {
    return badRequest("CSV header must include at least: category,item,price");
  }
  const ciVariant = col("variant");
  const ciVariantPrice = col("variant_price");
  const ciGroup = col("addon_group");
  const ciAddon = col("addon");
  const ciAddonPrice = col("addon_price");
  const ciDescription = col("description");
  const ciSku = col("sku");
  const ciNameUr = col("name_ur");
  const cell = (row: string[], idx: number) =>
    idx >= 0 ? (row[idx] ?? "").trim() : "";

  const summary = {
    created: { categories: 0, items: 0, variants: 0, addonGroups: 0, addons: 0 },
    skipped: 0,
    errors: [] as { line: number; message: string }[],
  };

  await withTenant(session.tenantId, async (client: PoolClient) => {
    const tenantId = session.tenantId;

    async function ensureCategory(name: string): Promise<string> {
      const found = await client.query(
        "SELECT id FROM menu_categories WHERE parent_id IS NULL AND lower(name) = lower($1)",
        [name],
      );
      if (found.rowCount) return found.rows[0].id;
      const ins = await client.query(
        "INSERT INTO menu_categories (tenant_id, name) VALUES ($1,$2) RETURNING id",
        [tenantId, name],
      );
      summary.created.categories++;
      return ins.rows[0].id;
    }

    async function ensureItem(
      categoryId: string,
      name: string,
      pricePaisa: number,
      description: string,
      sku: string,
      nameUr: string,
    ): Promise<{ id: string; created: boolean }> {
      const found = await client.query(
        "SELECT id FROM menu_items WHERE category_id = $1 AND lower(name) = lower($2)",
        [categoryId, name],
      );
      if (found.rowCount) return { id: found.rows[0].id, created: false };
      const ins = await client.query(
        `INSERT INTO menu_items (tenant_id, category_id, name, name_ur, description, sku, price_paisa)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [tenantId, categoryId, name, nameUr || null, description || null, sku || null, pricePaisa],
      );
      summary.created.items++;
      return { id: ins.rows[0].id, created: true };
    }

    for (let i = 1; i < rows.length; i++) {
      const line = i + 1;
      const row = rows[i];
      try {
        const categoryName = cell(row, ciCategory);
        const itemName = cell(row, ciItem);
        if (!categoryName || !itemName) {
          summary.errors.push({ line, message: "category and item are required" });
          continue;
        }
        const pricePaisa = rupeesToPaisa(cell(row, ciPrice));
        if (pricePaisa === null) {
          summary.errors.push({ line, message: `Invalid price "${cell(row, ciPrice)}"` });
          continue;
        }
        const categoryId = await ensureCategory(categoryName);
        const item = await ensureItem(
          categoryId,
          itemName,
          pricePaisa,
          cell(row, ciDescription),
          cell(row, ciSku),
          cell(row, ciNameUr),
        );
        if (!item.created) summary.skipped++;

        const variantName = cell(row, ciVariant);
        if (variantName) {
          const found = await client.query(
            "SELECT id FROM item_variants WHERE item_id = $1 AND lower(name) = lower($2)",
            [item.id, variantName],
          );
          if (found.rowCount) {
            summary.skipped++;
          } else {
            let vPrice: number | null = null;
            const vp = cell(row, ciVariantPrice);
            if (vp) {
              vPrice = rupeesToPaisa(vp);
              if (vPrice === null) {
                summary.errors.push({ line, message: `Invalid variant_price "${vp}"` });
                continue;
              }
            }
            await client.query(
              "INSERT INTO item_variants (tenant_id, item_id, name, price_paisa) VALUES ($1,$2,$3,$4)",
              [tenantId, item.id, variantName, vPrice],
            );
            summary.created.variants++;
          }
        }

        const groupName = cell(row, ciGroup);
        const addonName = cell(row, ciAddon);
        if (groupName && addonName) {
          let group = await client.query(
            "SELECT id FROM addon_groups WHERE lower(name) = lower($1)",
            [groupName],
          );
          let groupId: string;
          if (group.rowCount) {
            groupId = group.rows[0].id;
          } else {
            const ins = await client.query(
              "INSERT INTO addon_groups (tenant_id, name) VALUES ($1,$2) RETURNING id",
              [tenantId, groupName],
            );
            groupId = ins.rows[0].id;
            summary.created.addonGroups++;
          }
          const existing = await client.query(
            "SELECT id FROM item_addons WHERE group_id = $1 AND lower(name) = lower($2)",
            [groupId, addonName],
          );
          if (existing.rowCount) {
            summary.skipped++;
          } else {
            const ap = cell(row, ciAddonPrice);
            const aPrice = ap ? rupeesToPaisa(ap) : 0;
            if (aPrice === null) {
              summary.errors.push({ line, message: `Invalid addon_price "${ap}"` });
              continue;
            }
            await client.query(
              "INSERT INTO item_addons (tenant_id, group_id, name, price_paisa) VALUES ($1,$2,$3,$4)",
              [tenantId, groupId, addonName, aPrice],
            );
            summary.created.addons++;
          }
          await client.query(
            `INSERT INTO item_addon_groups (tenant_id, item_id, group_id)
             VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
            [tenantId, item.id, groupId],
          );
        }
      } catch (err) {
        summary.errors.push({
          line,
          message: err instanceof Error ? err.message : "Row failed",
        });
      }
    }
  });

  return NextResponse.json({ summary });
}
