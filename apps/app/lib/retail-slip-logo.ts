// Alkareem slip logo (owner Dec 15, 2026: logo print at the top
// of the slip instead of the shop name; white space cropped.
// Owner Dec 15 01:29: logo chota karo thora + side space dekho —
// 384 -> 272 dots wide (-29%), centred with balanced side
// margins on 80mm paper, slip shorter). Source photo AK cart icon ONLY (owner Dec 15: sirf AK icon,
// poora naam wala logo nahi), cropped to the icon,
// thresholded pure black/white for thermal printing.
//   - Browser/QZ HTML: 272x191 B/W PNG data URI (below),
//     displayed 160px wide centred.
//   - Direct AsanPrint: ESC/POS GS v 0 raster, 272 dots wide
//     with a 152-dot left pad so it centres on 80mm paper
//     (576 dots; (576-272)/2 = 152 each side), sent as
//     logo_raster_base64; the agent prints it before the slip
//     text. Older agents ignore the field.
// Smooth print (owner Dec 20, 2026: puranay software se slip
// ek dafa nikalti hai, hamaray se atak atak kar): round 1
// shrank the raster to GS v 0 m=3, 1,925 bytes — still
// stuttered on 1.1.112. m=3 makes clone firmware scale every
// row double width AND double height. Round 2: ink cropped
// (no pad bytes), half-width pool, m=1 (double width only,
// native height rows), ESC a centre + reset. Printed logo
// same size/position (~226x139 dots), data 2,099 bytes.

export const ALKAREEM_SLIP_LOGO_PNG_DATA_URI =
  "data:image/png;base64," +
  "iVBORw0KGgoAAAANSUhEUgAAARAAAAC/AQAAAAAeTL43AAAEOklEQVR4nO2YPZLjRgyFv6ZkS1UOxHCzYeBjbJV0FF/EHm7ZB/FR" +
  "6Bv4CB042JB2xJqiCAf9B3RT2sSBAyERu/kIPDygf2ac8C3rvol4QV6QF+T/Cbk751wefXEuvBVlHuA9DhbAiYgYL7/rwdccQ3sB" +
  "4BoHI3ASEdGQzUBIEB0oQHwYCMC5zmilxvdN0gDMCj/UkIXdgYbMDfAWaFXKhSziQBrptHnANYF84QnTLpfG4kvFZQRi6ZS4D7kU" +
  "cY0X1MwG8PbUy9Ywyr6BMec1PM1ogSSu4pIKfRURmcu7R17mXS6mXTxJ/z0uHoL+XQNZauyRmm4Kf7H6a7qKodF/h0sO2DcQX2aD" +
  "/sOulzMh+RWyuAoy7QVrvfyIKvIYf227fCa0nSe3X12jGyFhrwIUiOih5lV5GdVz0r9wWbOr98Drsssl7YUCRca6AGNFxEBWNdL6" +
  "N15ugDf608EfYQfWmi8pZoRMSPog5DlXnkUI+XngJB64GP1j0inIOY68ZtkhwAdpA+qBkPaxQKAs5wBYlUeAsE28hw3oTRbgYPSX" +
  "jnIAJbU2o3/MiGv6WQG3xilTxsA1CtqpZ6J0inFX+KpAIp63xHoDTnN6EXo6dNMldpRswGVGiRu4qHI7oJ/NXJfmV0rTeZS4ETyW" +
  "ThhhmAzb7G8pgxto/QPx6SQzcBCRKeb/JpV0K3OO7wRK5ybfZcxApzZ3w8Xn+MdCSEP0h5/WmJmB9GV99QwL6BYx66gHYJotF+KW" +
  "mxNdDjIR8t9b9gPAZ25o/aOXpbmjXFovJQE+wCzfZ7u3gejI/Am2N+MmdrVUVNPtHHz/hC/rQB18cdH6+pvkxdcvxgbS2FRBnC5+" +
  "7TZ5mR95exJoriGj7k3g0aXN2NpAmnN8ayBqU6pNL0BjUkPqXQclbw70QyqsjxNTBRlKyzSkzAlkzNeQYmnXmCtI410plbw8+UdB" +
  "G+hIkGmtIGck9uURwrIsCUhcjr/E8WmLEJoVkHaLc8O+KwSUncGcsNHiTO+Av6BUIEMmavONl1v4GexsGXT4QUX8G0oFCv6Tdjai" +
  "KpC2g4uk8QSXibLdxWwdiy6TafYcyHbmQKlA3us287qnFD97Md2wankT5Nas2JZLEJ0Y5AhZ8FS/gbtTATvIFejUp5ksm4Msb9OY" +
  "X/XBaSB5PuozkgVMkO8TZOMIohs8QfIpJoXSVnEZm4eaCz+ZqbHHXmkgt0sSTFUgQ042gJZXWgOuG6Qb19O/Pr0NVJmqwB5kBK/k" +
  "LZDfSibWStf9DHD/SOMbqQIZsjECq4S3s6qAWgETsGT9e0x7VTZYUupG5oGkaGyVccfLnJ9KBfYC9fmFfwQBVnVTelqjEDdDznEt" +
  "31IyU2L9wMsWUg/ypiZZeU83pgWc5EunuPyvg06A+3cb3I+4jfsR3KYDuV8BDnk9cRhjBdyTUyba86RfkBfkBfmPIP8CHBbLubyr" +
  "AekAAAAASUVORK5CYII=";

export const ALKAREEM_SLIP_LOGO_RASTER_BASE64 =
  
  "G2EBHXYwAB4AiQAAAAAAAAAAAAAAA//////AAAAAAAAAAAA/////AAAAAAAAAAAAAAAAD//////AAAAAAAAAAAP/////AAAAAAAA" +
  "AAAAAAAAP//////AAAAAAAAAAA//////AAAAAAAAAAAAAAAA///////wAAAAAAAAAD/////8AAAAAAAAAAAAAAAA///////wAAAA" +
  "AAAAAP/////8AAAAAAAAAAAAAAAD///////wAAAAAAAAAP/////8AAAAAAAAAAAAAAAD///////wAAAAAAAAA//////wAAAAAAAA" +
  "AAAAAAAD///////8AAAAAAAAA//////wAAAAAAAAAAAAAAAP///////8AAAAAAAAD//////wAAAAAAAAAAAAAAAP///////8AAAA" +
  "AAAAD//////AAAAAAAAAAAAAAAAP///////8AAAAAAAAD//////AAAAAAAAAAAAAAAAP///////8AAAAAAAAP/////8AAAAAAAAA" +
  "AAAAAAA/////////AAAAAAAAP/////8AAAAAAAAAAAAAAAA/////////AAAAAAAAP/////8AAAAAAAAAAAAAAAA/////////AAAA" +
  "AAAA//////wAAAAAAAAAAAAAAAA/////////AAAAAAAA//////wAAAAAAAAAAAAAAAD/////////wAAAAAAA//////AAAAAAAAAA" +
  "AAAAAAD/////////wAAAAAAD//////AAAAAAAAAAAAAAAAD/////////wAAAAAAD//////AAAAAAAAAAAAAAAAD/////////wAAA" +
  "AAAP/////8AAAAAAAAAAAAAAAAP/////////8AAAAAAP/////8AAAAAAAAAAAAAAAAP/////////8AAAAAAP/////8AAAAAAAAAA" +
  "AAAAAAP/////////8AAAAAA//////wAAAAAAAAAAAAAAAAP/////////8AAAAAA//////wAAAAAAAAAAAAAAAA//////////8AAA" +
  "AAA//////AAAAAAAAAAAAAAAAA///////////AAAAAD//////AAAAAAAAAAAAAAAAA///////////AAAAAD//////AAAAAAAAAAA" +
  "AAAAAA///////////AAAAAD/////8AAAAAAAAAAAAAAAAD///////////AAAAAP/////8AAAAAAAAAAAAAAAAD/////z/////wAA" +
  "AAP/////wAAAAAAAAAAAAAAAAD/////z/////wAAAA//////wAAAAAAAAAAAAAAAAD/////z/////wAAAA//////wAAAAAAAAAAA" +
  "AAAAAP/////z/////wAAAA//////AAAAAAAAAAAAAAAAAP/////D/////8AAAD//////AAAAAAAAAAAAAAAAAP/////A/////8AA" +
  "AD//////AAAAAAAAAAAAAAAAAP/////A/////8AAAD/////8AAAAAAAAAAAAAAAAA//////A/////8AAAP/////8AAAAAAAAAAAA" +
  "AAAAA/////8A/////8AAAP/////wAAAAAAAAAAAAAAAAA/////8AP/////AAAP/////wAAAAAAAAAAAAAAAAA/////8AP/////AA" +
  "A//////wAAAAAAAAAAAAAAAAA/////8AP/////AAA//////AAAAAAAA///8AAAAAD/////8AP/////AAD//////AAAAAAAA////w" +
  "AAAAD/////wAP/////wAD//////AAAAAAAD////8AAAAD/////wAD/////wAD/////8AAAAAAAD////8AAAAD/////wAD/////wA" +
  "P/////8AAAAAAAD/////AAAAP/////wAD/////wAP/////wAAAAAAAD/////wAAAP/////AAD/////8AP/////wAAAAAAAD/////" +
  "wAAAP/////AAA/////8A//////wAAAAAAAD/////wAAAP/////AAA/////8A//////AAAAAAAAD/////8AAA//////AAA/////8D" +
  "//////AAAAAAAAD/////8AAA/////8AAA/////8D/////8AAAAAAAAA/////8AAA/////8AAAP////8D/////8AAAAAAAAAAAA//" +
  "8AAA/////8AAAP////wP/////8AAAAAAAAAAAAP//AAD/////8AAAP////wP/////wAAAAAAAAAAAAD//AAD/////8AAAP////AP" +
  "/////wAAAAAAAAAAAAD//AAD/////wAAAP////A//////AAAAAAAAAAAAAA//AAD/////wAAAD////A//////AAAAAAAAAAAAAA/" +
  "/AAP/////wAAAD///8A//////AAAAAAAAAAAAAA//AAP/////wAAAD///8D/////8AAAAAAAAAAAAAA//wAP/////AAAAD///wD/" +
  "////8AAAAAAAAAAAAAAP/wAP/////AAAAA///wP/////8AAAAAAAAAAAAAAP/wA//////AAAAA///AP/////wAAAAAAAAAAAAAAP" +
  "/wA//////AAAAA//8AP/////wAAAAAAAAAAAAAAP/wA//////AAAAA//8A//////AAAAAAAAAAAAAAAP/wA/////8AAAAA//wA//" +
  "////AAAAAAAAAAAAAAAP/8D/////8AAAAAP/AD//////AAAAAAAAAAAAAAAP/8D/////8AAAAAPwAP/////8AAAAAAAAAAAAAAAD" +
  "/8AAAAAAAAAAAAAAAP/////8AAAAAAAAAAAAAAAD/8AAAAAAAAAAAAAAA//////8AAAAAAAAAAAAAAAD/8AAAAAAAAAAAAAAD///" +
  "///8AAAAAAAAAAAAAAAD/8AAAAAAAAAAAAAAP///////AAAAAAAAAAAAAAAD//AAAAAAAAAAAAAA////////AAAAAAAAAAAAAAAD" +
  "//AAAAAAAAAAAAAP////////wAAAAAAAAAAAAAAA//A/////////////////////wAAAAAAAAAAAAAAA//A/////////////////" +
  "////wAAAAAAAAAAAAAAA//A/////////////////////8AAAAAAAAAAAAAAA//A/////////////////////8AAAAAAAAAAAAAAA" +
  "//w/////////////////////8AAAAAAAAAAAAAAA//w//////////////////////AAAAAAAAAAAAAAAP/wP////////////////" +
  "/////AAAAAAAAAAAAAAAP/wP/////////////////////wAAAAAAAAAAAAAAP/wP/////////////////////wAAAAAAAAAAAAAA" +
  "P/wP/////////////////////wAAAAAAAAAAAAAAP/wP/////////////////////8AAAAAAAAAAAAAAP/8P////////////////" +
  "/////8AAAAAAAAAAAAAAP/8DAAAAAAAAAAAP//////////AAAAAAAAAAAAAAD/8AAAAAAAAAAAAP//////////AAAAAAAAAAAAAA" +
  "D/8AAAAAAAAAAAAP//////////AAAAAAAAAAAAAAD/8AAAAAAAAAAAAD//////////wAAAAAAAAAAAAAD/8AAAAAAAAAAAAD////" +
  "//////wAAAAAAAAAAAAAD//AAAAAAAAAAAAD//////////wAAAAAAAAAAAAAD//AAAAAAAAAAAAD//////////8AAAAAAAAAAAAA" +
  "A//A//////////8D////z/////8AAAAAAAAAAAAAA//A//////////wA///////////AAAAAAAAAAAAAA//A//////////wA////" +
  "///////AAAAAAAAAAAAAA//A//////////wA////8//////AAAAAAAAAAAAAA//AP/////////AA////8//////wAAAAAAAAAAAA" +
  "A//wP/////////AA////8//////wAAAAAAAAAAAAA//wP/////////AA////8P/////wAAAAAAAAAAAAAP/wD/////////AAP///" +
  "/P/////8AAAAAAAAAAAAAP/wA////////8AAP////D/////8AAAAAAAAAAAAAP/8AP///////8AAP////D//////AAAAAAAAAAAA" +
  "AP/8AAAAAAAAAAAAP////D//////AAAAAAAAAAAAAP//AAAAAAAAAAAAP////A//////AAAAAAAAAAAAAD//AAAAAAAAAAAAD///" +
  "/A//////wAAAAAAAAAAAAD//wAAAAAAAAAAAD////wP/////wAAAAAAAAAAAAD//8AAAAAAAAAAAD////wP/////wAAAAAAAAAAA" +
  "AD///wAAAAAAAAAAD////wP/////8AAAAAAAAAAAAA///////////8AAD////wD/////8AAAAAAAAAAAAA////////////AAD///" +
  "/wD//////AAAAAAAAAAAAA////////////wAA////wD//////AAAAAAAAAAAAAP///////////8AA////wA//////AAAAAAAAAAA" +
  "AAD///////////8AA////8A//////wAAAAAAAAAAAAD////////////AA////8AP/////wAAAAAAAAAAAAA////////////AA///" +
  "/8AP/////wAAAAAAAAAAAAAP///////////AAP///8AP/////8AAAAAAAAAAAAAD///////////wAP///8AD/////8AAAAAAAAAA" +
  "AAAAP//////////wAP///8AD//////AAAAAAAAAAAAAAAAAAAAAAAAAAAP////AA//////AAAAAAAAAAAAAAAAAAAAAAAAAAAP//" +
  "//AA//////AAAAAAAAAAAAAAAAAAAAAAAAAAAP////AA//////wAAAAAAAAAAAAAAAAAAAAAAAAAAD////AAP/////wAAAAAAAAA" +
  "AAAAPwAAAAAA/AAAAD////AAP/////wAAAAAAAAAAAAA/8AAAAAD/wAAAD////AAP/////8AAAAAAAAAAAAD/8AAAAAD/8AAAD//" +
  "//wAD/////8AAAAAAAAAAAAD//AAAAAP/8AAAD////wAD//////AAAAAAAAAAAAD//AAAAAP/8AAAA////wAA//////AAAAAAAAA" +
  "AAAP//AAAAAP//AAAA////wAA//////AAAAAAAAAAAAP//AAAAAP//AAAA////wAA//////wAAAAAAAAAAAP//AAAAAP//AAAA//" +
  "//wAAP/////wAAAAAAAAAAAP//AAAAAP//AAAA////8AAP/////wAAAAAAAAAAAP//AAAAAP//AAAA////8AAP/////8AAAAAAAA" +
  "AAAD//AAAAAP/8AAAAP///8AAD/////8AAAAAAAAAAAD//AAAAAP/8AAAAP///8AAA//////AAAAAAAAAAAD/8AAAAAD/8AAAAP/" +
  "//8AAA//////AAAAAAAAAAAA/8AAAAAD/wAAAAP///8AAAP/////AAAAAAAAAAAAPwAAAAAA/AAAAAP///8AAAA/////wAAbYQA=" ;

export function isAlkareemShopName(name: string | null | undefined): boolean {
  return /al[- ]?kareem/i.test(name ?? "");
}

/** The logo raster at the Printer-settings size (owner Dec 22).
 *  Printed size is unchanged (small 168x96, normal 240x137 dots,
 *  centred; large double width). Smooth feed (owner Dec 23:
 *  slip atak atak kar nikalti hai): the stored raster is dense
 *  (44% ink, 4,124 bytes, 137 rows) — on a cheap POS-80 the
 *  whole job (logo + text) overruns the printer buffer and the
 *  paper stops while data trickles in. Small/normal now send a
 *  half-resolution bitmap (2x2 OR-pool, strokes preserved) with
 *  GS v 0 m=3, so the printer scales it back to the SAME
 *  printed size from ~1/4 the bytes and half the rows
 *  (normal 4,124 -> ~1,046 bytes). The logo prints very slightly
 *  less sharp; size, position and design are unchanged. */
export function alkareemLogoRasterBase64(
  size: "small" | "normal" | "large" = "normal",
): string {
  try {
    const bin = atob(ALKAREEM_SLIP_LOGO_RASTER_BASE64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    // Header: ESC a 1 | GS v 0 m xL xH yL yH | bitmap rows.
    if (bytes.length < 11 || bytes[3] !== 0x1d || bytes[4] !== 0x76) {
      return ALKAREEM_SLIP_LOGO_RASTER_BASE64;
    }
    const xBytes = bytes[7] | (bytes[8] << 8);
    const yDots = bytes[9] | (bytes[10] << 8);
    if (size === "large") {
      bytes[6] = 1; // GS v 0 m=1: double width, native height
      return btoa(String.fromCharCode(...bytes));
    }
    const scale = size === "small" ? 0.7 : 1;
    const fullXBytes = Math.max(1, Math.round(xBytes * scale));
    const fullY = Math.max(1, Math.round(yDots * scale));
    const bit = (x: number, y: number): number => {
      const byte = bytes[11 + y * xBytes + (x >> 3)] ?? 0;
      return (byte >> (7 - (x & 7))) & 1;
    };
    // Half-resolution pool: one sent dot covers a 2x2 block of
    // the printed logo (OR, so thin strokes survive), GS v 0
    // m=3 scales it back double width + double height.
    const outXBytes = Math.max(1, Math.ceil(fullXBytes / 2));
    const outY = Math.max(1, Math.ceil(fullY / 2));
    const out = new Uint8Array(11 + outXBytes * outY);
    out.set(bytes.slice(0, 11));
    out[6] = 3;
    out[7] = outXBytes & 0xff;
    out[8] = (outXBytes >> 8) & 0xff;
    out[9] = outY & 0xff;
    out[10] = (outY >> 8) & 0xff;
    for (let y = 0; y < outY; y++) {
      for (let x = 0; x < outXBytes * 8; x++) {
        let ink = 0;
        for (let dy = 0; dy < 2 && !ink; dy++) {
          for (let dx = 0; dx < 2 && !ink; dx++) {
            const px = x * 2 + dx;
            const py = y * 2 + dy;
            if (px >= fullXBytes * 8 || py >= fullY) continue;
            const srcX = Math.min(xBytes * 8 - 1, Math.floor(px / scale));
            const srcY = Math.min(yDots - 1, Math.floor(py / scale));
            ink = bit(srcX, srcY);
          }
        }
        if (ink) out[11 + y * outXBytes + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
    let text = "";
    for (const b of out) text += String.fromCharCode(b);
    return btoa(text);
  } catch {
    return ALKAREEM_SLIP_LOGO_RASTER_BASE64;
  }
}
