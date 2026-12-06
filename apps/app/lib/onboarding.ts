// First-run setup (onboarding wizard) — server-side helpers.
//
// The wizard's visibility rule lives in exactly one place
// (getSetupState): the signed-in OWNER of a tenant whose menu is still
// empty and who has not finished/skipped setup. Every surface — the
// Home page's server render, /api/onboarding/state, the Menu items
// empty state — reads it from here so they can never disagree.

import type { PoolClient } from "pg";
import type { MenuTemplate } from "@/lib/menu-templates";

export interface SetupState {
  /** Menu items currently on the tenant's menu (0 = wizard territory). */
  menuItemCount: number;
  /** Owner finished the wizard or pressed "Skip setup" (schema 021). */
  setupDismissed: boolean;
  tenantName: string;
  branches: { id: string; name: string; code: string | null }[];
}

export async function getSetupState(
  client: PoolClient,
  tenantId: string,
): Promise<SetupState> {
  const items = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM menu_items",
  );
  const settings = await client.query<{ setup_dismissed: boolean }>(
    "SELECT setup_dismissed FROM tenant_settings WHERE tenant_id = $1",
    [tenantId],
  );
  const tenant = await client.query<{ name: string }>(
    "SELECT name FROM tenants WHERE id = $1",
    [tenantId],
  );
  const branches = await client.query<{
    id: string;
    name: string;
    code: string | null;
  }>(
    "SELECT id, name, code FROM branches WHERE is_active = true ORDER BY name",
  );
  return {
    menuItemCount: items.rows[0]?.n ?? 0,
    setupDismissed: settings.rows[0]?.setup_dismissed ?? false,
    tenantName: tenant.rows[0]?.name ?? "",
    branches: branches.rows,
  };
}

/** The one visibility rule: owner + empty menu + not dismissed. */
export function shouldShowWizard(
  role: string | null,
  state: SetupState,
): boolean {
  return (
    role === "owner" && state.menuItemCount === 0 && !state.setupDismissed
  );
}

export interface ApplyTemplateResult {
  categories: number;
  items: number;
  variants: number;
  addonGroups: number;
  addons: number;
  attachedItems: number;
}

/** Whole rupees → integer paisa (template prices are whole rupees). */
const paisa = (rupees: number) => Math.round(rupees * 100);

/**
 * Apply a starter template to the tenant's menu, in the caller's
 * transaction (withTenant). Mirrors how the CSV importer writes —
 * plain inserts of categories, items, variants and one addon group —
 * except a template is known-good data applied to an EMPTY menu, so
 * there is no skip/dedupe logic: the route's empty-menu guard (409)
 * is what makes this safe and idempotent-by-refusal.
 *
 * Items are created available, in template order, on the tenant's
 * default tax profile (NULL when the tenant has none — the billing
 * engine's own fallback, the same state CSV-imported items are in
 * until an owner picks a profile).
 */
export async function applyMenuTemplate(
  client: PoolClient,
  tenantId: string,
  template: MenuTemplate,
): Promise<ApplyTemplateResult> {
  const profile = await client.query<{ id: string }>(
    "SELECT id FROM tax_profiles WHERE is_default = true LIMIT 1",
  );
  const taxProfileId = profile.rows[0]?.id ?? null;

  const result: ApplyTemplateResult = {
    categories: 0,
    items: 0,
    variants: 0,
    addonGroups: 0,
    addons: 0,
    attachedItems: 0,
  };

  // The template's single addon group first, so items can attach to it.
  let addonGroupId: string | null = null;
  if (template.addonGroup) {
    const g = await client.query<{ id: string }>(
      "INSERT INTO addon_groups (tenant_id, name) VALUES ($1,$2) RETURNING id",
      [tenantId, template.addonGroup.name],
    );
    addonGroupId = g.rows[0].id;
    result.addonGroups++;
    for (let i = 0; i < template.addonGroup.addons.length; i++) {
      const addon = template.addonGroup.addons[i];
      await client.query(
        `INSERT INTO item_addons (tenant_id, group_id, name, price_paisa, sort_order)
         VALUES ($1,$2,$3,$4,$5)`,
        [tenantId, addonGroupId, addon.name, paisa(addon.price), i],
      );
      result.addons++;
    }
  }

  for (let ci = 0; ci < template.categories.length; ci++) {
    const category = template.categories[ci];
    const cat = await client.query<{ id: string }>(
      `INSERT INTO menu_categories (tenant_id, name, sort_order)
       VALUES ($1,$2,$3) RETURNING id`,
      [tenantId, category.name, ci],
    );
    const categoryId = cat.rows[0].id;
    result.categories++;

    for (let ii = 0; ii < category.items.length; ii++) {
      const item = category.items[ii];
      const ins = await client.query<{ id: string }>(
        `INSERT INTO menu_items
           (tenant_id, category_id, name, description, price_paisa, tax_profile_id, is_available, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,true,$7) RETURNING id`,
        [
          tenantId,
          categoryId,
          item.name,
          item.description ?? null,
          paisa(item.price),
          taxProfileId,
          ii,
        ],
      );
      const itemId = ins.rows[0].id;
      result.items++;

      for (let vi = 0; vi < (item.variants?.length ?? 0); vi++) {
        const v = item.variants![vi];
        await client.query(
          `INSERT INTO item_variants (tenant_id, item_id, name, price_paisa, sort_order)
           VALUES ($1,$2,$3,$4,$5)`,
          [tenantId, itemId, v.name, paisa(v.price), vi],
        );
        result.variants++;
      }

      if (item.addons && addonGroupId) {
        await client.query(
          `INSERT INTO item_addon_groups (tenant_id, item_id, group_id, sort_order)
           VALUES ($1,$2,$3,0)`,
          [tenantId, itemId, addonGroupId],
        );
        result.attachedItems++;
      }
    }
  }

  return result;
}
