// Shared parsing for campaign request bodies (Promotions, schema
// 026). The schedule fields follow the deals conventions exactly
// (019): dates as YYYY-MM-DD, a same-day time window (overnight
// rejected), the weekdays bitmask (Mon=1 .. Sun=64) — the same
// validators the deal payload uses, imported from deal-payload.
import { isUuid, optBool, optInt, optString, reqString } from "@/lib/api";
import { optDate, optTime } from "@/lib/deal-payload";
import { rupeesToPaisa } from "@/lib/money";

export interface CampaignInput {
  name: string;
  kind: "percent" | "fixed";
  value_percent: number | null;
  value_paisa: number | null;
  target_type: "all" | "categories" | "items";
  target_ids: string[];
  badge_label: string | null;
  promo_code: string | null; // null = auto-apply
  valid_from: string | null;
  valid_to: string | null;
  weekdays: number | null;
  time_from: string | null;
  time_to: string | null;
  is_active: boolean;
}

/** The default badge for a campaign, derived from its discount —
 *  what the manager sees pre-filled in the form and what the API
 *  stores when the client sends no badgeLabel. Editable afterwards. */
export function defaultBadgeLabel(
  kind: "percent" | "fixed",
  valuePercent: number | null,
  valuePaisa: number | null,
): string {
  if (kind === "percent" && valuePercent !== null) {
    const pct = Number.isInteger(valuePercent)
      ? String(valuePercent)
      : String(valuePercent);
    return `${pct}% OFF`;
  }
  if (kind === "fixed" && valuePaisa !== null) {
    const rs = valuePaisa / 100;
    return `Rs ${Number.isInteger(rs) ? rs : rs.toFixed(2)} OFF`;
  }
  return "SALE";
}

/** Promo codes are stored UPPERCASE (the till normalizes the same
 *  way), mirroring loyalty coupons: 3–40 chars of A–Z, 0–9, - and _. */
export function parsePromoCode(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const code = v.trim().toUpperCase();
  if (code === "") return null;
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) return undefined;
  return code;
}

export function parseCampaignBody(
  body: Record<string, unknown>,
): CampaignInput | { error: string } {
  const name = reqString(body.name, 160);
  if (!name) return { error: "Campaign name is required" };

  const kind = body.kind;
  if (kind !== "percent" && kind !== "fixed") {
    return { error: "kind must be \"percent\" or \"fixed\"" };
  }
  let valuePercent: number | null = null;
  let valuePaisa: number | null = null;
  if (kind === "percent") {
    const v = body.valuePercent;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 100) {
      return { error: "valuePercent must be a number greater than 0 and at most 100" };
    }
    // The storage column is numeric(6,3) — milli-percent precision,
    // the same the billing engine's RateValue accepts.
    valuePercent = Math.round(v * 1000) / 1000;
  } else {
    // Fixed: accept explicit paisa or a rupee amount (the manager UI
    // works in rupees, like the rest of the suite).
    if (body.valuePaisa !== undefined && body.valuePaisa !== null) {
      const p = optInt(body.valuePaisa, 0, 1, 100_000_000);
      if (p === null) return { error: "valuePaisa must be a positive integer (paisa)" };
      valuePaisa = p;
    } else if (body.valueRupees !== undefined && body.valueRupees !== null) {
      const r = rupeesToPaisa(body.valueRupees);
      if (r === null || r <= 0) return { error: "valueRupees must be a positive amount" };
      valuePaisa = r;
    } else {
      return { error: "A fixed campaign needs valuePaisa (or valueRupees)" };
    }
  }

  const targetType = body.targetType ?? "all";
  if (targetType !== "all" && targetType !== "categories" && targetType !== "items") {
    return { error: "targetType must be \"all\", \"categories\" or \"items\"" };
  }
  let targetIds: string[] = [];
  if (targetType !== "all") {
    if (!Array.isArray(body.targetIds) || body.targetIds.length === 0) {
      return {
        error:
          targetType === "categories"
            ? "Pick at least one category"
            : "Pick at least one item",
      };
    }
    if (body.targetIds.length > 500) return { error: "Too many targets (max 500)" };
    for (const id of body.targetIds) {
      if (!isUuid(id)) return { error: "targetIds must be valid ids" };
      if (!targetIds.includes(id)) targetIds.push(id);
    }
  }

  const badge = optString(body.badgeLabel, 40);
  if (badge === undefined) return { error: "badgeLabel must be a string" };
  const badgeLabel = badge ?? defaultBadgeLabel(kind, valuePercent, valuePaisa);

  const promoCode = parsePromoCode(body.promoCode);
  if (promoCode === undefined) {
    return { error: "promoCode must be 3-40 characters: letters, digits, - or _" };
  }

  // --- Schedule (deals conventions, 019) ---------------------------------
  const validFrom = optDate(body.validFrom);
  if (validFrom === undefined) return { error: "validFrom must be a date (YYYY-MM-DD)" };
  const validTo = optDate(body.validTo);
  if (validTo === undefined) return { error: "validTo must be a date (YYYY-MM-DD)" };
  if (validFrom && validTo && validTo < validFrom) {
    return { error: "validTo must be on or after validFrom" };
  }
  const timeFrom = optTime(body.timeFrom);
  if (timeFrom === undefined) return { error: "timeFrom must be a time of day (HH:MM)" };
  const timeTo = optTime(body.timeTo);
  if (timeTo === undefined) return { error: "timeTo must be a time of day (HH:MM)" };
  if (timeFrom && timeTo && timeTo <= timeFrom) {
    return { error: "timeTo must be after timeFrom (overnight windows are not supported)" };
  }
  let weekdays: number | null = null;
  if (body.weekdays !== undefined && body.weekdays !== null) {
    if (
      typeof body.weekdays !== "number" ||
      !Number.isInteger(body.weekdays) ||
      body.weekdays < 1 ||
      body.weekdays > 127
    ) {
      return { error: "weekdays must be a bitmask between 1 and 127 (Mon=1 .. Sun=64)" };
    }
    weekdays = body.weekdays;
  }

  // isActive is optional on the wire: absent means "create it live"
  // (the is_active default below); a non-boolean value is a loud 400.
  // (optBool returns undefined for BOTH cases, so distinguish here.)
  if (body.isActive !== undefined && typeof body.isActive !== "boolean") {
    return { error: "isActive must be a boolean" };
  }
  const isActive = optBool(body.isActive);

  return {
    name,
    kind,
    value_percent: valuePercent,
    value_paisa: valuePaisa,
    target_type: targetType,
    target_ids: targetIds,
    badge_label: badgeLabel,
    promo_code: promoCode,
    valid_from: validFrom,
    valid_to: validTo,
    weekdays,
    time_from: timeFrom,
    time_to: timeTo,
    is_active: isActive ?? true,
  };
}
