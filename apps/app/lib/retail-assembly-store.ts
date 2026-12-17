// DB access for Candela C3 (171): product assembly (BOM), alternate
// barcodes and opening stock. All queries run inside the caller's
// withTenant transaction, so RLS confines every read and write to the
// caller's tenant — the tenant_id predicates below are the codebase's
// usual belt on top of the RLS braces, never a substitute for them.
//
// The stock rules mirror the two existing writers: the sale
// transaction (FEFO allocation with batches locked FOR UPDATE, stock
// never goes negative, the whole operation refused when any line is
// short) and GRN receive (batch merge by product + batch_no + expiry,
// location rules for branch-scoped tenants).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { fetchBranchFefoBatches, branchOfLocation, effectiveActorBranchId, fetchMainBranchId, isBranchScopedBusinessType, resolveBranchStockScope } from "@/lib/branch-stock";
import { allocateFefo } from "@/lib/retail-sale";
import {
  rollUpAssemblyCost,
  validateBarcodeFormat,
  validateBomLines,
  weightedComponentUnitCost,
  type BomLineInput,
} from "@/lib/retail-candela-c3";
import { parseExpiryDate, parseQty, weightedAverageCostPaisa } from "@/lib/retail-stock";
import {
  BARCODE_GENERATE_MAX,
  mintBarcodeCandidate,
  mintBarcodeSeries,
} from "@/lib/retail-barcodes";

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };

// ---------------------------------------------------------------------------
// BOM.
// ---------------------------------------------------------------------------

export interface BomLineRow {
  component_product_id: string;
  component_name: string;
  component_sku: string;
  qty: number;
  /** On-hand stock of the component, base units (pooled view). */
  stock_qty: number;
}

export async function fetchBom(
  client: PoolClient,
  productId: string,
): Promise<BomLineRow[]> {
  const res = await client.query(
    `SELECT b.component_product_id, b.qty, p.name AS component_name, p.sku AS component_sku,
            COALESCE((SELECT SUM(qty_on_hand) FROM stock_batches WHERE product_id = b.component_product_id), 0) AS stock_qty
       FROM retail_product_bom b
       JOIN products p ON p.id = b.component_product_id
      WHERE b.product_id = $1
      ORDER BY b.sort_order, b.created_at`,
    [productId],
  );
  return res.rows.map((r) => ({
    component_product_id: r.component_product_id as string,
    component_name: r.component_name as string,
    component_sku: r.component_sku as string,
    qty: Number(r.qty),
    stock_qty: Number(r.stock_qty),
  }));
}

/**
 * Replace a product's BOM. The finished product must be an active
 * assembly product; the lines are validated by the pure C3 helper.
 */
export async function saveBom(
  client: PoolClient,
  tenantId: string,
  productId: string,
  lines: readonly BomLineInput[],
): Promise<Outcome<BomLineRow[]>> {
  const head = await client.query(
    "SELECT id, product_type, is_active FROM products WHERE id = $1 FOR UPDATE",
    [productId],
  );
  if (head.rowCount === 0) return { ok: false, error: "Product not found", status: 404 };
  if (head.rows[0].product_type !== "assembly") {
    return {
      ok: false,
      error: "Only an assembly product can have a bill of materials",
      status: 400,
    };
  }
  if (head.rows[0].is_active !== true) {
    return { ok: false, error: "Cannot define a bill of materials for an inactive product", status: 400 };
  }
  // DB-backed component check (existence + active), in one round.
  const ids = [...new Set(lines.map((l) => l.componentProductId))];
  const found = new Map<string, { exists: boolean; isActive: boolean }>();
  if (ids.length > 0) {
    const res = await client.query(
      "SELECT id, is_active FROM products WHERE id = ANY($1::uuid[])",
      [ids],
    );
    for (const row of res.rows) {
      found.set(row.id as string, { exists: true, isActive: row.is_active === true });
    }
  }
  const check = validateBomLines(productId, lines, (id) => found.get(id) ?? null);
  if (!check.ok) return { ok: false, error: check.error, status: 400 };
  await client.query("DELETE FROM retail_product_bom WHERE product_id = $1", [productId]);
  let order = 0;
  for (const line of lines) {
    await client.query(
      `INSERT INTO retail_product_bom (tenant_id, product_id, component_product_id, qty, sort_order)
         VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, productId, line.componentProductId, line.qty, order++],
    );
  }
  return { ok: true, value: await fetchBom(client, productId) };
}

// ---------------------------------------------------------------------------
// Alternate barcodes.
// ---------------------------------------------------------------------------

export interface AltBarcodeRow {
  id: string;
  barcode: string;
  label: string | null;
}

/** Where a barcode already lives in this tenant, if anywhere. */
export async function findBarcodeOwner(
  client: PoolClient,
  barcode: string,
): Promise<
  | { kind: "product" | "unit" | "alternate"; productId: string; productName: string }
  | null
> {
  const product = await client.query(
    "SELECT id, name FROM products WHERE barcode = $1",
    [barcode],
  );
  if (product.rowCount) {
    return { kind: "product", productId: product.rows[0].id as string, productName: product.rows[0].name as string };
  }
  const unit = await client.query(
    `SELECT pu.product_id, p.name FROM product_units pu
       JOIN products p ON p.id = pu.product_id WHERE pu.barcode = $1`,
    [barcode],
  );
  if (unit.rowCount) {
    return { kind: "unit", productId: unit.rows[0].product_id as string, productName: unit.rows[0].name as string };
  }
  const alt = await client.query(
    `SELECT pb.product_id, p.name FROM product_barcodes pb
       JOIN products p ON p.id = pb.product_id WHERE pb.barcode = $1`,
    [barcode],
  );
  if (alt.rowCount) {
    return { kind: "alternate", productId: alt.rows[0].product_id as string, productName: alt.rows[0].name as string };
  }
  return null;
}

export async function fetchProductBarcodes(
  client: PoolClient,
  productId: string,
): Promise<AltBarcodeRow[]> {
  const res = await client.query(
    "SELECT id, barcode, label FROM product_barcodes WHERE product_id = $1 ORDER BY created_at",
    [productId],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    barcode: r.barcode as string,
    label: (r.label as string | null) ?? null,
  }));
}

export async function addProductBarcode(
  client: PoolClient,
  tenantId: string,
  productId: string,
  rawBarcode: unknown,
  rawLabel: unknown,
): Promise<Outcome<AltBarcodeRow>> {
  const head = await client.query(
    "SELECT id, is_active FROM products WHERE id = $1",
    [productId],
  );
  if (head.rowCount === 0) return { ok: false, error: "Product not found", status: 404 };
  if (head.rows[0].is_active !== true) {
    return { ok: false, error: "Cannot add a barcode to an inactive product", status: 400 };
  }
  const format = validateBarcodeFormat(rawBarcode);
  if (!format.ok) return { ok: false, error: format.error, status: 400 };
  const label =
    typeof rawLabel === "string" && rawLabel.trim() !== ""
      ? rawLabel.trim().slice(0, 120)
      : null;
  const owner = await findBarcodeOwner(client, format.barcode);
  if (owner) {
    const where =
      owner.kind === "product"
        ? "the product's own barcode"
        : owner.kind === "unit"
          ? "a pack-unit barcode"
          : "another alternate barcode";
    return {
      ok: false,
      error: `Barcode ${format.barcode} is already ${where} on "${owner.productName}"`,
      status: 409,
    };
  }
  const res = await client.query(
    `INSERT INTO product_barcodes (tenant_id, product_id, barcode, label)
       VALUES ($1, $2, $3, $4)
       RETURNING id, barcode, label`,
    [tenantId, productId, format.barcode, label],
  );
  const row = res.rows[0];
  return {
    ok: true,
    value: { id: row.id as string, barcode: row.barcode as string, label: (row.label as string | null) ?? null },
  };
}

export async function deleteProductBarcode(
  client: PoolClient,
  productId: string,
  barcodeId: string,
): Promise<Outcome<null>> {
  const res = await client.query(
    "DELETE FROM product_barcodes WHERE id = $1 AND product_id = $2",
    [barcodeId, productId],
  );
  if (res.rowCount === 0) {
    return { ok: false, error: "Barcode not found", status: 404 };
  }
  return { ok: true, value: null };
}

/**
 * Multiple barcode generation (owner Dec 8, 2026 — Candela parity,
 * better: generate + print in one click from the product screen).
 *   mode "same"   — one code for many labels: the product's own
 *                   barcode when it has one, else one generated code
 *                   saved as an alternate. Nothing new is saved when
 *                   the product already carries a barcode.
 *   mode "unique" — a series of `count` fresh codes, each saved as
 *                   an alternate barcode (label "Generated") so
 *                   every printed label scans immediately.
 * Every minted code is checked against the whole tenant (product,
 * pack-unit and alternate barcodes, plus SKUs) and re-minted on a
 * clash — a generated label can never scan to the wrong product.
 */
export async function generateProductBarcodes(
  client: PoolClient,
  tenantId: string,
  productId: string,
  rawMode: unknown,
  rawCount: unknown,
): Promise<
  Outcome<{ mode: "same" | "unique"; codes: string[]; created: AltBarcodeRow[] }>
> {
  const mode = rawMode === "unique" ? "unique" : rawMode === "same" ? "same" : null;
  if (!mode) return { ok: false, error: "Choose same barcode or unique series", status: 400 };
  const count = Math.floor(Number(rawCount));
  if (!Number.isFinite(count) || count < 1 || count > BARCODE_GENERATE_MAX) {
    return {
      ok: false,
      error: `Labels must be between 1 and ${BARCODE_GENERATE_MAX}`,
      status: 400,
    };
  }
  const head = await client.query(
    "SELECT id, barcode, is_active FROM products WHERE id = $1",
    [productId],
  );
  if (head.rowCount === 0) return { ok: false, error: "Product not found", status: 404 };
  if (head.rows[0].is_active !== true) {
    return { ok: false, error: "Cannot generate barcodes for an inactive product", status: 400 };
  }

  async function codeIsFree(code: string): Promise<boolean> {
    if (await findBarcodeOwner(client, code)) return false;
    const sku = await client.query("SELECT id FROM products WHERE sku = $1", [code]);
    return sku.rowCount === 0;
  }
  async function mintFree(sequence: number): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = mintBarcodeCandidate(sequence);
      if (await codeIsFree(code)) return code;
    }
    throw new Error("Could not generate a free barcode — try again");
  }
  async function saveAlt(code: string): Promise<AltBarcodeRow> {
    const res = await client.query(
      `INSERT INTO product_barcodes (tenant_id, product_id, barcode, label)
       VALUES ($1, $2, $3, 'Generated')
       RETURNING id, barcode, label`,
      [tenantId, productId, code],
    );
    const row = res.rows[0];
    return { id: row.id as string, barcode: row.barcode as string, label: (row.label as string | null) ?? null };
  }

  if (mode === "same") {
    const own = (head.rows[0].barcode as string | null)?.trim();
    if (own) return { ok: true, value: { mode, codes: [own], created: [] } };
    const existing = await fetchProductBarcodes(client, productId);
    if (existing.length > 0) {
      return { ok: true, value: { mode, codes: [existing[0].barcode], created: [] } };
    }
    const code = await mintFree(1);
    const created = [await saveAlt(code)];
    return { ok: true, value: { mode, codes: [code], created } };
  }

  // Unique series: one random body so labels read in order; if any
  // code in the series clashes, re-mint the whole series body.
  let codes: string[] = [];
  for (let attempt = 0; attempt < 50; attempt++) {
    codes = mintBarcodeSeries(count);
    let allFree = true;
    for (const code of codes) {
      if (!(await codeIsFree(code))) { allFree = false; break; }
    }
    if (allFree) break;
    codes = [];
  }
  if (codes.length === 0) {
    throw new Error("Could not generate free barcodes — try again");
  }
  const created: AltBarcodeRow[] = [];
  for (const code of codes) created.push(await saveAlt(code));
  return { ok: true, value: { mode, codes, created } };
}

// ---------------------------------------------------------------------------
// Branch-scoped location (mirrors GRN receive, 147/157).
// ---------------------------------------------------------------------------

async function resolveStockLocation(
  client: PoolClient,
  session: SessionClaims,
  rawLocationId: unknown,
): Promise<Outcome<string | null>> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  const businessType = bt.rows[0]?.business_type ?? null;
  if (!isBranchScopedBusinessType(businessType)) {
    return { ok: true, value: null };
  }
  const locationId =
    typeof rawLocationId === "string" && rawLocationId.trim() !== ""
      ? rawLocationId.trim()
      : null;
  if (!locationId) {
    return { ok: false, error: "Choose the receiving location for this branch first", status: 400 };
  }
  const loc = await client.query<{ branch_id: string | null; is_active: boolean }>(
    "SELECT branch_id, is_active FROM stock_locations WHERE id = $1",
    [locationId],
  );
  if (loc.rowCount === 0 || loc.rows[0].is_active !== true) {
    return { ok: false, error: "Receiving location not found", status: 404 };
  }
  const locationBranchId = await branchOfLocation(client, session.tenantId, locationId);
  if (locationBranchId === null) {
    return { ok: false, error: "Receiving location has no branch", status: 400 };
  }
  const receiver = await client.query<{
    branch_id: string | null;
    role_name: string | null;
  }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [session.userId],
  );
  const receiverBranchId = effectiveActorBranchId(
    receiver.rows[0]?.role_name ?? null,
    receiver.rows[0]?.branch_id ?? null,
    await fetchMainBranchId(client, session.tenantId),
  );
  if (receiverBranchId !== null && locationBranchId !== receiverBranchId) {
    return { ok: false, error: "The receiving location belongs to another branch", status: 400 };
  }
  return { ok: true, value: locationId };
}

async function nextDocNo(
  client: PoolClient,
  table: string,
  column: string,
  prefix: string,
): Promise<string> {
  // Same MAX()+1 pattern as GRN numbering, under the tenant row lock
  // the caller holds — two concurrent creates cannot take one number.
  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(${column} FROM ${prefix.length + 1}))::bigint), 0) + 1 AS n
       FROM ${table} WHERE ${column} ~ '^${prefix}[0-9]+$'`,
    [],
  );
  return `${prefix}${seq.rows[0].n}`;
}

// ---------------------------------------------------------------------------
// Assemblies.
// ---------------------------------------------------------------------------

export interface AssemblyListRow {
  id: string;
  assembly_no: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  qty: number;
  unit_cost_paisa: number;
  total_cost_paisa: number;
  status: "completed" | "reversed";
  note: string | null;
  created_by_name: string | null;
  created_at: string;
  reversed_at: string | null;
}

export async function fetchAssemblies(
  client: PoolClient,
  limit = 100,
): Promise<AssemblyListRow[]> {
  const res = await client.query(
    `SELECT a.id, a.assembly_no, a.product_id,
            COALESCE(p.name, a.product_name) AS product_name,
            COALESCE(p.sku, a.product_sku) AS product_sku,
            a.qty, a.unit_cost_paisa, a.total_cost_paisa, a.status, a.note, a.created_at, a.reversed_at,
            u.full_name AS created_by_name
       FROM retail_assemblies a
       LEFT JOIN products p ON p.id = a.product_id
       LEFT JOIN users u ON u.id = a.created_by
      ORDER BY a.created_at DESC, a.assembly_no DESC
      LIMIT $1`,
    [Math.min(Math.max(limit, 1), 200)],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    assembly_no: r.assembly_no as string,
    product_id: r.product_id as string,
    product_name: r.product_name as string,
    product_sku: r.product_sku as string,
    qty: Number(r.qty),
    unit_cost_paisa: Number(r.unit_cost_paisa),
    total_cost_paisa: Number(r.total_cost_paisa),
    status: r.status as "completed" | "reversed",
    note: (r.note as string | null) ?? null,
    created_by_name: (r.created_by_name as string | null) ?? null,
    created_at: r.created_at as string,
    reversed_at: (r.reversed_at as string | null) ?? null,
  }));
}

export interface AssembleInput {
  productId: string;
  qty: unknown;
  note?: unknown;
  locationId?: unknown;
}

/**
 * Assemble a finished product: consume the BOM components FEFO and
 * produce a batch of the finished product at the rolled-up cost.
 * One transaction — a short component refuses the WHOLE assembly,
 * naming the product and the available vs requested quantities.
 */
export async function assemble(
  client: PoolClient,
  session: SessionClaims,
  input: AssembleInput,
): Promise<Outcome<AssemblyListRow>> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [session.tenantId]);
  const qty = parseQty(input.qty);
  if (qty === null) {
    return { ok: false, error: "Quantity must be more than 0", status: 400 };
  }
  const note =
    typeof input.note === "string" && input.note.trim() !== ""
      ? input.note.trim().slice(0, 500)
      : null;
  const location = await resolveStockLocation(client, session, input.locationId);
  if (!location.ok) return { ok: false, error: location.error, status: location.status ?? 400 };

  const head = await client.query(
    "SELECT id, name, sku, product_type, is_active FROM products WHERE id = $1 FOR UPDATE",
    [input.productId],
  );
  if (head.rowCount === 0) return { ok: false, error: "Product not found", status: 404 };
  const finished = head.rows[0];
  if (finished.product_type !== "assembly") {
    return { ok: false, error: `"${finished.name}" is not an assembly product`, status: 400 };
  }
  if (finished.is_active !== true) {
    return { ok: false, error: `"${finished.name}" is inactive`, status: 400 };
  }
  const bom = await fetchBom(client, input.productId);
  if (bom.length === 0) {
    return { ok: false, error: `"${finished.name}" has no bill of materials yet`, status: 400 };
  }

  // The RECEIVING location's branch decides the FEFO pool (Dec 8,
  // 2026): components come from the branch the finished goods land
  // in — never the actor's user-row branch (an owner working Branch
  // 2 must draw Branch 2 components). Unscoped tenants resolve
  // unscoped as before (location is null there).
  const scopeBranchId =
    location.value !== null
      ? await branchOfLocation(client, session.tenantId, location.value)
      : null;
  const scope = await resolveBranchStockScope(
    client,
    session.tenantId,
    scopeBranchId,
  );

  // Allocate every component FEFO before writing anything.
  const allocationsByComponent = new Map<
    string,
    { batch_id: string; qty: number; cost_paisa: number }[]
  >();
  for (const line of bom) {
    const required = Math.round(line.qty * qty * 1000) / 1000;
    const batches = await fetchBranchFefoBatches(client, line.component_product_id, scope);
    const allocation = allocateFefo(batches, required);
    if (!allocation) {
      const available = batches.reduce((s, b) => s + Number(b.qty_on_hand), 0);
      return {
        ok: false,
        error: `Insufficient stock for "${line.component_name}": available ${available}, requested ${required}`,
        status: 400,
      };
    }
    const costs = await client.query<{ id: string; cost_paisa: number }>(
      "SELECT id, cost_paisa FROM stock_batches WHERE id = ANY($1::uuid[])",
      [allocation.map((a) => a.batch_id)],
    );
    const costByBatch = new Map(costs.rows.map((r) => [r.id as string, Number(r.cost_paisa)]));
    allocationsByComponent.set(
      line.component_product_id,
      allocation.map((a) => ({
        batch_id: a.batch_id,
        qty: a.qty,
        cost_paisa: costByBatch.get(a.batch_id) ?? 0,
      })),
    );
  }

  // Cost roll-up from the batches actually consumed.
  const allAllocations = [...allocationsByComponent.values()]
    .flat()
    .map((a) => ({ qty: a.qty, costPaisa: a.cost_paisa }));
  const rollUp = rollUpAssemblyCost(allAllocations, qty);

  // Consume the components.
  for (const allocs of allocationsByComponent.values()) {
    for (const a of allocs) {
      await client.query(
        "UPDATE stock_batches SET qty_on_hand = qty_on_hand - $1::numeric, updated_at = now() WHERE id = $2",
        [a.qty, a.batch_id],
      );
    }
  }

  const assemblyNo = await nextDocNo(client, "retail_assemblies", "assembly_no", "ASM-");
  const produced = await client.query(
    `INSERT INTO stock_batches
       (tenant_id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, location_id)
     VALUES ($1,$2,$3,NULL,$4,$5,$6) RETURNING id`,
    [session.tenantId, input.productId, assemblyNo, qty, rollUp.unitCostPaisa, location.value],
  );
  const producedBatchId = produced.rows[0].id as string;

  const headRow = await client.query(
    `INSERT INTO retail_assemblies
       (tenant_id, assembly_no, product_id, qty, unit_cost_paisa, total_cost_paisa,
        produced_batch_id, status, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'completed',$8,$9) RETURNING id`,
    [
      session.tenantId,
      assemblyNo,
      input.productId,
      qty,
      rollUp.unitCostPaisa,
      rollUp.totalCostPaisa,
      producedBatchId,
      note,
      session.userId,
    ],
  );
  const assemblyId = headRow.rows[0].id as string;
  for (const line of bom) {
    const allocs = allocationsByComponent.get(line.component_product_id) ?? [];
    const lineUnitCost = weightedComponentUnitCost(
      allocs.map((a) => ({ qty: a.qty, costPaisa: a.cost_paisa })),
    );
    const lineQty = Math.round(line.qty * qty * 1000) / 1000;
    await client.query(
      `INSERT INTO retail_assembly_lines
         (tenant_id, assembly_id, component_product_id, qty, unit_cost_paisa, cost_paisa)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        session.tenantId,
        assemblyId,
        line.component_product_id,
        lineQty,
        lineUnitCost,
        Math.round(lineQty * lineUnitCost),
      ],
    );
    for (const a of allocs) {
      await client.query(
        `INSERT INTO retail_assembly_allocations
           (tenant_id, assembly_id, component_product_id, batch_id, qty, cost_paisa)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [session.tenantId, assemblyId, line.component_product_id, a.batch_id, a.qty, a.cost_paisa],
      );
    }
  }
  await audit(client, session, "retail.assembly.create", "retail_assembly", assemblyId, {
    assembly_no: assemblyNo,
    product_id: input.productId,
    qty,
    unit_cost_paisa: rollUp.unitCostPaisa,
    total_cost_paisa: rollUp.totalCostPaisa,
  });
  // The newest assembly is the one just created (created_at DESC).
  const created = (await fetchAssemblies(client, 200)).find((a) => a.id === assemblyId);
  if (!created) return { ok: false, error: "Assembly was created but could not be read back", status: 500 };
  return { ok: true, value: created };
}

/**
 * Unassemble: the exact reversal of one completed assembly. The
 * produced batch must still hold the full produced quantity —
 * anything already sold refuses the reversal with a plain message.
 */
export async function unassemble(
  client: PoolClient,
  session: SessionClaims,
  assemblyId: string,
): Promise<Outcome<AssemblyListRow>> {
  const head = await client.query(
    `SELECT a.id, a.assembly_no, a.product_id, a.qty, a.status, a.produced_batch_id,
            COALESCE(p.name, a.product_name) AS product_name
       FROM retail_assemblies a LEFT JOIN products p ON p.id = a.product_id
      WHERE a.id = $1 FOR UPDATE`,
    [assemblyId],
  );
  if (head.rowCount === 0) return { ok: false, error: "Assembly not found", status: 404 };
  const row = head.rows[0];
  if (row.status !== "completed") {
    return { ok: false, error: `Assembly ${row.assembly_no} has already been reversed`, status: 400 };
  }
  const producedBatchId = row.produced_batch_id as string | null;
  if (!producedBatchId) {
    return { ok: false, error: `Assembly ${row.assembly_no} has no produced batch to reverse`, status: 400 };
  }
  const batch = await client.query(
    "SELECT id, qty_on_hand FROM stock_batches WHERE id = $1 FOR UPDATE",
    [producedBatchId],
  );
  if (batch.rowCount === 0) {
    return { ok: false, error: `Assembly ${row.assembly_no} has no produced batch to reverse`, status: 400 };
  }
  const onHand = Number(batch.rows[0].qty_on_hand);
  const producedQty = Number(row.qty);
  if (onHand < producedQty) {
    return {
      ok: false,
      error: `Cannot reverse ${row.assembly_no}: ${producedQty - onHand} of "${row.product_name}" from this assembly ${producedQty - onHand === 1 ? "has" : "have"} already been sold`,
      status: 400,
    };
  }
  await client.query(
    "UPDATE stock_batches SET qty_on_hand = qty_on_hand - $1::numeric, updated_at = now() WHERE id = $2",
    [producedQty, producedBatchId],
  );
  const allocs = await client.query(
    "SELECT batch_id, qty FROM retail_assembly_allocations WHERE assembly_id = $1",
    [assemblyId],
  );
  for (const a of allocs.rows) {
    await client.query(
      "UPDATE stock_batches SET qty_on_hand = qty_on_hand + $1::numeric, updated_at = now() WHERE id = $2",
      [Number(a.qty), a.batch_id as string],
    );
  }
  await client.query(
    "UPDATE retail_assemblies SET status = 'reversed', reversed_by = $1, reversed_at = now() WHERE id = $2",
    [session.userId, assemblyId],
  );
  await audit(client, session, "retail.assembly.reverse", "retail_assembly", assemblyId, {
    assembly_no: row.assembly_no as string,
    product_id: row.product_id as string,
    qty: producedQty,
  });
  const created = (await fetchAssemblies(client, 200)).find((a) => a.id === assemblyId);
  if (!created) return { ok: false, error: "Assembly was reversed but could not be read back", status: 500 };
  return { ok: true, value: created };
}

// ---------------------------------------------------------------------------
// Opening stock.
// ---------------------------------------------------------------------------

export interface OpeningStockLineInput {
  productId: string;
  qty: unknown;
  costPaisa: unknown;
  batchNo?: unknown;
  expiryDate?: unknown;
}

export interface OpeningStockListRow {
  id: string;
  reference: string;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
  line_count: number;
  total_qty: number;
  total_cost_paisa: number;
}

export async function fetchOpeningStockList(
  client: PoolClient,
  limit = 100,
): Promise<OpeningStockListRow[]> {
  const res = await client.query(
    `SELECT o.id, o.reference, o.note, o.created_at, u.full_name AS created_by_name,
            COUNT(l.id) AS line_count,
            COALESCE(SUM(l.qty), 0) AS total_qty,
            COALESCE(SUM(l.qty * l.cost_paisa), 0) AS total_cost_paisa
       FROM retail_opening_stock o
       LEFT JOIN retail_opening_stock_lines l ON l.opening_id = o.id
       LEFT JOIN users u ON u.id = o.created_by
      GROUP BY o.id, o.reference, o.note, o.created_at, u.full_name
      ORDER BY o.created_at DESC, o.reference DESC
      LIMIT $1`,
    [Math.min(Math.max(limit, 1), 200)],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    reference: r.reference as string,
    note: (r.note as string | null) ?? null,
    created_by_name: (r.created_by_name as string | null) ?? null,
    created_at: r.created_at as string,
    line_count: Number(r.line_count),
    total_qty: Number(r.total_qty),
    total_cost_paisa: Number(r.total_cost_paisa),
  }));
}

export interface CreateOpeningStockInput {
  lines: readonly OpeningStockLineInput[];
  note?: unknown;
  locationId?: unknown;
}

/**
 * Create an opening-stock entry AND apply it to stock_batches in one
 * transaction — the record is the audit trail. Batch merge follows
 * the GRN rule (same product + batch_no + expiry sums qty at the
 * WEIGHTED-AVERAGE cost; otherwise insert). (Mix4 A: it took the
 * latest cost, repricing the whole pile — 10 @ Rs 100 + 10 @
 * Rs 120 showed Rs 2,400 of stock instead of Rs 2,200.)
 */
export async function createOpeningStock(
  client: PoolClient,
  session: SessionClaims,
  input: CreateOpeningStockInput,
): Promise<Outcome<OpeningStockListRow>> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [session.tenantId]);
  if (!input.lines || input.lines.length === 0) {
    return { ok: false, error: "Add at least one product line", status: 400 };
  }
  const note =
    typeof input.note === "string" && input.note.trim() !== ""
      ? input.note.trim().slice(0, 500)
      : null;
  const location = await resolveStockLocation(client, session, input.locationId);
  if (!location.ok) return { ok: false, error: location.error, status: location.status ?? 400 };

  // Validate every line before writing anything.
  const parsed: { productId: string; qty: number; costPaisa: number; batchNo: string; expiryDate: string | null }[] = [];
  for (const line of input.lines) {
    const qty = parseQty(line.qty);
    if (qty === null) {
      return { ok: false, error: "Every line quantity must be more than 0", status: 400 };
    }
    if (
      typeof line.costPaisa !== "number" ||
      !Number.isInteger(line.costPaisa) ||
      line.costPaisa < 0
    ) {
      return { ok: false, error: "Every line cost must be 0 or more paisa", status: 400 };
    }
    const batchNo =
      typeof line.batchNo === "string" && line.batchNo.trim() !== ""
        ? line.batchNo.trim().slice(0, 60)
        : "OPENING";
    const expiry = parseExpiryDate(line.expiryDate ?? null);
    if (expiry === undefined) {
      return { ok: false, error: "Every expiry date must be YYYY-MM-DD", status: 400 };
    }
    const product = await client.query(
      "SELECT id, name, is_active FROM products WHERE id = $1",
      [line.productId],
    );
    if (product.rowCount === 0) {
      return { ok: false, error: "One of the selected products no longer exists", status: 400 };
    }
    if (product.rows[0].is_active !== true) {
      return {
        ok: false,
        error: `"${product.rows[0].name}" is inactive`,
        status: 400,
      };
    }
    parsed.push({
      productId: line.productId,
      qty,
      costPaisa: line.costPaisa,
      batchNo,
      expiryDate: expiry,
    });
  }

  const reference = await nextDocNo(client, "retail_opening_stock", "reference", "OPEN-");
  const head = await client.query(
    `INSERT INTO retail_opening_stock (tenant_id, reference, note, created_by)
     VALUES ($1,$2,$3,$4) RETURNING id`,
    [session.tenantId, reference, note, session.userId],
  );
  const openingId = head.rows[0].id as string;
  for (const line of parsed) {
    await client.query(
      `INSERT INTO retail_opening_stock_lines
         (tenant_id, opening_id, product_id, qty, cost_paisa, batch_no, expiry_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7::date)`,
      [session.tenantId, openingId, line.productId, line.qty, line.costPaisa, line.batchNo, line.expiryDate],
    );
    // GRN merge rule, within the location when branch-scoped.
    const existing = location.value
      ? await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2 AND expiry_date IS NOT DISTINCT FROM $3::date
              AND location_id = $4
            FOR UPDATE`,
          [line.productId, line.batchNo, line.expiryDate, location.value],
        )
      : await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2 AND expiry_date IS NOT DISTINCT FROM $3::date
              AND location_id IS NULL
            FOR UPDATE`,
          [line.productId, line.batchNo, line.expiryDate],
        );
    if (existing.rowCount) {
      const mergedCost = weightedAverageCostPaisa(
        Number(existing.rows[0].qty_on_hand),
        Number(existing.rows[0].cost_paisa),
        line.qty,
        line.costPaisa,
      );
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand + $1, cost_paisa = $2, updated_at = now()
          WHERE id = $3`,
        [line.qty, mergedCost, existing.rows[0].id],
      );
    } else {
      await client.query(
        `INSERT INTO stock_batches
           (tenant_id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, location_id)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7)`,
        [session.tenantId, line.productId, line.batchNo, line.expiryDate, line.qty, line.costPaisa, location.value],
      );
    }
  }
  await audit(client, session, "retail.opening_stock.create", "retail_opening_stock", openingId, {
    reference,
    lines: parsed.length,
  });
  const created = (await fetchOpeningStockList(client, 200)).find((o) => o.id === openingId);
  if (!created) return { ok: false, error: "Opening stock was created but could not be read back", status: 500 };
  return { ok: true, value: created };
}
