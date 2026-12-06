// Per-card PNG download: redraws the QrCard design on a <canvas> at
// print resolution (900px wide) — deliberately a hand-mirror of
// QrCard.tsx's layout rather than an HTML snapshot: Tailwind v4
// styles live in external stylesheets that an SVG <foreignObject>
// snapshot cannot read, so drawn primitives are the reliable route.
// The QR itself comes from the same `qrcode` package and the same
// URL string the on-screen card encodes.

import QRCode from "qrcode";
import type { QrCardData, QrCardTemplate } from "@/lib/qr-cards";

const INK = "#1d1a16";
const MUTED = "#6e675c";
const FAINT = "#9d9484";
const EMERALD = "#059669";
const LINE = "#e6e0d2";
const MAT = "#f2eee5";

function rr(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function brandGradient(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, "#34d399");
  g.addColorStop(0.55, "#059669");
  g.addColorStop(1, "#0d9488");
  return g;
}

/** Centred text with manual letter-spacing (canvas has none). */
function spacedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  y: number,
  spacing: number,
): void {
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
  let x = cx - total / 2;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = "left";
  chars.forEach((c, i) => {
    ctx.fillText(c, x, y);
    x += widths[i] + spacing;
  });
  ctx.textAlign = prevAlign;
}

function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  weight: number,
  startPx: number,
  family: string,
): { font: string; text: string } {
  let px = startPx;
  const set = () => {
    ctx.font = `${weight} ${px}px ${family}`;
  };
  set();
  while (px > 10 && ctx.measureText(text).width > maxWidth) {
    px -= 1;
    set();
  }
  let out = text;
  if (ctx.measureText(out).width > maxWidth) {
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
      out = out.slice(0, -1);
    }
    out = `${out}…`;
  }
  return { font: ctx.font, text: out };
}

export async function renderQrCardPng(input: {
  restaurantName: string;
  card: QrCardData;
  template: QrCardTemplate;
}): Promise<Blob> {
  const { restaurantName, card, template } = input;
  const portrait = template === "portrait";

  // Layout in design units — the on-screen card is ~300 units wide;
  // the canvas scales everything by k for a 900px-wide PNG.
  const W = 300;
  const padX = 21;
  const contentW = W - padX * 2;
  const M = {
    topPad: portrait ? 20 : 14,
    headerH: portrait ? 36 : 32,
    headlineMt: portrait ? 20 : 12,
    headlinePx: portrait ? 27 : 21,
    matMt: portrait ? 14 : 10,
    matW: contentW * (portrait ? 0.74 : 0.52),
    matPad: portrait ? 12 : 8,
    scanMt: portrait ? 12 : 8,
    blockPt: 14,
    namePx: portrait ? 40 : 28,
    genericPx: portrait ? 19 : 16,
    barMt: portrait ? 12 : 10,
    footerMt: 12,
    bottomPad: portrait ? 20 : 14,
  };
  const qrSide = M.matW - M.matPad * 2;
  const matH = qrSide + M.matPad * 2;
  const headlineH = M.headlinePx * 1.15;
  const labelH = 13;
  const nameH = card.kind === "table" ? M.namePx * 1.02 : M.genericPx * 1.25;
  const floorH = portrait && card.kind === "table" && card.floorName ? 19 : 0;
  const contentH =
    7 + M.topPad + M.headerH + M.headlineMt + headlineH + M.matMt + matH +
    M.scanMt + 16 + M.blockPt + labelH + nameH + floorH + M.barMt + 3 +
    M.footerMt + 12 + M.bottomPad;
  const H = Math.ceil(contentH);

  const k = 3; // 300 units → 900 px
  const canvas = document.createElement("canvas");
  canvas.width = W * k;
  canvas.height = H * k;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser");
  ctx.scale(k, k);
  const hair = 1.5 / k;

  try {
    await Promise.all([
      document.fonts.load("800 40px Manrope"),
      document.fonts.load("700 20px Manrope"),
      document.fonts.load("500 13px Inter"),
      document.fonts.load("600 13px Inter"),
    ]);
    await document.fonts.ready;
  } catch {
    // Fall back to system fonts — the card still renders and scans.
  }

  // Stock + hairline frame + brand strip
  ctx.fillStyle = "#ffffff";
  rr(ctx, 0, 0, W, H, 20);
  ctx.fill();
  ctx.save();
  rr(ctx, 0, 0, W, H, 20);
  ctx.clip();
  const strip = ctx.createLinearGradient(0, 0, W, 0);
  strip.addColorStop(0, "#34d399");
  strip.addColorStop(0.45, "#10b981");
  strip.addColorStop(1, "#0d9488");
  ctx.fillStyle = strip;
  ctx.fillRect(0, 0, W, 7);
  ctx.restore();
  ctx.strokeStyle = LINE;
  ctx.lineWidth = hair;
  rr(ctx, hair / 2, hair / 2, W - hair, H - hair, 20);
  ctx.stroke();

  const cx = W / 2;
  let y = 7 + M.topPad;

  // Header: monogram + names (left aligned)
  const mono = M.headerH;
  ctx.fillStyle = brandGradient(ctx, padX, y, mono, mono);
  rr(ctx, padX, y, mono, mono, 10);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 ${portrait ? 17 : 15}px Manrope, Inter, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText((restaurantName.trim()[0] ?? "A").toUpperCase(), padX + mono / 2, y + mono / 2 + 1);
  const nameX = padX + mono + 10;
  const nameMax = W - padX - nameX;
  const nameFit = fitFont(ctx, restaurantName, nameMax, 700, 14.5, "Manrope, Inter, sans-serif");
  ctx.fillStyle = INK;
  ctx.font = nameFit.font;
  ctx.textAlign = "left";
  ctx.fillText(nameFit.text, nameX, y + mono / 2 - 7);
  const branchFit = fitFont(ctx, card.branchName, nameMax, 500, 11, "Inter, sans-serif");
  ctx.fillStyle = MUTED;
  ctx.font = branchFit.font;
  ctx.fillText(branchFit.text, nameX, y + mono / 2 + 9);
  y += M.headerH;

  // Headline
  y += M.headlineMt;
  ctx.fillStyle = INK;
  ctx.font = `800 ${M.headlinePx}px Manrope, Inter, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText("Order & Pay", cx, y + headlineH / 2);
  y += headlineH;

  // QR on its mat
  y += M.matMt;
  const matX = cx - M.matW / 2;
  ctx.fillStyle = MAT;
  rr(ctx, matX, y, M.matW, matH, 16);
  ctx.fill();
  ctx.strokeStyle = LINE;
  ctx.lineWidth = hair;
  rr(ctx, matX, y, M.matW, matH, 16);
  ctx.stroke();
  const qrCanvas = document.createElement("canvas");
  await QRCode.toCanvas(qrCanvas, card.url, {
    width: 720,
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: "#101613", light: "#ffffff" },
  });
  ctx.fillStyle = "#ffffff";
  rr(ctx, matX + M.matPad, y + M.matPad, qrSide, qrSide, 6);
  ctx.fill();
  ctx.drawImage(qrCanvas, matX + M.matPad, y + M.matPad, qrSide, qrSide);
  y += matH;

  // Scan line
  y += M.scanMt;
  ctx.fillStyle = MUTED;
  ctx.font = "500 12.5px Inter, sans-serif";
  ctx.fillText("Scan to place your order", cx, y + 8);
  y += 16;

  // Identity block
  y += M.blockPt;
  ctx.fillStyle = EMERALD;
  ctx.font = "700 10.5px Inter, sans-serif";
  spacedText(ctx, card.kind === "table" ? "TABLE" : "ONLINE MENU", cx, y + 6, 2.3);
  y += labelH;
  if (card.kind === "table") {
    ctx.fillStyle = INK;
    ctx.font = `800 ${M.namePx}px Manrope, Inter, sans-serif`;
    ctx.fillText(card.tableName ?? "", cx, y + nameH / 2);
    y += nameH;
    if (floorH > 0) {
      ctx.fillStyle = MUTED;
      ctx.font = "500 11.5px Inter, sans-serif";
      ctx.fillText(card.floorName ?? "", cx, y + 10);
      y += floorH;
    }
  } else {
    ctx.fillStyle = INK;
    ctx.font = `700 ${M.genericPx}px Manrope, Inter, sans-serif`;
    ctx.fillText("Order from anywhere", cx, y + nameH / 2);
    y += nameH;
  }
  y += M.barMt;
  ctx.fillStyle = EMERALD;
  rr(ctx, cx - 24, y, 48, 3, 1.5);
  ctx.fill();
  y += 3;

  y += M.footerMt;
  ctx.fillStyle = FAINT;
  ctx.font = "600 9.5px Inter, sans-serif";
  spacedText(ctx, "ASANTECH POS", cx, y + 5, 1.7);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))),
      "image/png",
    );
  });
}

export function qrCardPngFilename(card: QrCardData): string {
  const clean = (s: string) =>
    s.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "card";
  return card.kind === "table"
    ? `table-qr-${clean(card.tableName ?? "table")}.png`
    : `menu-qr-${clean(card.branchName)}.png`;
}

export async function downloadQrCardPng(input: {
  restaurantName: string;
  card: QrCardData;
  template: QrCardTemplate;
}): Promise<void> {
  const blob = await renderQrCardPng(input);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = qrCardPngFilename(input.card);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
