import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import LoginClient from "./LoginClient";
import { getTenantBrandingByHostname } from "@/lib/tenant-branding";

// Server wrapper for the login page (owner photo, Dec 24, 2026:
// cashcarry live par pehli dafa purana generic ASAN wala login page
// aa raha tha, AK branding wala nahi).
//
// Asal wajah: branding pehle sirf client par, mount ke baad wale
// useEffect mein resolve hoti thi — server-rendered pehla frame
// hamesha generic ASAN page tha, aur JS bundle load honay tak wahi
// dikhta tha (slow pehli load par wahi ruk bhi jata tha). Ab
// hostname branding yahin server par Host header se resolve karke
// client ko seed ki jati hai, taake pehla frame hi dukaan ki apni
// branding wala ho — purana generic page kabhi na aaye. Hostname
// hi pre-auth tenant signal hai (root layout ka generateMetadata
// bhi yahi mechanism use karta hai).
async function hostBranding() {
  const h = await headers();
  const host = h.get("host") ?? h.get("x-forwarded-host");
  return getTenantBrandingByHostname(host);
}

export async function generateMetadata(): Promise<Metadata> {
  const branding = await hostBranding();
  return branding
    ? {
        title: branding.displayName,
        icons: { icon: [{ url: branding.iconSrc, type: "image/png" }] },
      }
    : {};
}

export default async function LoginPage() {
  const initialBranding = await hostBranding();
  const cookieStore = await cookies();
  const serverTab = cookieStore.get("cc_server_tab")?.value === "1";
  return <LoginClient initialBranding={initialBranding} serverTab={serverTab} />;
}
