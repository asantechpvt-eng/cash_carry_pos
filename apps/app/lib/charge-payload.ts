// Shared parsing for service-charge bodies (percent OR fixed, never both).
import { optBool, optInt, optPercent, reqString } from "@/lib/api";
import { asPaisa, rupeesToPaisa } from "@/lib/money";

const APPLIES = ["all", "dine_in", "takeaway", "delivery", "service", "drive_thru"] as const;

export interface ServiceChargeInput {
  name: string;
  charge_type: "percent" | "fixed";
  value_percent: number | null;
  value_paisa: number | null;
  applies_to: (typeof APPLIES)[number];
  is_active: boolean;
  sort_order: number;
}

export function parseServiceChargeBody(
  body: Record<string, unknown>,
): ServiceChargeInput | { error: string } {
  const name = reqString(body.name, 120);
  if (!name) return { error: "Charge name is required" };
  const type = body.chargeType ?? body.type;
  if (type !== "percent" && type !== "fixed") {
    return { error: "chargeType must be \"percent\" or \"fixed\"" };
  }
  let valuePercent: number | null = null;
  let valuePaisa: number | null = null;
  if (type === "percent") {
    const p = optPercent(body.valuePercent, true);
    if (p === null) return { error: "Percent charges need valuePercent between 0 and 100" };
    valuePercent = p;
  } else {
    const hasR = body.value !== undefined && body.value !== null;
    const hasP = body.valuePaisa !== undefined && body.valuePaisa !== null;
    if (hasR === hasP) return { error: "Fixed charges need exactly one of value (rupees) or valuePaisa" };
    valuePaisa = hasR ? rupeesToPaisa(body.value) : asPaisa(body.valuePaisa);
    if (valuePaisa === null || valuePaisa <= 0) {
      return { error: "Fixed charge value must be positive" };
    }
  }
  const appliesTo = (body.appliesTo ?? "all") as string;
  if (!APPLIES.includes(appliesTo as (typeof APPLIES)[number])) {
    return { error: `appliesTo must be one of: ${APPLIES.join(", ")}` };
  }
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return { error: "sortOrder must be an integer" };
  return {
    name,
    charge_type: type,
    value_percent: valuePercent,
    value_paisa: valuePaisa,
    applies_to: appliesTo as ServiceChargeInput["applies_to"],
    is_active: optBool(body.isActive) ?? true,
    sort_order: sortOrder,
  };
}
