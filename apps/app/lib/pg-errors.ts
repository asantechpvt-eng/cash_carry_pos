import { badRequest } from "@/lib/api";

// Map common PostgreSQL constraint errors to honest 400s instead of 500s.
// A foreign key pointing at another tenant's row fails here too: under RLS
// that row does not exist as far as this session is concerned.
export function pgErrorResponse(err: unknown) {
  const code = (err as { code?: string } | null)?.code;
  if (code === "23503") return badRequest("A referenced record does not exist");
  if (code === "23505") return badRequest("A record with that name already exists");
  if (code === "23514") return badRequest("A value is outside its allowed range");
  if (code === "22P02") return badRequest("A value has the wrong format");
  return null;
}

/** Build a parameterised UPDATE SET clause from defined fields only. */
export function buildUpdate(fields: Record<string, unknown>): {
  sets: string[];
  values: unknown[];
} {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [column, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  }
  return { sets, values };
}
