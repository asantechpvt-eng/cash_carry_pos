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
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { pgErrorResponse } from "@/lib/pg-errors";

// PUT /api/staff/[userId]/section { sectionId: uuid | null } —
// assign a staff member to ONE inventory section (069, desi pack),
// or clear the assignment with null. Owner + manager (supervisor),
// following the staff-management gate. The assignment drives the
// member's My Section screen and pins their demands to that section;
// it never widens any other permission.
//
// Section Staff exception (076): that role is BOUND to its section,
// so clearing (null) is refused for a section_staff member — move
// him to another section, or change his role first. Otherwise his
// login would land on a My Section that can never load.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { userId } = await params;
  if (!isUuid(userId)) return badRequest("userId is invalid");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const sectionId = body.sectionId ?? null;
  if (sectionId !== null && !isUuid(sectionId)) {
    return badRequest("sectionId must be a section id or null");
  }
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      if (sectionId === null) {
        const target = await client.query<{ role_name: string | null }>(
          `SELECT r.name AS role_name FROM users u
             LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.id = $1`,
          [userId],
        );
        if (target.rows[0]?.role_name === "section_staff") {
          return { sectionBound: true as const };
        }
      }
      if (sectionId) {
        const sec = await client.query(
          "SELECT id, name FROM inventory_sections WHERE id = $1 AND is_active = true",
          [sectionId],
        );
        if (!sec.rows[0]) return { badSection: true as const };
      }
      const res = await client.query(
        `UPDATE users SET section_id = $2, updated_at = now()
          WHERE id = $1
          RETURNING section_id`,
        [userId, sectionId],
      );
      if (!res.rows[0]) return { missing: true as const };
      await audit(client, session, "staff.section_assign", "user", userId, {
        section_id: sectionId,
      });
      return { section_id: res.rows[0].section_id as string | null };
    });
    if ("missing" in result) return notFound("Staff member not found");
    if ("sectionBound" in result) {
      return badRequest(
        "A Section Staff member must belong to a section — pick another section, or change their role first",
      );
    }
    if ("badSection" in result) return badRequest("That section does not exist or is not active");
    return NextResponse.json({ userId, sectionId: result.section_id });
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
