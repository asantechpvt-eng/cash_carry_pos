import { requireAdminSession } from "@/lib/guard";
import PromotionsApp from "./PromotionsApp";

export const dynamic = "force-dynamic";

export default async function PromotionsPage() {
  await requireAdminSession();
  return <PromotionsApp />;
}
