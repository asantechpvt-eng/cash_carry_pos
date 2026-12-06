// DB access for the retail FBR store-and-forward queue (067) —
// BUILT BUT INACTIVE. See lib/retail-fbr.ts for the honesty rule:
// FBR_TRANSMISSION_ACTIVE is hard-off in this build (no credentials,
// no endpoint), so enqueueRetailFbrInvoice is a guaranteed no-op
// today: it creates NO row, assigns NO invoice number, and returns
// null. It exists so the sale path's call site, the sequence
// assignment and the payload snapshot are real, reviewed code that a
// future credentialled build activates by flipping the constant —
// not machinery invented under activation pressure.
import type { PoolClient } from "pg";
import {
  buildFbrInvoiceNo,
  buildFbrQueuePayload,
  fbrQueueingActive,
  type FbrInvoiceSale,
} from "@/lib/retail-fbr";

/**
 * Queue one completed sale for FBR submission — ONLY when the
 * machinery is active. Returns the assigned invoice number, or null
 * when inactive (always, in this build).
 */
export async function enqueueRetailFbrInvoice(
  client: PoolClient,
  tenantId: string,
  sale: FbrInvoiceSale,
  settings: { fbr_enabled: boolean; fbr_invoice_prefix: string | null },
): Promise<string | null> {
  if (!fbrQueueingActive(settings)) return null;
  // --- Everything below is unreachable in this build. It is kept
  // complete so the activation diff is the constant alone. ---
  const seqRes = await client.query(
    `INSERT INTO retail_fbr_invoice_seq (tenant_id, next_seq)
     VALUES ($1, 2)
     ON CONFLICT (tenant_id) DO UPDATE
       SET next_seq = retail_fbr_invoice_seq.next_seq + 1, updated_at = now()
     RETURNING next_seq - 1 AS assigned`,
    [tenantId],
  );
  const assigned = Number(seqRes.rows[0]?.assigned ?? 1);
  const invoiceNo = buildFbrInvoiceNo(settings.fbr_invoice_prefix, assigned);
  await client.query(
    `INSERT INTO retail_fbr_queue (tenant_id, sale_id, invoice_no, payload, status)
     VALUES ($1, $2, $3, $4, 'pending')
     ON CONFLICT (tenant_id, sale_id) DO NOTHING`,
    [tenantId, sale.id, invoiceNo, JSON.stringify(buildFbrQueuePayload(sale, invoiceNo))],
  );
  return invoiceNo;
}
