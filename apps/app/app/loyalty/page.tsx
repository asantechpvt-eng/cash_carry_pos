import { requireRestaurantSuitePage } from "@/lib/guard";
import LoyaltyApp from "./LoyaltyApp";

export const dynamic = "force-dynamic";

export default async function LoyaltyPage() {
  await requireRestaurantSuitePage();
  return <LoyaltyApp />;
}
