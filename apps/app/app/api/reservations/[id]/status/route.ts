import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { fetchReservation, type ReservationStatus } from "@/lib/reservations";

type Ctx = { params: Promise<{ id: string }> };

const ROLES = ["owner", "supervisor", "cashier", "waiter"] as const;

// POST /api/reservations/:id/status — { action: "confirm" | "cancel" | "no_show" }
// The lifecycle: booked → confirmed → seated (seat has its own route —
// it also resolves the table and the order hand-off), with cancelled
// and no_show as terminal exits from booked/confirmed. Anything else
// is a loud 409, never a silent no-op: the book must always read true.
const TRANSITIONS: Record<
  string,
  { from: readonly ReservationStatus[]; to: ReservationStatus; verb: string }
> = {
  confirm: { from: ["booked"], to: "confirmed", verb: "confirm" },
  cancel: { from: ["booked", "confirmed"], to: "cancelled", verb: "cancel" },
  no_show: { from: ["booked", "confirmed"], to: "no_show", verb: "mark as no-show" },
};

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "reservations");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, ROLES);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid reservation id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const action = typeof body.action === "string" ? body.action : "";
  const transition = TRANSITIONS[action];
  if (!transition) {
    return badRequest('action must be one of: "confirm", "cancel", "no_show" (use the seat action to seat guests)');
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const current = await fetchReservation(client, id);
    if (!current) {
      return { kind: "error" as const, status: 404, message: "Reservation not found" };
    }
    if (!transition.from.includes(current.status)) {
      return {
        kind: "error" as const,
        status: 409,
        message: `Cannot ${transition.verb} a booking that is ${current.status.replace("_", " ")}`,
      };
    }
    await client.query(
      "UPDATE reservations SET status = $2, updated_at = now() WHERE id = $1",
      [id, transition.to],
    );
    await audit(client, session, `reservation.${action}`, "reservation", id, {
      from: current.status,
      to: transition.to,
    });
    const row = await fetchReservation(client, id);
    return { kind: "ok" as const, row };
  });

  if (result.kind === "error") return error(result.status, result.message);
  return NextResponse.json({ reservation: result.row });
}
