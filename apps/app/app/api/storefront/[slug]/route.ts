import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  getPublicDeliveryFeePaisa,
  getPublicMenu,
  getStorefrontBranchAddress,
  getStorefrontSettings,
  resolveStorefrontSlug,
} from "@/lib/storefront";
import { featureEnabledWithClient } from "@/lib/features";

// GET /api/storefront/[slug] — the PUBLIC storefront payload: public
// settings texts + the published menu at database prices. No session.
// Unknown slug and disabled storefront are the same 404 — the surface
// does not confirm which slugs exist.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const tenant = await resolveStorefrontSlug(slug);
  if (!tenant) {
    return NextResponse.json(
      { error: "Storefront not found", code: "STOREFRONT_NOT_FOUND" },
      { status: 404 },
    );
  }
  const payload = await withTenant(tenant.tenant_id, async (client) => {
    // Platform feature control (013): when the Online Store feature is
    // switched off for this tenant, the public surface goes dark with
    // the same 404 as a disabled storefront — it does not confirm why.
    if (!(await featureEnabledWithClient(client, tenant.tenant_id, "online_store"))) {
      return null;
    }
    const settings = await getStorefrontSettings(client, tenant.tenant_id);
    if (!settings.enabled) return null;
    const menu = await getPublicMenu(client);
    const deliveryFeePaisa = await getPublicDeliveryFeePaisa(client);
    const branchAddress = await getStorefrontBranchAddress(client, settings);
    return {
      restaurant: { name: tenant.tenant_name, slug },
      settings: {
        accepting_orders: settings.accepting_orders,
        headline: settings.headline,
        welcome_text: settings.welcome_text,
        announcement: settings.announcement,
        banner_color: settings.banner_color,
        min_order_paisa: settings.min_order_paisa,
        delivery_fee_paisa: deliveryFeePaisa,
        branch_address: branchAddress,
      },
      menu,
    };
  });
  if (!payload) {
    return NextResponse.json(
      { error: "Storefront not found", code: "STOREFRONT_NOT_FOUND" },
      { status: 404 },
    );
  }
  return NextResponse.json(payload);
}
