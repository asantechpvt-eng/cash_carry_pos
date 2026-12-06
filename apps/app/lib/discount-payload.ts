// Shared parsing for discount-rule bodies, with the rule validations the
// billing engine relies on: percent rules carry percent only, fixed rules
// paisa only, cap must be >= the smallest possible discount, windows sane.
import { isUuid, optBool, optPercent, optTimestamp, reqString } from "@/lib/api";
import { asPaisa, rupeesToPaisa } from "@/lib/money";

export const DISCOUNT_RULE_COLS = `id, name, discount_type, value_percent, value_paisa, min_bill_paisa,
  cap_paisa, requires_approval, reason_id, valid_from, valid_to, is_active,
  created_at, updated_at`;

export interface DiscountRuleInput {
  name: string;
  discount_type: "percent" | "fixed";
  value_percent: number | null;
  value_paisa: number | null;
  min_bill_paisa: number;
  cap_paisa: number | null;
  requires_approval: boolean;
  reason_id: string | null;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

function moneyField(
  body: Record<string, unknown>,
  rupeesKey: string,
  paisaKey: string,
): number | null | undefined {
  const hasR = body[rupeesKey] !== undefined && body[rupeesKey] !== null;
  const hasP = body[paisaKey] !== undefined && body[paisaKey] !== null;
  if (!hasR && !hasP) return null; // absent
  if (hasR && hasP) return undefined; // ambiguous
  return hasR ? rupeesToPaisa(body[rupeesKey]) : asPaisa(body[paisaKey]);
}

export function parseDiscountRuleBody(
  body: Record<string, unknown>,
): DiscountRuleInput | { error: string } {
  const name = reqString(body.name, 160);
  if (!name) return { error: "Rule name is required" };

  const type = body.type ?? body.discountType;
  if (type !== "percent" && type !== "fixed") {
    return { error: "type must be \"percent\" or \"fixed\"" };
  }

  let valuePercent: number | null = null;
  let valuePaisa: number | null = null;
  if (type === "percent") {
    const p = optPercent(body.valuePercent);
    if (p === null) return { error: "Percent rules need valuePercent between 0 and 100" };
    valuePercent = p;
  } else {
    const v = moneyField(body, "value", "valuePaisa");
    if (v === undefined) return { error: "Give the fixed value in rupees (value) or paisa (valuePaisa), not both" };
    if (v === null || v <= 0) return { error: "Fixed rules need a positive value" };
    valuePaisa = v;
  }

  const minBill = moneyField(body, "minBill", "minBillPaisa") ?? 0;
  if (minBill === undefined) return { error: "minBill/minBillPaisa: give only one" };

  let cap: number | null = null;
  const capRaw = moneyField(body, "cap", "capPaisa");
  if (capRaw === undefined) return { error: "cap/capPaisa: give only one" };
  if (capRaw !== null) {
    if (capRaw <= 0) return { error: "cap must be positive" };
    cap = capRaw;
  }
  // A cap smaller than a fixed discount would silently shrink the rule —
  // reject it here instead of letting it confuse the till later.
  if (type === "fixed" && cap !== null && valuePaisa !== null && cap < valuePaisa) {
    return { error: "cap cannot be smaller than the fixed discount value" };
  }

  const reasonId = body.reasonId ?? null;
  if (reasonId !== null && !isUuid(reasonId)) {
    return { error: "reasonId must be a discount reason id or null" };
  }

  const validFrom = optTimestamp(body.validFrom);
  if (validFrom === undefined) return { error: "validFrom must be an ISO date/time" };
  const validTo = optTimestamp(body.validTo);
  if (validTo === undefined) return { error: "validTo must be an ISO date/time" };
  if (validFrom && validTo && validTo <= validFrom) {
    return { error: "validTo must be after validFrom" };
  }

  return {
    name,
    discount_type: type,
    value_percent: valuePercent,
    value_paisa: valuePaisa,
    min_bill_paisa: minBill,
    cap_paisa: cap,
    requires_approval: optBool(body.requiresApproval) ?? false,
    reason_id: reasonId,
    valid_from: validFrom,
    valid_to: validTo,
    is_active: optBool(body.isActive) ?? true,
  };
}
