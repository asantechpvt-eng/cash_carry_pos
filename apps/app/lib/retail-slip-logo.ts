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
  "G2EBHXYwAQ8AiwAAAAAAAAAAAAAAAAAAAAAAAAAAAB//+AAAAAB//wAAAAAAAD//+AAAAAH//wAAAAAAAH//+AAAAAP//wAAAAAA" +
  "AP///AAAAAf//gAAAAAAAP///AAAAA///gAAAAAAAf///AAAAA///gAAAAAAAf///AAAAB///AAAAAAAAf///gAAAB///AAAAAAA" +
  "A////gAAAD///AAAAAAAA////gAAAD//+AAAAAAAA////gAAAD//+AAAAAAAA////gAAAH//8AAAAAAAB////wAAAH//8AAAAAAA" +
  "B////wAAAH//8AAAAAAAB////wAAAP//4AAAAAAAB////wAAAP//4AAAAAAAD////4AAAP//wAAAAAAAD////4AAAf//wAAAAAAA" +
  "D////4AAAf//wAAAAAAAD////4AAA///gAAAAAAAH////8AAA///gAAAAAAAH////8AAA///gAAAAAAAH////8AAB///AAAAAAAA" +
  "H////8AAB///AAAAAAAAP////8AAB//+AAAAAAAAP////+AAD//+AAAAAAAAP////+AAD//+AAAAAAAAP////+AAD//8AAAAAAAA" +
  "f////+AAH//8AAAAAAAAf//f//AAH//4AAAAAAAAf//f//AAP//4AAAAAAAAf//f//AAP//4AAAAAAAA///f//AAP//wAAAAAAAA" +
  "//+f//gAf//wAAAAAAAA//+P//gAf//wAAAAAAAA//+P//gAf//gAAAAAAAB//+P//gA///gAAAAAAAB//8P//gA///AAAAAAAAB" +
  "//8H//wA///AAAAAAAAB//8H//wB///AAAAAAAAB//8H//wB//+AAAB/8AAD//8H//wD//+AAAB//AAD//4H//4D//+AAAD//gAD" +
  "//4D//4D//8AAAD//gAD//4D//4H//8AAAD//wAH//4D//4H//4AAAD//4AH//wD//8H//4AAAD//4AH//wB//8P//4AAAD//4AH" +
  "//wB//8P//wAAAD//8AP//wB//8f//wAAAD//8AP//gB//8f//gAAAB//8AP//gA//8f//gAAAAAP8AP//gA//4///gAAAAAH+Af" +
  "//gA//4///AAAAAAD+Af//gA//w///AAAAAAD+Af//AA//x//+AAAAAAB+Af//AAf/x//+AAAAAAB+A///AAf/h//+AAAAAAB+A/" +
  "//AAf/j//8AAAAAAB/A//+AAf/D//8AAAAAAA/A//+AAP/H//8AAAAAAA/B//+AAP+H//4AAAAAAA/B//+AAP8H//4AAAAAAA/B/" +
  "/+AAP8P//wAAAAAAA/B//8AAP4P//wAAAAAAA/j//8AAHwf//wAAAAAAA/j//8AAHA///gAAAAAAAfgAAAAAAA///gAAAAAAAfgA" +
  "AAAAAB///gAAAAAAAfgAAAAAAD///gAAAAAAAfgAAAAAAH///wAAAAAAAfwAAAAAAP///wAAAAAAAfwAAAAAA////4AAAAAAAPx/" +
  "/////////4AAAAAAAPx//////////4AAAAAAAPx//////////8AAAAAAAPx//////////8AAAAAAAP5//////////8AAAAAAAP5/" +
  "/////////+AAAAAAAH4//////////+AAAAAAAH4///////////AAAAAAAH4///////////AAAAAAAH4///////////AAAAAAAH4/" +
  "//////////gAAAAAAH8///////////gAAAAAAH8QAAAAA/////wAAAAAAD8AAAAAA/////wAAAAAAD8AAAAAA/////wAAAAAAD8A" +
  "AAAAAf////4AAAAAAD8AAAAAAf////4AAAAAAD+AAAAAAf////4AAAAAAD+AAAAAAf////8AAAAAAB+P////8f/7//8AAAAAAB+P" +
  "////4P////+AAAAAAB+P////4P////+AAAAAAB+P////4P/9//+AAAAAAB+H////wP/9///AAAAAAB/H////wP/9///AAAAAAB/H" +
  "////wP/8///AAAAAAA/D////wH/+///gAAAAAA/B////gH/+f//gAAAAAA/g////gH/+f//wAAAAAA/gAAAAAH/+f//wAAAAAA/w" +
  "AAAAAH/+P//wAAAAAAfwAAAAAD/+P//4AAAAAAf4AAAAAD//H//4AAAAAAf8AAAAAD//H//4AAAAAAf/AAAAAD//H//8AAAAAAP/" +
  "////gD//D//8AAAAAAP/////wD//D//+AAAAAAP/////4B//D//+AAAAAAH/////8B//B//+AAAAAAD/////8B//h///AAAAAAD/" +
  "////+B//g///AAAAAAB/////+B//g///AAAAAAA/////+A//g///gAAAAAAf/////A//gf//gAAAAAAH/////A//gf//wAAAAAAA" +
  "AAAAAA//wP//wAAAAAAAAAAAAA//wP//wAAAAAAAAAAAAA//wP//4AAAAAAAAAAAAAf/wH//4AAAAAAHAAAOAAf/wH//4AAAAAAP" +
  "gAAfAAf/wH//8AAAAAAfgAAfgAf/4D//8AAAAAAfwAA/gAf/4D//+AAAAAAfwAA/gAP/4B//+AAAAAA/wAA/wAP/4B//+AAAAAA/" +
  "wAA/wAP/4B///AAAAAA/wAA/wAP/4A///AAAAAA/wAA/wAP/8A///AAAAAA/wAA/wAP/8A///gAAAAAfwAA/gAH/8Af//gAAAAAf" +
  "wAA/gAH/8AP//wAAAAAfgAAfgAH/8AP//wAAAAAPgAAfAAH/8AH//wAAAAAHAAAOAAH/8AB//4AAAAAAAAAAAAAAAAAAAAAbYQA=";

export function isAlkareemShopName(name: string | null | undefined): boolean {
  return /al[- ]?kareem/i.test(name ?? "");
}
