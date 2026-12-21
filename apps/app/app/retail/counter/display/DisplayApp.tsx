"use client";

// Customer display (Wave 2 g7) — a clean full-screen view for a
// second monitor on the SAME till device. The counter publishes the
// bill state over BroadcastChannel("asantech-retail-customer-
// display") on every change; this page only listens. It works on a
// second screen of the same device — it is not a network display.

import { useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { demoShopName, isDemoMode } from "@/lib/demo-mode";

interface DisplayLine {
  name: string;
  unitName: string | null;
  qty: number;
  lineTotalPaisa: number;
  free?: boolean;
}
interface DisplayState {
  state: "bill" | "completed";
  shopName: string;
  customerName: string | null;
  lines: DisplayLine[];
  subtotalPaisa: number;
  discountPaisa: number;
  schemeSavingsPaisa: number;
  totalPaisa: number;
}

export default function DisplayApp() {
  const [bill, setBill] = useState<DisplayState | null>(null);
  const [thanked, setThanked] = useState(false);

  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel("asantech-retail-customer-display");
      channel.onmessage = (event: MessageEvent) => {
        const data = event.data as DisplayState;
        if (!data || typeof data !== "object") return;
        if (data.state === "completed") {
          setBill(data);
          setThanked(true);
          setTimeout(() => setThanked(false), 6000);
        } else {
          setBill(data);
          setThanked(false);
        }
      };
    } catch {
      /* BroadcastChannel unavailable in this browser */
    }
    return () => channel?.close();
  }, []);

  const idle = !bill || bill.lines.length === 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#0b1220] px-8 py-8 text-white">
      <header className="flex items-baseline justify-between gap-4">
        <h1 className="text-3xl font-extrabold tracking-tight">
          {bill?.shopName ?? demoShopName("AsanTech Retail POS")}
        </h1>
        {bill?.customerName && (
          <p className="text-lg text-white/70">Welcome, {bill.customerName}</p>
        )}
      </header>

      {thanked ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <p className="text-5xl font-extrabold">Thank you!</p>
          <p className="mt-4 text-2xl text-white/70">
            Your total was {formatPaisa(bill?.totalPaisa ?? 0)}
          </p>
        </div>
      ) : idle ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <p className="text-4xl font-bold text-white/85">Welcome</p>
          <p className="mt-3 text-xl text-white/55">
            Your bill will appear here as items are added.
          </p>
        </div>
      ) : (
        <div className="mx-auto mt-8 w-full max-w-3xl flex-1">
          <ul className="divide-y divide-white/10">
            {bill.lines.map((line, i) => (
              <li key={i} className="flex items-baseline justify-between gap-4 py-3">
                <span className="min-w-0">
                  <span className="block truncate text-2xl font-semibold">{line.name}</span>
                  <span className="text-base text-white/55">
                    {line.qty}
                    {line.unitName ? ` × ${line.unitName}` : ""}
                  </span>
                </span>
                <span className="text-2xl font-bold">
                  {line.free ? "FREE" : formatPaisa(line.lineTotalPaisa)}
                </span>
              </li>
            ))}
          </ul>
          <dl className="mt-8 space-y-3 border-t border-white/15 pt-6 text-xl">
            <div className="flex justify-between text-white/70">
              <dt>Subtotal</dt>
              <dd className="font-semibold text-white">{formatPaisa(bill.subtotalPaisa)}</dd>
            </div>
            {bill.discountPaisa > 0 && (
              <div className="flex justify-between text-emerald-300">
                <dt>Savings</dt>
                <dd className="font-semibold">−{formatPaisa(bill.discountPaisa)}</dd>
              </div>
            )}
            <div className="flex justify-between text-3xl font-extrabold">
              <dt>Total</dt>
              <dd>{formatPaisa(bill.totalPaisa)}</dd>
            </div>
          </dl>
        </div>
      )}

      <footer className="mt-8 text-center text-sm text-white/40">
        Customer display — runs on a second screen of this device. Open the
        counter on this device and this page updates as the bill changes.
      </footer>
    </div>
  );
}
