// Map starting points for Pakistani cities, matched against a branch's
// free-text address; a Pakistan-level view when nothing matches.
// Client-safe (no imports). Extracted from the storefront checkout map
// (schema 022) so the Delivery Board centres its map exactly the way
// the customer's own pin map did — one heuristic, two maps.

export const CITY_CENTRES: { name: string; lat: number; lng: number }[] = [
  { name: "lahore", lat: 31.5204, lng: 74.3587 },
  { name: "karachi", lat: 24.8608, lng: 67.0011 },
  { name: "islamabad", lat: 33.7294, lng: 73.0931 },
  { name: "rawalpindi", lat: 33.5651, lng: 73.0169 },
  { name: "faisalabad", lat: 31.4504, lng: 73.135 },
  { name: "multan", lat: 30.1575, lng: 71.5249 },
  { name: "peshawar", lat: 34.0151, lng: 71.5249 },
  { name: "quetta", lat: 30.1798, lng: 66.975 },
  { name: "hyderabad", lat: 25.396, lng: 68.3578 },
  { name: "sialkot", lat: 32.4945, lng: 74.5229 },
  { name: "gujranwala", lat: 32.1877, lng: 74.1945 },
  { name: "bahawalpur", lat: 29.4, lng: 71.6833 },
  { name: "hasilpur", lat: 29.69, lng: 72.2167 },
  { name: "sargodha", lat: 32.074, lng: 72.6861 },
  { name: "sukkur", lat: 27.7244, lng: 68.8228 },
];

/** The map centre for a branch address: its city's centre at street
 *  zoom, else the whole-country view the storefront falls back to. */
export function branchCentre(address: string | null): {
  lat: number;
  lng: number;
  zoom: number;
} {
  if (address) {
    const a = address.toLowerCase();
    for (const c of CITY_CENTRES) {
      if (a.includes(c.name)) return { lat: c.lat, lng: c.lng, zoom: 12 };
    }
  }
  return { lat: 30.3753, lng: 69.3451, zoom: 6 };
}
