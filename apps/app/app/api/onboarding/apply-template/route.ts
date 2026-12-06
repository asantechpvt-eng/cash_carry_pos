import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { getMenuTemplate } from "@/lib/menu-templates";
import { applyMenuTemplate } from "@/lib/onboarding";

// POST /api/onboarding/apply-template — { templateKey }
// Applies a starter menu template (lib/menu-templates) to the tenant
// in ONE transaction: categories, items, variants and the template's
// addon group, written the same way the CSV importer writes them.
//
// GUARD: a template is a starting point for an EMPTY menu only. When
// the tenant already has menu items this refuses with a plain 409 —
// that refusal is also what makes the endpoint idempotent (a double
// submit, a second tab, or a retry can never duplicate a menu). The
// tenant row is locked for the duration of the transaction so two
// concurrent applies cannot both pass the guard.
//
// Gate: the menu-write gate (owner/supervisor), same as item create
// and CSV import. The wizard that calls this is owner-only, but a
// supervisor helping with setup gets the same write rights they
// already have over the menu.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const templateKey = typeof body.templateKey === "string" ? body.templateKey : "";
  const template = getMenuTemplate(templateKey);
  if (!template) return badRequest("Unknown template");

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      // Serialize applies per tenant (see the guard note above).
      await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [
        session.tenantId,
      ]);
      const count = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM menu_items",
      );
      if ((count.rows[0]?.n ?? 0) > 0) return { conflict: true as const };
      const summary = await applyMenuTemplate(client, session.tenantId, template);
      await audit(client, session, "menu.template.apply", "menu_template", template.key, {
        template_name: template.name,
        ...summary,
      });
      return { conflict: false as const, summary };
    });
    if (outcome.conflict) {
      return error(
        409,
        "This restaurant already has items on its menu, so a starter template can't be applied. You can add, edit or delete items from the Menu screens instead.",
      );
    }
    return NextResponse.json(
      { applied: template.key, summary: outcome.summary },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
