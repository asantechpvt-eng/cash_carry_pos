import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import { fetchCustomerLedger } from "@/lib/retail-credit-store";
import { resolveBoundBranch } from "@/lib/retail-report-route";
import {
  isCustomerType,
  parseCreditLimitPaisa,
} from "@/lib/retail-credit";
import { pgErrorResponse } from "@/lib/pg-errors";
import { outstandingPurchases } from "@/lib/retail-payment-allocation";

type Ctx = { params: Promise<{ customerId: string }> };

const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "accountant"] as const;
const SETTINGS_ROLES = ["owner", "supervisor"] as const;

// GET /api/retail/credit/[customerId] — the customer's full ledger:
// header figures (outstanding, limit, usage, aging) + every entry
// newest first, each with its running balance after the entry.
export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["customer_receipt", "credit_sale"]);
  if (permDenied) return permDenied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");

  const branch = await resolveBoundBranch(
    session, new URL(req.url).searchParams.get("branch"),
  );
  if ("denied" in branch) return branch.denied;
  const ledger = await withTenant(session.tenantId, (client) =>
    fetchCustomerLedger(client, customerId, branch.branchId),
  );
  if (!ledger) return notFound("Customer not found");
  const { entries, ...customer } = ledger;
  return NextResponse.json({
    customer,
    entries,
    outstanding_bills: outstandingPurchases(
      entries.map((e) => ({
        ...e,
        ref: e.kind === "opening" ? "Opening balance" : e.kind === "adjustment" ? "Adjustment" : `Bill ${((e.created_at as unknown) instanceof Date ? (e.created_at as unknown as Date).toISOString() : String(e.created_at)).slice(0, 10)}`,
      })),
      ["credit_sale", "opening", "adjustment"],
      ["payment", "adjustment"],
    ),
  });
}

// PATCH /api/retail/credit/[customerId] — credit settings for the
// customer: { creditLimitPaisa | creditLimit, customerType }.
// Owner/supervisor only (the cashier records payments but never
// extends a credit line). A limit of 0 closes the line.
export async function PATCH(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...SETTINGS_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const limit = parseCreditLimitPaisa(body);
  if (limit === null) {
    return badRequest("Credit limit must be a non-negative amount");
  }
  let customerType: string | undefined;
  if (body.customerType !== undefined && body.customerType !== null) {
    if (!isCustomerType(body.customerType)) {
      return badRequest("customerType must be retail, wholesale, distributor or none");
    }
    customerType = body.customerType;
  }
  // Salesman recovery assignment (064, Wave 2 e5): salesmanId may be
  // a staff user id, or null/"" to unassign.
  let salesmanId: string | null | undefined;
  const rawSalesman = body.salesmanId ?? body.retail_salesman_id;
  if (rawSalesman !== undefined) {
    if (rawSalesman === null || rawSalesman === "") salesmanId = null;
    else if (isUuid(rawSalesman)) salesmanId = rawSalesman;
    else return badRequest("salesmanId must be a valid staff id or empty to unassign");
  }
  if (limit === undefined && customerType === undefined && salesmanId === undefined) {
    return badRequest("Provide creditLimitPaisa, customerType or salesmanId to update");
  }

  try {
    const ledger = await withTenant(session.tenantId, async (client) => {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (limit !== undefined) {
        values.push(limit);
        sets.push(`credit_limit_paisa = $${values.length}`);
      }
      if (customerType !== undefined) {
        values.push(customerType);
        sets.push(`customer_type = $${values.length}`);
      }
      if (salesmanId !== undefined) {
        if (salesmanId !== null) {
          const staff = await client.query(
            "SELECT id FROM users WHERE id = $1 AND is_active = true",
            [salesmanId],
          );
          if (staff.rowCount === 0) return null;
        }
        values.push(salesmanId);
        sets.push(`retail_salesman_id = $${values.length}`);
      }
      values.push(customerId);
      const res = await client.query(
        `UPDATE customers SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${values.length} AND merged_into_id IS NULL AND is_active = true
          RETURNING id`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "retail.credit.settings", "customer", customerId, {
        ...(limit !== undefined ? { credit_limit_paisa: limit } : {}),
        ...(customerType !== undefined ? { customer_type: customerType } : {}),
        ...(salesmanId !== undefined ? { retail_salesman_id: salesmanId } : {}),
      });
      return fetchCustomerLedger(client, customerId);
    });
    if (!ledger) return notFound("Customer not found");
    const { entries: _entries, ...customer } = ledger;
    return NextResponse.json({ customer });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
