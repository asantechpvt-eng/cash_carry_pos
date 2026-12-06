import { withTenant } from "@asantech/db";
import { resolveStorefrontSlug } from "@/lib/storefront";
import { featureEnabledWithClient } from "@/lib/features";
import { getStorefrontSettings } from "@/lib/storefront";
import FeedbackForm from "@/app/components/FeedbackForm";

// /feedback/[tenantSlug] — the PUBLIC feedback page (schema 030):
// the link behind the QR the restaurant prints for its counter.
// No login; the slug is the only tenant identifier and resolves
// exactly like the storefront's (active tenants only — see
// lib/storefront.ts). When the platform has switched the Feedback
// feature off for the tenant, this page answers with the same warm
// dead end as an unknown slug — it does not confirm why. Feedback
// submitted here is NEVER shown publicly; it lands only on the
// restaurant's own Feedback dashboard.
export const dynamic = "force-dynamic";

function NotAvailable() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col items-center justify-center p-6 text-center">
      <h1 className="text-2xl font-bold">This page isn&apos;t available</h1>
      <p className="mt-2 text-muted">
        The restaurant isn&apos;t collecting feedback here right now. Thank
        you for stopping by!
      </p>
    </main>
  );
}

export default async function FeedbackPage({
  params,
}: {
  params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const tenant = await resolveStorefrontSlug(slug);
  if (!tenant) return <NotAvailable />;
  const data = await withTenant(tenant.tenant_id, async (client) => {
    if (
      !(await featureEnabledWithClient(client, tenant.tenant_id, "feedback"))
    ) {
      return null;
    }
    // The storefront's banner colour doubles as the brand band here
    // (readable whether or not online ordering itself is enabled).
    const settings = await getStorefrontSettings(client, tenant.tenant_id);
    return { bannerColor: settings.banner_color };
  });
  if (!data) return <NotAvailable />;
  return (
    <main className="min-h-screen bg-app">
      <header
        style={{ backgroundColor: data.bannerColor }}
        className="text-white"
      >
        <div className="mx-auto w-full max-w-xl p-6 text-center">
          <h1 className="text-2xl font-bold">{tenant.tenant_name}</h1>
          <p className="mt-1 text-sm opacity-85">
            How was your visit? Your feedback goes straight to the
            restaurant — it is never posted publicly.
          </p>
        </div>
      </header>
      <div className="mx-auto w-full max-w-xl p-6">
        <div className="rounded-2xl border border-line bg-panel p-5 shadow-lg sm:p-6">
          <FeedbackForm slug={slug} source="link" showInvoiceField />
        </div>
        <p className="mt-4 text-center text-xs text-faint">
          Powered by AsanTech POS
        </p>
      </div>
    </main>
  );
}
