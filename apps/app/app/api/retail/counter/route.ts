import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  isRetailMatrixRole,
  normalizeRetailRole,
  retailModuleLabel,
} from "@/lib/retail-roles-core";
import { fetchMyPermissions } from "@/lib/retail-permissions";
import { permissionLabel } from "@/lib/retail-permissions-core";
import {
  fetchCounterCatalog,
  fetchNextRetailInvoiceNo,
} from "@/lib/retail-sale-store";
import {
  canSwitchBranch,
  crossBranchSaleRefused,
  effectiveActorBranchId,
  fetchMainBranchId,
  isBranchScopedBusinessType,
  resolveBranchStockScopePure,
} from "@/lib/branch-stock";
import { fetchDepartments } from "@/lib/retail-departments-store";
import { fetchTierPricingEnabled } from "@/lib/retail-tiers-store";
import {
  fetchActiveSchemes,
  fetchActiveSchemesForSlice,
} from "@/lib/retail-schemes-store";
import { resolveDefaultDiscountByProduct } from "@/lib/retail-schemes";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { retailProductSearchPatterns } from "@/lib/retail-product-search";
import { canRoleBackdate, canRoleEditPrice } from "@/lib/retail-counter-settings";
import { fetchActiveCoupons } from "@/lib/retail-coupons-store";
import { fetchRetailCounterSettings } from "@/lib/retail-counter-settings-store";
import { listCustomerTypes } from "@/lib/retail-customer-types-store";
import { fetchRetailWave3Settings } from "@/lib/retail-wave3-settings-store";
import { fetchRetailPaymentSettings } from "@/lib/retail-payment-settings-store";
import { fetchRetailReceiptSettings } from "@/lib/retail-receipt-settings-store";
import { fetchRetailCashSettings } from "@/lib/retail-cash-settings-store";
import { fetchMarkdownBatches } from "@/lib/retail-stock-truth-store";
import { fetchRetailPhase1Settings } from "@/lib/retail-phase1-settings-store";
import { fetchRetailPhase4SettingsSafe } from "@/lib/retail-phase4-settings-store";
import type { RetailPhase4Settings } from "@/lib/retail-phase4-settings";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { type BranchPriceOverride } from "@/lib/retail-branch-prices";
import {
  resolveRetailTaxSettings,
  type RetailTaxSettingsRow,
} from "@/lib/retail-tax-settings";

// GET /api/retail/counter — the counter screen's one load: active
// products with their sellable units and summed batch stock, plus the
// tenant's branches. Gated on retail_counter (not retail_catalog):
// the counter is a selling surface, and a tenant may run it without
// the catalog admin module.
//
// Optional query: ?branchId=<uuid>&counterNo=<n>. The counter page
// passes its picked branch + counter so the preview follows them:
// branch prices (168) are resolved for that branch, and a department
// till (168) filters the catalog to its department. Without the
// params the session defaults apply (the cashier's branch, counter
// 1) — exactly as before.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  // (speed Dec 18) Module + permission gates, in the SAME order and
  // with the SAME 401/403 bodies as requireRetailModule(session,
  // "counter") then requireAnyPermission(session, [...]) — inlined
  // only so this hot route reads the Phase 4 settings ONCE (the
  // gate's read is reused for department tills / branch pricing
  // below; it used to be read again inside the load) and the
  // caller's permission ticks ONCE (the gate used to fetch them,
  // then the route fetched them again for profit/branch checks).
  // Keep this mirror in step with lib/retail-roles.ts and
  // lib/retail-permissions.ts if either gate's rule ever changes.
  const role = await sessionRole(session);
  const matrixRole = normalizeRetailRole(role);
  const phase4Holder: { settings: RetailPhase4Settings | null } = {
    settings: null,
  };
  if (matrixRole && matrixRole !== "owner" && isRetailMatrixRole(matrixRole)) {
    const moduleDenied = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailPhase4SettingsSafe(client);
      phase4Holder.settings = settings;
      if (!settings.retail_roles_enabled) return false;
      const res = await client.query(
        `SELECT role, module, allowed FROM retail_role_permissions
          WHERE role = $1 AND module = $2`,
        [matrixRole, "counter"],
      );
      const row = res.rows[0] as { allowed?: boolean } | undefined;
      return !!row && row.allowed === false;
    });
    if (moduleDenied) {
      return NextResponse.json(
        {
          error: `You do not have access to ${retailModuleLabel("counter")}`,
          code: "ROLE_DENIED",
          module: "counter",
        },
        { status: 403 },
      );
    }
  }
  // fetchMyPermissions returns the full tick list for the owner, a
  // non-matrix role and an unresolved role — exactly the callers
  // requireAnyPermission passes without a tick check — so this
  // any-of test on the one fetch decides identically.
  const counterTicks = ["sell", "stock_view", "purchase", "products_manage"];
  const myPermissions = await fetchMyPermissions(session);
  if (!counterTicks.some((k) => myPermissions.includes(k))) {
    return NextResponse.json(
      {
        error: `You do not have permission: ${counterTicks.map(permissionLabel).join(" / ")}. Ask the owner to tick it for you in Users.`,
        code: "PERMISSION_DENIED",
        permission: counterTicks[0],
      },
      { status: 403 },
    );
  }
  const params = new URL(req.url).searchParams;
  const branchIdParam = params.get("branchId");
  const counterRaw = params.get("counterNo");
  let counterNo = 1;
  if (counterRaw !== null) {
    counterNo = Number(counterRaw);
    if (!Number.isInteger(counterNo) || counterNo < 1 || counterNo > 99) {
      return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
    }
  }
  // (speed-46810, owner Dec 8) Slice params — the counter no
  // longer loads the whole catalog (46,810 products ≈ 30 MB /
  // ~20 s). `q` = name/SKU/barcode search (top 50), `barcode` =
  // one exact code, `limit` = a browse set (first N by name),
  // `picker` = light id/name/sku rows for the pickers that share
  // this endpoint. With none of them the full catalog loads
  // exactly as before.
  // `search` is the same bounded exact-first slice as `q`
  // (Dec 15 retest: ?search= was unrecognised and fell through to
  // the full 46k catalog — 21-25s for an exact code).
  const qParam = (params.get("q") ?? params.get("search") ?? "").trim();
  const barcodeParam = (params.get("barcode") ?? "").trim();
  const pickerMode = params.get("picker") === "1";
  // (speed Dec 18) Last-sale rates (the DISTINCT ON below) are read
  // ONLY by the manual (no-bill) return's starting rate. The
  // browse/full load still carries them; a q/barcode search slice
  // carries them only when the caller asks (?rates=1 — the return
  // modal's remote search), so every keystroke search and scan no
  // longer pays the sale-items scan for a figure it never shows.
  const ratesParam = params.get("rates") === "1";
  const limitRaw = params.get("limit");
  let limitParam: number | undefined;
  if (limitRaw !== null) {
    limitParam = Number(limitRaw);
    if (!Number.isInteger(limitParam) || limitParam < 1 || limitParam > 500) {
      return badRequest("limit must be a whole number between 1 and 500");
    }
  }
  // (Jan 2 2027, held-bill resume) `ids` = exact products by id
  // (comma-separated uuids, at most 200 — a held bill's line cap).
  // The resume fetches the held lines' products this till's
  // 240-product browse cache never loaded, so a live product is
  // never mistaken for a removed one and dropped from the bill.
  const idsRaw = params.get("ids");
  let idsParam: string[] | undefined;
  if (idsRaw !== null) {
    const ids = [
      ...new Set(
        idsRaw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => isUuid(s)),
      ),
    ];
    if (ids.length === 0 || ids.length > 200) {
      return badRequest("ids must carry 1 to 200 product ids");
    }
    idsParam = ids;
  }

  const profitTick = myPermissions.includes("profit_view");
  // A lean slice (search / exact code / picker): identity and
  // settings were loaded once with the browse load and are retained
  // client-side, so slice responses never carry tillCounterNo.
  const isLeanSlice = pickerMode || !!(qParam || barcodeParam || idsParam);
  const data = await withTenant(session.tenantId, async (client) => {
    const user = await client.query<{ branch_id: string | null }>(
      "SELECT branch_id FROM users WHERE id = $1",
      [session.userId],
    );
    const userBranchId = user.rows[0]?.branch_id ?? null;
    // The preview branch: the page's pick wins, else the actor's
    // own branch. Only the owner is never
    // branch-bound — the role, not the user row, decides (Dec 8,
    // 2026: the live owner row carries a branch_id but may work
    // either branch). A branch-bound cashier asking for another
    // branch is a plain 400, never a silent pool — same rule as the
    // sale transaction. `role` was resolved once at the gates above.
    // (speed Dec 18) Till identity is ensured on the browse/full
    // load only — the one response that carries tillCounterNo and
    // the load the counter always opens with. A lean slice never
    // returned it, so ensuring (a user-row read, plus a write when
    // the seat is first assigned/cleared) on every search/scan was
    // pure latency; the identity itself is unchanged.
    const tillCounterNo = isLeanSlice
      ? null
      : await ensureTillCounterNo(client, session.tenantId, session.userId);
    const mainBranchId = await fetchMainBranchId(client, session.tenantId);
    // Read once: the cross-branch refusal and the branch stock
    // scope below both need it (resolveBranchStockScope used to
    // re-read it, and the main branch, a second time).
    const businessTypeRow = await client.query<{ business_type: string | null }>(
      "SELECT business_type FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    const businessType = businessTypeRow.rows[0]?.business_type ?? null;
    const actorBranchId = effectiveActorBranchId(role, userBranchId, mainBranchId);
    let previewBranchId = actorBranchId;
    if (branchIdParam) {
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [branchIdParam],
      );
      // Stale branch id (owner Dec 16: device held the archived
      // seed branch after live import) falls back to the actor /
      // Branch 1 — the till must never open on "Branch not found"
      // with an empty screen. A real other branch still 403s.
      if (branch.rowCount === 0) {
        previewBranchId = actorBranchId ?? mainBranchId;
      } else {
        const refused = crossBranchSaleRefused({
          businessType,
          requestedBranchId: branchIdParam,
          cashierBranchId: userBranchId,
          role,
          mainBranchId,
          permissions: myPermissions,
        });
        if (refused) return { error: refused, status: 403 };
        previewBranchId = branchIdParam;
      }
    }
    if (!previewBranchId) {
      const first = await client.query(
        "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
      );
      previewBranchId = (first.rows[0]?.id as string) ?? null;
    }
    // (157) Branch-scoped stock: a bakery / department_store /
    // retail counter sees ONLY its own branch's stock — the other
    // branch's batches never enter the catalog sums or the sale
    // FEFO pool. Retail is branch-scoped since Dec 8, 2026 (owner
    // order: Cash & Carry runs two branches).
    // Same scope resolveBranchStockScope computes, via its pure
    // twin with the business type + main branch already read above
    // — only the stock locations are still to fetch, and only for
    // a branch-scoped tenant with a preview branch (the early
    // return in the DB resolver, mirrored).
    const stockLocations =
      isBranchScopedBusinessType(businessType) && previewBranchId
        ? (
            await client.query<{ id: string; branch_id: string | null }>(
              "SELECT id, branch_id FROM stock_locations WHERE tenant_id = $1",
              [session.tenantId],
            )
          ).rows
        : [];
    const stockScope = resolveBranchStockScopePure({
      businessType,
      branchId: previewBranchId,
      mainBranchId,
      locations: stockLocations,
    });
    // The module gate's Phase 4 read, reused when it ran (matrix
    // roles); owner / non-matrix callers read it here, once.
    const phase4 =
      phase4Holder.settings ??
      (await fetchRetailPhase4SettingsSafe(client));
    // Phase 4 (168): a department till filters the catalog to its
    // department's products. Branch-specific bindings win over
    // chain-wide ones. Resolved before the catalog fetch so the
    // picker slice (and the search slice) honour it too.
    let departmentTill: { id: string; name: string } | null = null;
    if (phase4.retail_department_tills_enabled) {
      const dept = await client.query(
        `SELECT id, name FROM departments
          WHERE counter_no = $1 AND is_active = true
            AND (branch_id IS NULL OR branch_id = $2)
          ORDER BY branch_id NULLS LAST LIMIT 1`,
        [counterNo, previewBranchId],
      );
      if (dept.rowCount && dept.rowCount > 0) {
        departmentTill = {
          id: dept.rows[0].id as string,
          name: dept.rows[0].name as string,
        };
      }
    }
    // (speed-46810) Picker slice: light id/name/sku rows only.
    // The pickers never need prices, units or stock, and they used
    // to download the whole catalog (~30 MB) on every screen that
    // mounts one. Same department-till rule as the counter.
    if (pickerMode) {
      const pickerValues: unknown[] = [];
      let pickerWhere = `WHERE is_active = true AND is_sellable = true`;
      if (qParam) {
        // (speed Dec 26, migration 264) Same match set via
        // retail_product_search_ids() ('picker' scope: name
        // substring, sku/barcode prefix, exact-code-only for a
        // digits-only query, multi-word name match) — the inline
        // ILIKE form scanned the whole catalog under RLS.
        const patterns = retailProductSearchPatterns(qParam);
        pickerValues.push(
          session.tenantId,
          patterns.numeric ? null : patterns.contains,
          patterns.numeric ? null : patterns.codePrefix,
          patterns.numeric || patterns.prefixedCode
            ? patterns.codeExact
            : null,
          patterns.nameWords,
          patterns.codeExactAlt,
        );
        pickerWhere += ` AND id = ANY(ARRAY(SELECT retail_product_search_ids($1, 'picker', $2, $3, $4, $5, $6)))`;
      }
      if (departmentTill) {
        pickerValues.push(departmentTill.id);
        pickerWhere += ` AND department_id = $${pickerValues.length}`;
      }
      const pickerRows = await client.query(
        `SELECT id, name, sku FROM products ${pickerWhere} ORDER BY name${qParam ? " LIMIT 50" : limitParam !== undefined ? ` LIMIT ${limitParam}` : ""}`,
        pickerValues,
      );
      return { products: pickerRows.rows };
    }
    let products = await fetchCounterCatalog(client, stockScope, {
      q: qParam || undefined,
      barcode: barcodeParam || undefined,
      limit: limitParam,
      tenantId: session.tenantId,
      ids: idsParam,
    });
    if (departmentTill) {
      products = products.filter(
        (p) => (p as { department_id?: string | null }).department_id === departmentTill?.id,
      );
    }
    // (167, Phase 1) Near-expiry markdown: each catalog product
    // carries the effective markdown percent of its FEFO batch
    // (manual wins, else the owner's rule — off by default). The
    // counter shows the marked price and pre-fills the line discount
    // with it; the sale transaction applies the discount through
    // the existing per-line discountPercent path and never trusts
    // the preview.
    const phase1 = await fetchRetailPhase1Settings(client);
    const marked = await fetchMarkdownBatches(
      client,
      {
        enabled: phase1.retail_markdown_enabled,
        percent: phase1.retail_markdown_percent,
        hoursBeforeExpiry: phase1.retail_markdown_hours_before_expiry,
      },
      // (speed audit Dec 14) Only the returned slice's markdown is
      // ever read below — scope the batch scan to it.
      { productIds: products.map((p) => p.id as string) },
    );
    const markdownByProduct = new Map<string, number>();
    for (const b of marked) {
      // The markdown list is expiry-ordered, so the first batch per
      // product IS the FEFO batch the sale will draw from — keep it
      // and ignore later batches of the same product.
      if (!markdownByProduct.has(b.product_id)) {
        markdownByProduct.set(b.product_id, b.effective_percent);
      }
    }
    // Phase 4 (168): branch prices ride along as overrides for the
    // preview branch (the sale transaction re-resolves them
    // server-side and remains the source of truth).
    let branchPriceOverrides: BranchPriceOverride[] = [];
    if (phase4.retail_branch_pricing_enabled && previewBranchId) {
      // (Audit fix Dec 15, counter search speed) A search slice
      // carries only ITS products' overrides — the unscoped read
      // shipped every branch price row on every keystroke search
      // (the client merges slice overrides into its map; the
      // full/browse load still carries the whole set).
      const sliceIds =
        qParam || barcodeParam || idsParam
          ? products.map((p) => p.id as string)
          : null;
      const rows = sliceIds
        ? sliceIds.length === 0
          ? { rows: [] as Record<string, unknown>[] }
          : await client.query(
              `SELECT branch_id, product_id, unit_id, retail_price_paisa, wholesale_price_paisa
                 FROM retail_branch_prices
                WHERE branch_id = $1 AND product_id = ANY($2)`,
              [previewBranchId, sliceIds],
            )
        : await client.query(
            `SELECT branch_id, product_id, unit_id, retail_price_paisa, wholesale_price_paisa
               FROM retail_branch_prices WHERE branch_id = $1`,
            [previewBranchId],
          );
      branchPriceOverrides = rows.rows.map((r) => ({
        branch_id: r.branch_id as string,
        product_id: r.product_id as string,
        unit_id: (r.unit_id as string | null) ?? null,
        retail_price_paisa:
          r.retail_price_paisa === null ? null : Number(r.retail_price_paisa),
        wholesale_price_paisa:
          r.wholesale_price_paisa === null ? null : Number(r.wholesale_price_paisa),
      }));
    }
    // (owner Dec 6) Each product's standing Default Discount rides
    // the catalog so EVERY price display (search dropdown,
    // Product List, Cards tiles, the no-bill return rate) shows
    // the net price the customer actually pays — the discount is
    // dynamic across the software, not just the bill grid.
    // Resolved from the SAME active schemes the sale transaction
    // evaluates, and only while schemes are enabled (the sale
    // applies nothing when the switch is off, so no display may
    // promise a saving then either). Same shape as the product
    // detail read.
    const wave2 = await fetchRetailWave2Settings(client);
    // (speed-46810) Slice loads read only the schemes that can
    // affect the slice (SQL-scoped); full-catalog loads keep the
    // whole active set exactly as before.
    const isSlice = !!(
      qParam ||
      barcodeParam ||
      limitParam !== undefined ||
      idsParam !== undefined
    );
    const activeSchemes = !wave2.retail_schemes_enabled
      ? []
      : isSlice
        ? await fetchActiveSchemesForSlice(
            client,
            new Date(),
            products.map((p) => p.id as string),
            [
              ...new Set(
                products
                  .map((p) => (p as { category?: string | null }).category)
                  .filter((c): c is string => !!c),
              ),
            ],
            // (Dec 9) Happy Hours schemes ship before their window
            // opens so the counter indicator + preview switch on
            // at the right minute without a reload.
            { includeHappyOutsideHours: true },
          )
        : await fetchActiveSchemes(client, new Date(), {
            includeHappyOutsideHours: true,
          });
    const defaultDiscountByProduct =
      resolveDefaultDiscountByProduct(activeSchemes);
    // (owner Dec 15: "return jis rate sale usi rate return") Each
    // product carries its LAST sale rate per unit — the net paid
    // per piece on the most recent non-void sale line (line net
    // minus its scheme/Default-Discount saving, over qty). The
    // no-bill return starts at that rate, never today's price.
    // (speed Dec 18) Only that return path reads the figure, so a
    // q/barcode slice computes it only on ?rates=1 (the return
    // modal's remote search); the browse/full load — whose
    // products the modal also lists — always carries it. A slice
    // without rates ships last_sale_rates: {} and the return falls
    // back to today's net price only for a product fetched that
    // way, exactly as a never-sold product already did.
    const wantLastRates = !(qParam || barcodeParam || idsParam) || ratesParam;
    const lastRateByKey = new Map<string, number>();
    if (wantLastRates && products.length > 0) {
      const lastRates = await client.query(
        `SELECT DISTINCT ON (i.product_id, i.unit_id)
                i.product_id, i.unit_id,
                ROUND((i.line_total_paisa - i.scheme_discount_paisa)
                      / NULLIF(i.qty, 0))::bigint AS rate_paisa
           FROM retail_sale_items i
           JOIN retail_sales s ON s.id = i.sale_id
          WHERE i.product_id = ANY($1) AND i.qty > 0
            AND s.status <> 'void'
          ORDER BY i.product_id, i.unit_id, s.created_at DESC, i.created_at DESC`,
        [products.map((p) => p.id as string)],
      );
      for (const r of lastRates.rows) {
        lastRateByKey.set(
          `${r.product_id as string}|${(r.unit_id as string | null) ?? ""}`,
          Number(r.rate_paisa),
        );
      }
    }
    const productsWithMarkdown = products.map((p) => {
      // Schemes never see a Not For Discount line at sale time,
      // so its price displays never promise the saving either.
      const dd =
        (p as { not_for_discount?: boolean }).not_for_discount === true
          ? undefined
          : defaultDiscountByProduct.get(p.id as string);
      return {
        ...p,
        last_sale_rates: Object.fromEntries(
          [...lastRateByKey.entries()]
            .filter(([k]) => k.startsWith(`${p.id as string}|`))
            .map(([k, v]) => [k.slice((p.id as string).length + 1), v]),
        ),
        markdown_percent: markdownByProduct.get(p.id as string) ?? 0,
        default_discount:
          dd === undefined
            ? null
            : dd.type === "flat_off"
              ? { type: "flat_off" as const, amount_paisa: dd.amountPaisa }
              : { type: "percent_off" as const, percent: dd.percent },
      };
    });
    // (173, Candela C5) Margin gate — the SAME rule as C4's GRN
    // margin columns (owner / supervisor only), enforced
    // SERVER-side: a cashier's catalog carries cost_paisa: null on
    // every product, so no cost or margin data ever reaches a
    // cashier-role browser at all. The counter hides the margin
    // columns + the Show Profit estimate when canViewMargin is
    // false (the server transaction still enforces below-cost +
    // price-lock from its own catalog read). `role` was resolved
    // above for the branch check and is reused here.
    // Owner Dec 21, 2026: counter ko till par har access — F6
    // cost + F8 profit bhi. The profit_view tick is the gate
    // (counter default ON, owner untick in Users bands it).
    const canViewMargin = profitTick;
    const gatedProducts = canViewMargin
      ? productsWithMarkdown
      : productsWithMarkdown.map((p) => ({ ...p, cost_paisa: null }));
    // (speed audit Dec 14, owner "code likhny sy foran ku ni ata")
    // Search / exact-code slices return LEAN: the till's search
    // paths read only products + schemes (settings, branches,
    // coupons, payable etc. were loaded once with the counter and
    // are retained client-side). Running ~15 extra sequential
    // settings/ledger queries on every keystroke search and every
    // scan was pure latency. Full/browse loads below are unchanged.
    if (qParam || barcodeParam || idsParam) {
      return {
        products: gatedProducts,
        canViewMargin,
        schemes: activeSchemes,
        schemesEnabled: wave2.retail_schemes_enabled,
        branchPriceOverrides,
        departmentTill,
        previewBranchId,
      };
    }
    const branches = await client.query(
      // (Dec 2, slip design) address + phone ride along so the
      // printed slip can show them under the shop name.
      "SELECT id, name, code, is_active, address, phone FROM branches WHERE is_active = true ORDER BY name",
    );
    // (155) Departments for the counter's filter chips — empty for
    // tenants without the module (retail has none; the feature gate
    // keeps the module off there, and the list is just data).
    const departments = await fetchDepartments(client);
    const wave3 = await fetchRetailWave3Settings(client);
    // (187, Candela completion T4) Counter behaviour settings.
    const counterSettings = await fetchRetailCounterSettings(client);
    // GST preview figures (Wave 3 i1): the counter shows the tax the
    // server WILL store; the sale transaction recomputes it and
    // remains the source of truth.
    const taxRowRes = await client.query(
      `SELECT retail_tax_inclusive, retail_gst_rate FROM tenant_settings LIMIT 1`,
    );
    const profileRes = await client.query(
      "SELECT rate_percent FROM tax_profiles WHERE is_default = true AND is_active = true LIMIT 1",
    );
    const taxSettings = resolveRetailTaxSettings(
      (taxRowRes.rows[0] ?? null) as RetailTaxSettingsRow | null,
      (profileRes.rows[0]?.rate_percent as string | undefined) ?? null,
    );
    return {
      products: gatedProducts,
      // (173, Candela C5) Whether the caller may see cost / margin
      // (owner / supervisor only). The counter hides the margin
      // columns + Show Profit when this is false.
      canViewMargin,
      branches: branches.rows,
      userBranchId: actorBranchId ?? userBranchId,
      canSwitchBranch: canSwitchBranch(role, myPermissions),
      role,
      tillCounterNo,
      departments,
      // Wave 1 (b3): lets the counter preview tier prices only when
      // the tenant has quantity-break pricing switched on.
      tierPricingEnabled: await fetchTierPricingEnabled(client),
      // Wave 2 (b4/b6): active schemes for the bill preview (the sale
      // transaction re-evaluates them server-side) + loyalty
      // settings so the counter can show balances and redemption.
      // (speed-46810) Slice loads carry only the schemes that can
      // affect the slice (fetchActiveSchemesForSlice above) —
      // shipping all ~27k standing default discounts made every
      // counter response ~8.5 MB. The client merges slices by
      // scheme id. Full-catalog loads keep the whole list.
      schemes: activeSchemes,
      schemesEnabled: wave2.retail_schemes_enabled,
      // (190, Candela completion T7) Active gift coupons for the
      // counter preview (the sale transaction re-evaluates the
      // typed code server-side). Coupons are NOT gated by the
      // schemes switch — a tenant with no schemes may still run
      // coupons.
      coupons: await fetchActiveCoupons(client, new Date()),
      loyalty: {
        enabled: wave2.retail_loyalty_enabled,
        pointsPer100Rs: wave2.retail_loyalty_points_per_100rs,
        paisaPerPoint: wave2.retail_loyalty_paisa_per_point,
      },
      // (185, Candela completion T2) Customer types for the
      // add-customer popup's picker + Security On for the customer
      // search lists (hide names, show card + phone tail).
      customerTypes: await listCustomerTypes(client),
      customerSecurityOn: wave2.retail_customer_security_on,
      // (187, Candela completion T4) Counter behaviour: the
      // negative-stock mode for the warn popup, auto-hold for
      // New Bill, the default salesperson — plus THIS user's
      // price-edit right, resolved server-side (the sale
      // transaction enforces it again).
      counterSettings,
      canEditPrice:
        canRoleEditPrice(role, counterSettings) &&
        myPermissions.includes("price_change"),
      permissions: myPermissions,
      // (190, Candela O3) THIS user's back-date right, resolved
      // server-side — the checkout date picker disables past
      // dates when false (the sale transaction enforces it).
      canBackdate: canRoleBackdate(role, counterSettings),
      // Wave 3: scale barcodes (g2a) + GST-on-bills preview (i1).
      scaleBarcode: {
        enabled: wave3.retail_scale_barcode_enabled,
        prefix: wave3.retail_scale_barcode_prefix,
      },
      gst: {
        enabled: wave3.retail_gst_on_bills_enabled,
        ratePercent: taxSettings.retail_gst_rate,
        inclusive: taxSettings.retail_tax_inclusive,
        authority: wave3.retail_tax_authority,
      },
      // Phase 2 (139): which counter tenders are switched on —
      // Card / JazzCash / EasyPaisa default OFF; cash + udhaar
      // (credit) are never gated.
      payments: await fetchRetailPaymentSettings(client),
      // Receipt customisation (092, Xona parity Phase 6): the
      // logo / thank-you note / "Scan to Pay" QR the counter prints
      // on every receipt. Resolved with defaults, so a tenant that
      // never set anything gets today's receipt exactly.
      receipt: await fetchRetailReceiptSettings(client),
      // Phase 2 (165): cash handling for the counter — the drawer
      // kick + idle lock settings, and the invoice (cashier)
      // printer name the drawer is attached to. The printer name
      // comes from printer_settings (branch row, else the tenant
      // default) because cashiers cannot read /api/settings/printers
      // (owner/supervisor only). Null = no drawer configured; the
      // counter then never attempts a kick.
      cash: await fetchRetailCashSettings(client),
      printer: await (async () => {
        // (237, owner Dec 14) All three retail printer names ride
        // the counter payload (cashiers cannot read
        // /api/settings/printers): Bill (invoice), Label and
        // A4/Report. Branch row wins per name, tenant default
        // fills the gaps; null = browser-dialog fallback.
        type PrinterRow = {
          invoice_printer: string | null;
          label_printer: string | null;
          report_printer: string | null;
        };
        const cols = "invoice_printer, label_printer, report_printer";
        const own = userBranchId
          ? await client.query(
              `SELECT ${cols} FROM printer_settings WHERE branch_id = $1`,
              [userBranchId],
            )
          : { rowCount: 0, rows: [] as PrinterRow[] };
        const fallback = await client.query(
          `SELECT ${cols} FROM printer_settings WHERE branch_id IS NULL`,
        );
        const o = (own.rows[0] ?? {}) as Partial<PrinterRow>;
        const f = (fallback.rows[0] ?? {}) as Partial<PrinterRow>;
        return {
          invoice: o.invoice_printer ?? f.invoice_printer ?? null,
          label: o.label_printer ?? f.label_printer ?? null,
          report: o.report_printer ?? f.report_printer ?? null,
        };
      })(),
      // Phase 4 (168): branch price overrides for the preview
      // branch + the department this counter is bound to (null when
      // the feature is off or the counter is unbound). The sale
      // transaction re-resolves both server-side.
      branchPriceOverrides,
      departmentTill,
      previewBranchId,
      // (owner Dec 22, 2026) The next invoice number for THIS
      // till, shown beside the Customer button (Classic +
      // Cards). Scope-tagged with the branch + counter it was
      // computed for — the sale stamps the user's own till
      // identity (tillCounterNo), never the device counter, so
      // that is the counter the number belongs to. A no-till
      // account cannot sell and gets no number (null), never a
      // guess. Lean search slices never carry it; the till
      // refreshes it through /api/retail/counter/next-invoice
      // after a sale / hold / retrieve / return.
      nextInvoiceNo:
        previewBranchId && tillCounterNo !== null
          ? await fetchNextRetailInvoiceNo(
              client,
              session.tenantId,
              previewBranchId,
              tillCounterNo,
            )
          : null,
      nextInvoiceBranchId: previewBranchId,
      nextInvoiceCounterNo: tillCounterNo,
      // (speed Dec 18) No payable_paisa here any more: the counter
      // header has shown only Prev. Bal since Dec 2, and no other
      // consumer of this route reads the field (the credit /
      // supplier-ledger / till-money loads take only receipt +
      // printer from it), so the all-time supplier-ledger scan
      // behind it was paid on every counter load for a figure
      // nobody displayed. The figure itself is unchanged where it
      // IS shown: dashboard, owner day-close and the A-05 report
      // still read it from fetchTotalPayablePaisa.
    };
  });
  if ("error" in data && "status" in data) {
    return NextResponse.json({ error: data.error }, { status: data.status });
  }
  return NextResponse.json(data);
}
