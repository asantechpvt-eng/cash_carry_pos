import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { parseRetailSaleBody, parseSyncSnapshot } from "@/lib/retail-sale";
import { parseBillReturns } from "@/lib/retail-mixed-sale";
import type { MixedReturnGroup } from "@/lib/retail-mixed-sale";
import { createRetailSale } from "@/lib/retail-sale-store";
import {
  createBillReturnSale,
  createMixedSale,
} from "@/lib/retail-mixed-sale-store";
import { audit } from "@/lib/api";
import { reverseJournalEntry } from "@/lib/accounting";
import { journalExpense } from "@/lib/expenses";
import {
  journalBankDeposit,
  journalCustomerReceipt,
  journalGrnPost,
  journalOwnerCashOut,
  journalPurchaseReturn,
  journalPurchaseReturnReversal,
  journalReceiving,
  journalSupplierPayment,
} from "@/lib/retail-money-movement-store";
import {
  OfflineSyncParkError,
  receiveOfflineMaster,
  receiveOfflineMasterBatch,
} from "@/lib/offline-master-sync";
import {
  RECORD_SYNC_ENTITIES,
  receiveOfflineRecord,
} from "@/lib/offline-record-sync";
import { syncCashVarianceHit } from "@/lib/retail-cash-variance-hit-store";
import { resolveDefaultGrnLocationId } from "@/lib/retail-stock-store";
import { voidRetailSale } from "@/lib/retail-sale-void";
import {
  MONEY_SYNC_ENTITIES,
  MISSING_LIVE_RECORD_PARK,
  MoneySyncParkError,
  ensureSyncCustomer,
  isMissingLiveRecordError,
  receiveOfflineMoney,
  resolveEffectiveSyncUserId,
} from "@/lib/offline-money-sync";
import { resolveOfflineSaleCashier } from "@/lib/offline-sale-cashier-guard";

// Offline POS sync receiver (owner Dec 15, 2026: "or sync wala b").
// A counter PC pushes queued offline bills here when internet is
// available. Auth is a device token issued by the owner: only its
// SHA-256 hash lives on the server (OFFLINE_SYNC_TOKEN_SHA256),
// the token itself lives only in the counter PC's AppData config —
// never in app files, never a user password. The tenant/user the
// device writes as are pinned server-side by env, so a device can
// never write into another shop. Sales replay through the exact
// counter sale path and dedupe on clientRef. The payload counterNo
// is preserved exactly (Counter 1/2/Owner never mix into the pinned
// sync user till); re-syncing the same
// bill returns duplicate:true and changes nothing.
//
// Trusted snapshot replay (mix audit Dec 17, C3/C4): a payload
// carrying syncSnapshot is the stored bill exactly as punched
// offline — original discount components, sale date, partial /
// split / bank, receipt adjustment and return lines. Only this
// device-token route parses the snapshot and hands it to the
// sale store; schemes/customer %/coupon/loyalty are not
// re-evaluated and typed-price/below-cost gates do not poison a
// stored catalog price, so the bill lands paisa-exact.

export async function deviceAuthorized(req: Request): Promise<boolean> {
  const header = req.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return false;
  const actual = createHash("sha256").update(token).digest("hex");
  const expected = process.env.OFFLINE_SYNC_TOKEN_SHA256 || "";
  if (expected) {
    const a = Buffer.from(actual);
    const b = Buffer.from(expected.toLowerCase());
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  // Owner-generated device token (Settings > Offline Sync): only the
  // SHA-256 hash is stored, in offline_sync_devices for the pinned
  // tenant. Generating a new token replaces the old one.
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!tenantId) return false;
  try {
    return await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE offline_sync_devices SET last_seen_at = now()
          WHERE tenant_id = $1 AND token_sha256 = $2 RETURNING id`,
        [tenantId, actual],
      );
      return (res.rowCount ?? 0) > 0;
    });
  } catch {
    return false;
  }
}

interface SyncReturnLine {
  productId: string | null;
  unitId: string | null;
  qty: number;
  amountPaisa: number;
  origQty: number | null;
  origUnitPricePaisa: number | null;
  origLineTotalPaisa: number | null;
}

export async function POST(req: Request) {
  if (!(await deviceAuthorized(req))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  const userId = process.env.OFFLINE_SYNC_USER_ID || "";
  if (!tenantId || !userId) {
    return NextResponse.json(
      { ok: false, error: "sync-not-configured-on-server" },
      { status: 503 },
    );
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "bad-json" }, { status: 400 });

  // Batch master push (owner Dec 27, 2026 — sync speed): the
  // worker sends up to 200 master rows (products & prices,
  // customers, suppliers, users, settings) in ONE request. One
  // auth check, one transaction, one outcome per row — a row
  // that must park answers in its own result slot and never
  // blocks the rest. Money/sale/record rows keep the exact
  // single-row replay below (journal legs, paisa-exact), so a
  // mixed or non-master batch is refused, never half-applied.
  if (Array.isArray(body.records)) {
    const records = body.records as Record<string, unknown>[];
    if (!records.length || records.length > 250) {
      return NextResponse.json(
        { ok: false, error: "batch-size" },
        { status: 400 },
      );
    }
    if (records.some((r) => !r || r.entity !== "master")) {
      return NextResponse.json(
        { ok: false, error: "batch-master-only" },
        { status: 400 },
      );
    }
    try {
      const results = await withTenant(tenantId, (client) =>
        receiveOfflineMasterBatch(client as never, {
          tenantId,
          payloads: records.map(
            (r) => (r.payload ?? {}) as Record<string, unknown>,
          ),
        }),
      );
      return NextResponse.json({ ok: true, batch: true, results });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      return NextResponse.json(
        { ok: false, error: message ? `batch-failed: ${message.slice(0, 160)}` : "batch-failed" },
        { status: 500 },
      );
    }
  }

  if (body.entity !== "sale") {
    // Non-sale money (mix audit Dec 18, slice C): expense,
    // supplier/customer ledger, till Receiving / Head Office /
    // safe drop / bank deposit, posted GRN, session close, sale
    // void and cancel-after-sync deletes replay exact through
    // lib/offline-money-sync — same UUID dedupe, journal leg
    // re-posted, till/branch/cashier stamps preserved. A park
    // error rolls the entry back whole and answers 422, so the
    // outbox row parks with its reason, visible, never lost.
    const entity = String(body.entity);
    const isMoney = (MONEY_SYNC_ENTITIES as readonly string[]).includes(entity);
    const isRecord = (RECORD_SYNC_ENTITIES as readonly string[]).includes(entity);
    if (!isMoney && !isRecord && entity !== "master") {
      return NextResponse.json(
        { ok: false, error: `entity-not-yet-supported:${entity}` },
        { status: 422 },
      );
    }
    // Self-heal the pinned sync user (Dec 27, 2026 incident):
    // a wrong/deactivated OFFLINE_SYNC_USER_ID must never strand
    // the queue on a journal posted_by FK 500 — resolve to the
    // tenant's active owner when the pinned id is not usable.
    const effectiveUserId = await withTenant(tenantId, (client) =>
      resolveEffectiveSyncUserId(client as never, tenantId, userId),
    ).catch(() => userId);
    try {
      // Master rows (products/prices, customers, suppliers,
      // users/permissions, settings/themes) and record rows
      // (purchase returns, stock adjustments/counts/transfers,
      // held bills, session opens) — owner Dec 22 sync
      // customization: offline work of every category reaches
      // live, newer change wins, loser in the conflict log.
      if (entity === "master" || isRecord) {
        const outcome = await withTenant(tenantId, (client) =>
          entity === "master"
            ? receiveOfflineMaster(client as never, {
                tenantId,
                payload: (body.payload ?? {}) as Record<string, unknown>,
              })
            : receiveOfflineRecord(client as never, {
                tenantId,
                syncUserId: effectiveUserId,
                entity,
                action: typeof body.action === "string" ? body.action : "upsert",
                payload: (body.payload ?? {}) as Record<string, unknown>,
                deps: {
                  journalPurchaseReturn: journalPurchaseReturn as never,
                  journalPurchaseReturnReversal:
                    journalPurchaseReturnReversal as never,
                  audit: audit as never,
                },
              }),
        );
        return NextResponse.json({
          ok: true,
          duplicate: outcome.duplicate,
          id: outcome.id,
          ...("note" in outcome && outcome.note ? { note: outcome.note } : {}),
          ...(outcome.conflict ? { conflict: outcome.conflict } : {}),
        });
      }
      const outcome = await withTenant(tenantId, (client) =>
        receiveOfflineMoney(client as never, {
          tenantId,
          syncUserId: effectiveUserId,
          entity: String(body.entity),
          action: typeof body.action === "string" ? body.action : "upsert",
          payload: (body.payload ?? {}) as Record<string, unknown>,
          deps: {
            journalExpense: journalExpense as never,
            journalSupplierPayment: journalSupplierPayment as never,
            journalCustomerReceipt: journalCustomerReceipt as never,
            journalReceiving: journalReceiving as never,
            journalOwnerCashOut: journalOwnerCashOut as never,
            journalBankDeposit: journalBankDeposit as never,
            journalGrnPost: journalGrnPost as never,
            reverseJournalEntry: reverseJournalEntry as never,
            syncCashVarianceHit: syncCashVarianceHit as never,
            voidRetailSale: voidRetailSale as never,
            resolveDefaultGrnLocationId: resolveDefaultGrnLocationId as never,
            audit: audit as never,
          },
        }),
      );
      if ("error" in outcome) {
        return NextResponse.json(
          { ok: false, error: outcome.error },
          { status: outcome.status },
        );
      }
      return NextResponse.json({
        ok: true,
        duplicate: outcome.duplicate,
        id: outcome.id,
        ...(outcome.note ? { note: outcome.note } : {}),
      });
    } catch (err) {
      if (err instanceof MoneySyncParkError || err instanceof OfflineSyncParkError) {
        return NextResponse.json(
          { ok: false, error: err.message },
          { status: 422 },
        );
      }
      // A foreign-key failure while replaying ONE entry means
      // that entry points at a record the live server does not
      // have — park that entry alone with its reason, never a
      // 500 that stops the whole run (Dec 27, 2026 incident).
      if (isMissingLiveRecordError(err)) {
        return NextResponse.json(
          { ok: false, error: MISSING_LIVE_RECORD_PARK },
          { status: 422 },
        );
      }
      // Variance-hit closed-period and other entry-level refusals
      // park with their plain reason; anything else is a server
      // fault the counter retries (never parked as poison).
      const message = err instanceof Error ? err.message : "";
      if (/closed|period|month/i.test(message)) {
        return NextResponse.json({ ok: false, error: message }, { status: 422 });
      }
      throw err;
    }
  }

  const payload = (body.payload ?? {}) as Record<string, unknown>;
  // (Audit fix B, Dec 18) The bill's counter must be stamped
  // and real: parseRetailSaleBody defaults a missing counter
  // to 1 for the live till, but an offline bill with no counter
  // stamp must park — never land in Counter 1's drawer by
  // default.
  if (
    typeof payload.counterNo !== "number" ||
    !Number.isInteger(payload.counterNo) ||
    payload.counterNo < 1 ||
    payload.counterNo > 99
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "This offline bill carries no valid counter stamp — bill parked for checking, it has not landed in any drawer",
      },
      { status: 422 },
    );
  }
  const billReturns = parseBillReturns(payload.billReturns);
  if (billReturns && "error" in billReturns) {
    return NextResponse.json({ ok: false, error: billReturns.error }, { status: 422 });
  }
  const parsed = parseRetailSaleBody(payload, {
    allowEmptyItems: !!billReturns,
  });
  if ("error" in parsed) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 422 });
  }
  // Snapshot bills must tie exactly before anything writes; a
  // payload without a snapshot is an older app version and keeps
  // the legacy replay path.
  let syncReplay = undefined;
  if (payload.syncSnapshot !== undefined && payload.syncSnapshot !== null) {
    // The printed invoice number rides the payload top level
    // (249); fold it into the snapshot the store replays.
    // (Owner Dec 30, 2026) The bill's original created_at
    // rides the top level the same way, so the received copy
    // keeps the punching day, not the arrival day.
    const rawSnapshot = payload.syncSnapshot as Record<string, unknown>;
    const foldedSnapshot = {
      ...rawSnapshot,
      ...(rawSnapshot.printedInvoiceNo === undefined &&
      payload.printedInvoiceNo !== undefined
        ? { printedInvoiceNo: payload.printedInvoiceNo }
        : {}),
      ...(rawSnapshot.createdAt === undefined &&
      payload.createdAt !== undefined
        ? { createdAt: payload.createdAt }
        : {}),
    };
    const snapshot = parseSyncSnapshot(foldedSnapshot, parsed);
    if ("error" in snapshot) {
      return NextResponse.json({ ok: false, error: snapshot.error }, { status: 422 });
    }
    syncReplay = snapshot;
  }
  const rawReturns = (payload.returns ?? null) as {
    originalClientRef?: unknown;
    reason?: unknown;
    lines?: unknown;
  } | null;
  if (billReturns && rawReturns) {
    return NextResponse.json(
      { ok: false, error: "A bill can carry one kind of return lines" },
      { status: 422 },
    );
  }

  // (Mix audit Dec 17) The bill belongs to the till that punched
  // it, not the pinned sync user: resolve the cashier from the
  // payload's cashier id when that user exists on live (a
  // live-imported login keeps its UUID), else from the payload
  // counter's till identity, so cashier-wise reports and My
  // Today never mix every offline bill into the owner.
  // (Audit fix B, Dec 18) The stamped cashier's till must match
  // the payload counter (live queued-bill C7 rule) and an
  // unknown counter parks with its reason — it never silently
  // becomes the pinned owner cashier with a counter drawer.
  // No live session gate: the bill was punched under the
  // counter PC's own open session; stranding it here would
  // lose a real sale.
  const outcome = await withTenant(tenantId, async (client) => {
    // Customer created offline (slice C): create-or-map by phone
    // before replay so a credit bill never parks whole. A mapped
    // id replaces the payload id everywhere the replay reads it.
    if (parsed.customerId && payload.customer) {
      const ensured = await ensureSyncCustomer(
        client as never,
        tenantId,
        payload.customer as Record<string, unknown>,
      );
      if (ensured && ensured !== parsed.customerId) {
        parsed.customerId = ensured;
        payload.customerId = ensured;
      }
    }
    const stampedCashierId =
      typeof payload.cashierUserId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        payload.cashierUserId,
      )
        ? payload.cashierUserId
        : null;
    let stampedCashier: {
      id: string;
      fullName: string | null;
      tillCounterNo: number | null;
    } | null = null;
    if (stampedCashierId) {
      const byId = await client.query<{
        id: string;
        full_name: string | null;
        till_counter_no: number | null;
      }>(
        `SELECT id, full_name, till_counter_no FROM users
          WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [tenantId, stampedCashierId],
      );
      if (byId.rows[0]) {
        stampedCashier = {
          id: byId.rows[0].id,
          fullName: byId.rows[0].full_name ?? null,
          tillCounterNo:
            byId.rows[0].till_counter_no === null ||
            byId.rows[0].till_counter_no === undefined
              ? null
              : Number(byId.rows[0].till_counter_no),
        };
      }
    }
    let tillUser: { id: string } | null = null;
    if (!stampedCashier) {
      const tillRes = await client.query<{ id: string }>(
        `SELECT id FROM users
          WHERE tenant_id = $1 AND till_counter_no = $2
          LIMIT 1`,
        [tenantId, parsed.counterNo],
      );
      tillUser = tillRes.rows[0] ? { id: tillRes.rows[0].id } : null;
    }
    const cashierDecision = resolveOfflineSaleCashier({
      counterNo: parsed.counterNo,
      stampedCashier,
      tillUser,
    });
    let cashierId = cashierDecision.cashierId ?? null;
    if (!cashierId && parsed.clientRef) {
      // A re-push of a bill that already landed is a duplicate,
      // not a new landing: a till change since it landed must
      // not park it. The sale store returns duplicate:true.
      const landed = await client.query<{ cashier_user_id: string }>(
        `SELECT cashier_user_id FROM retail_sales WHERE client_ref = $1 LIMIT 1`,
        [parsed.clientRef],
      );
      if (landed.rows[0]) cashierId = landed.rows[0].cashier_user_id;
    }
    if (!cashierId) {
      return {
        error: cashierDecision.error ?? "This offline bill is parked for checking",
        status: cashierDecision.status ?? 422,
      };
    }

    // Bill-referenced return lines: map the original bill by
    // its client_ref (the local UUIDs do not exist on live) and
    // each line onto the live original item with the same
    // product/unit/price/total identity, consuming quantity so
    // duplicate lines map one-for-one.
    let mixedReturns: MixedReturnGroup | null = null;
    if (rawReturns) {
      const originalClientRef =
        typeof rawReturns.originalClientRef === "string"
          ? rawReturns.originalClientRef
          : null;
      const reason =
        typeof rawReturns.reason === "string" ? rawReturns.reason.trim() : "";
      const lines = Array.isArray(rawReturns.lines)
        ? (rawReturns.lines as SyncReturnLine[])
        : [];
      if (!originalClientRef || !reason || !lines.length) {
        return {
          error:
            "This bill carries a return from a bill that is not on the live server yet — bill parked for checking",
          status: 422,
        };
      }
      const original = await client.query(
        `SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1`,
        [originalClientRef],
      );
      if (!original.rows[0]) {
        return {
          error:
            "This bill carries a return from a bill that is not on the live server yet — bill parked for checking",
          status: 422,
        };
      }
      const originalSaleId = original.rows[0].id as string;
      const liveItems = await client.query(
        `SELECT i.id, i.product_id, i.unit_id, i.qty,
                i.unit_price_paisa, i.line_total_paisa,
                COALESCE((SELECT SUM(ri.qty) FROM retail_sale_return_items ri
                           WHERE ri.sale_item_id = i.id), 0) AS returned_qty
           FROM retail_sale_items i
          WHERE i.sale_id = $1
          ORDER BY i.created_at ASC, i.id ASC`,
        [originalSaleId],
      );
      const pool = liveItems.rows.map((r) => ({
        id: r.id as string,
        productId: r.product_id as string | null,
        unitId: r.unit_id as string | null,
        qty: Number(r.qty),
        unitPricePaisa: Number(r.unit_price_paisa),
        lineTotalPaisa: Number(r.line_total_paisa),
        remaining: Number(r.qty) - Number(r.returned_qty),
      }));
      const mapped: { saleItemId: string; qty: number }[] = [];
      for (const line of lines) {
        const qty = Number(line.qty);
        const match =
          pool.find(
            (c) =>
              c.remaining >= qty &&
              c.productId === line.productId &&
              c.unitId === (line.unitId ?? null) &&
              c.unitPricePaisa === line.origUnitPricePaisa &&
              c.lineTotalPaisa === line.origLineTotalPaisa &&
              (line.origQty === null || c.qty === line.origQty),
          ) ??
          pool.find(
            (c) =>
              c.remaining >= qty &&
              c.productId === line.productId &&
              c.unitId === (line.unitId ?? null),
          );
        if (!match) {
          return {
            error:
              "This bill carries a return line that cannot be matched on the live bill — bill parked for checking",
            status: 422,
          };
        }
        match.remaining -= qty;
        mapped.push({ saleItemId: match.id, qty });
      }
      mixedReturns = { saleId: originalSaleId, reason, lines: mapped };
    }

    // Role gates stay ungated (null): the bill was already
    // punched offline under that till's rules — a price edit or
    // yesterday's date must not strand a real sale in the queue.
    if (billReturns) {
      return createBillReturnSale(client, tenantId, cashierId, parsed, billReturns, {
        cashierRole: null,
        syncReplay,
      });
    }
    if (mixedReturns) {
      return createMixedSale(client, tenantId, cashierId, parsed, mixedReturns, {
        cashierRole: null,
        syncReplay,
      });
    }
    return createRetailSale(client, tenantId, cashierId, parsed, {
      cashierRole: null,
      syncReplay,
    });
  });
  if ("error" in outcome) {
    return NextResponse.json(
      { ok: false, error: outcome.error },
      { status: outcome.status ?? 422 },
    );
  }
  const invoiceNo = Number(
    (outcome.sale as { invoice_no?: number | string | null }).invoice_no ?? 0,
  ) || null;
  const printedInvoiceNo = Number(
    (outcome.sale as { printed_invoice_no?: number | string | null })
      .printed_invoice_no ?? 0,
  ) || null;
  return NextResponse.json({
    ok: true,
    duplicate: outcome.sale.duplicate === true,
    saleId: outcome.sale.id,
    // Invoice mapping (249): the live number, the number printed
    // offline, and whether sync had to renumber. A re-sync of the
    // same bill returns the same mapping and changes nothing.
    invoiceNo,
    printedInvoiceNo,
    renumbered:
      printedInvoiceNo !== null && invoiceNo !== null &&
      printedInvoiceNo !== invoiceNo,
  });
}
