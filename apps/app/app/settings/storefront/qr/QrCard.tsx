"use client";

// The printable QR card itself — ONE component behind the settings
// preview, the per-card PNG download, and the print sheet, so what
// the owner approves on screen is what lands on the table.
//
// Design language (suite tokens, fixed print-safe values — a printed
// card must look identical on any printer, in either app theme):
// white stock, warm paper mat around the code, ink text, solid
// emerald accents and the brand gradient strip from the logo mark.
// Everything structural also survives "background graphics OFF":
// hairline borders carry the shapes, the table number is dark ink,
// never white-on-colour.
//
// Two densities: "portrait" is the roomy table-tent placard;
// "square" is the compact near-square card (smaller code and type,
// no floor line). Heights are natural (content-driven) so a long
// table or floor name can never overflow the card.
//
// The QR is generated locally (qrcode package) from the card's URL
// string — no QR web service is ever called, so this works offline.

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { QrCardData, QrCardTemplate } from "@/lib/qr-cards";

export function QrCard({
  restaurantName,
  card,
  template,
  onQrReady,
}: {
  restaurantName: string;
  card: QrCardData;
  template: QrCardTemplate;
  /** Fires once this card's QR image is rendered (the print sheet
   *  waits for every card before enabling Print). */
  onQrReady?: (key: string) => void;
}) {
  const [qrSrc, setQrSrc] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    let live = true;
    setQrSrc(null);
    setQrError(false);
    QRCode.toDataURL(card.url, {
      width: 720,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#101613", light: "#ffffff" },
    })
      .then((url) => {
        if (!live) return;
        setQrSrc(url);
        onQrReady?.(card.key);
      })
      .catch(() => {
        if (live) setQrError(true);
      });
    return () => {
      live = false;
    };
    // onQrReady is a stable parent callback keyed by card; re-running
    // on its identity change would loop the ready signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.url, card.key]);

  const portrait = template === "portrait";
  const initial = (restaurantName.trim()[0] ?? "A").toUpperCase();

  return (
    <div className="qr-card relative flex w-full flex-col overflow-hidden rounded-[20px] border border-[#e6e0d2] bg-white text-[#1d1a16] shadow-[0_10px_30px_rgb(94_80_58/0.14)]">
      {/* Brand strip */}
      <div
        className="h-[7px] w-full shrink-0"
        style={{
          background:
            "linear-gradient(120deg, #34d399 0%, #10b981 45%, #0d9488 100%)",
        }}
      />
      <div
        className={`flex flex-1 flex-col items-center px-[7%] text-center ${
          portrait ? "py-5" : "py-3.5"
        }`}
      >
        {/* Restaurant identity */}
        <div className="flex w-full items-center gap-2.5 text-left">
          <span
            className={`font-display flex shrink-0 items-center justify-center rounded-[10px] font-extrabold text-white ${
              portrait ? "h-9 w-9 text-[17px]" : "h-8 w-8 text-[15px]"
            }`}
            style={{
              background:
                "linear-gradient(135deg, #34d399 0%, #059669 55%, #0d9488 100%)",
            }}
          >
            {initial}
          </span>
          <span className="min-w-0">
            <span className="font-display block truncate text-[14.5px] font-bold leading-tight">
              {restaurantName}
            </span>
            <span className="block truncate text-[11px] leading-tight text-[#6e675c]">
              {card.branchName}
            </span>
          </span>
        </div>

        <h3
          className={`font-display font-extrabold tracking-tight ${
            portrait ? "mt-5 text-[27px]" : "mt-3 text-[21px]"
          }`}
        >
          Order &amp; Pay
        </h3>

        {/* The code, on its warm mat */}
        <div
          className={`rounded-[16px] border border-[#e6e0d2] bg-[#f2eee5] ${
            portrait ? "mt-3.5 w-[74%] p-3" : "mt-2.5 w-[52%] p-2"
          }`}
        >
          {qrSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrSrc}
              alt={`QR code — ${card.kind === "table" ? `order for table ${card.tableName}` : "open the online menu"}`}
              className="block h-auto w-full rounded-[6px]"
            />
          ) : (
            <div className="flex aspect-square w-full items-center justify-center rounded-[6px] bg-white px-3 text-center text-[11px] text-[#6e675c]">
              {qrError ? "QR could not be generated" : "Preparing QR…"}
            </div>
          )}
        </div>

        <p className={`${portrait ? "mt-3" : "mt-2"} text-[12.5px] font-medium text-[#6e675c]`}>
          Scan to place your order
        </p>

        {/* Table identity — the piece that makes it THIS table's card */}
        <div className="w-full pt-3.5">
          {card.kind === "table" ? (
            <>
              <p className="text-[10.5px] font-bold uppercase tracking-[0.22em] text-[#059669]">
                Table
              </p>
              <p
                className={`font-display font-extrabold leading-none tracking-tight ${
                  portrait ? "text-[40px]" : "text-[28px]"
                }`}
              >
                {card.tableName}
              </p>
              {portrait && card.floorName && (
                <p className="mt-1 text-[11.5px] text-[#6e675c]">{card.floorName}</p>
              )}
              <div className="mx-auto mt-3 h-[3px] w-12 rounded-full bg-[#059669]" />
            </>
          ) : (
            <>
              <p className="text-[10.5px] font-bold uppercase tracking-[0.22em] text-[#059669]">
                Online menu
              </p>
              <p
                className={`font-display font-bold leading-tight tracking-tight ${
                  portrait ? "text-[19px]" : "text-[16px]"
                }`}
              >
                Order from anywhere
              </p>
              <div className="mx-auto mt-2.5 h-[3px] w-12 rounded-full bg-[#059669]" />
            </>
          )}
          <p className="mt-3 text-[9.5px] font-medium uppercase tracking-[0.18em] text-[#9d9484]">
            AsanTech POS
          </p>
        </div>
      </div>
    </div>
  );
}
