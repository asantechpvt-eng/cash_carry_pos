import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  DEFAULT_RECEIPT_DESIGN,
  parseReceiptDesign,
  type ReceiptKind,
} from "@/lib/retail-payment-slip";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/receipt-designs (owner Dec 10, 2026 ~03:24:
// "supplier ki slip owner ko design krny ka option do wo apny
// hisb sy fields tick kr sky"). The owner's saved field-tick
// design for the Supplier Payment Receipt + Customer Receipt,
// one row per tenant + kind (migration 224). Read: any retail
// role (cashier prints too). Write: owner/supervisor only.
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;
const KINDS: ReceiptKind[] = ["supplier_payment", "customer_receipt"];

async function gate(roles: readonly string[]) {
  const session = await requireSession();
  if (!session) return { denied: unauthorized(), session: null };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied, session: null };
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return { denied: moduleDenied, session: null };
  const denied = await requireRole(session, [...roles]);
  if (denied) return { denied, session: null };
  return { denied: null, session };
}

export async function GET() {
  const { denied, session } = await gate(READ_ROLES);
  if (denied || !session) return denied;
  try {
    const designs = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `SELECT kind, design FROM retail_receipt_designs WHERE tenant_id = $1`,
        [session.tenantId],
      );
      const out: Record<ReceiptKind, unknown> = {
        supplier_payment: { ...DEFAULT_RECEIPT_DESIGN },
        customer_receipt: { ...DEFAULT_RECEIPT_DESIGN },
      };
      for (const row of res.rows) {
        if (KINDS.includes(row.kind)) {
          out[row.kind as ReceiptKind] = parseReceiptDesign(row.design);
        }
      }
      return out;
    });
    return NextResponse.json({ designs });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function PUT(req: Request) {
  const { denied, session } = await gate(WRITE_ROLES);
  if (denied || !session) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const kind = body.kind as ReceiptKind;
  if (!KINDS.includes(kind)) return badRequest("Unknown receipt kind");
  const design = parseReceiptDesign(body.design);
  try {
    await withTenant(session.tenantId, async (client) => {
      await client.query(
        `INSERT INTO retail_receipt_designs (tenant_id, kind, design, updated_by)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (tenant_id, kind)
         DO UPDATE SET design = EXCLUDED.design,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()`,
        [session.tenantId, kind, JSON.stringify(design), session.userId ?? null],
      );
      await audit(client, session, "retail.receipt_design.save", "retail_receipt_design", kind, { design });
    });
    return NextResponse.json({ kind, design });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
