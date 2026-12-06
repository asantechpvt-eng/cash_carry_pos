import type { PoolClient } from "pg";

/** Unset is_default on all of the tenant's other tax profiles. */
export async function clearOtherDefaults(client: PoolClient, exceptId?: string) {
  if (exceptId) {
    await client.query(
      "UPDATE tax_profiles SET is_default = false WHERE is_default AND id <> $1",
      [exceptId],
    );
  } else {
    await client.query(
      "UPDATE tax_profiles SET is_default = false WHERE is_default",
    );
  }
}
