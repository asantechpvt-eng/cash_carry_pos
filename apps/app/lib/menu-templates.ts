// Starter menu templates for the first-run setup wizard.
//
// These are DATA in the repo, never tenant data: a new restaurant whose
// menu is still empty can apply one template and start selling in a
// minute, then rename/reprice/delete everything from the Menu screens —
// the applied rows are ordinary categories/items/variants/addons,
// indistinguishable from CSV-imported ones.
//
// Prices are whole RUPEES (Lahore-market levels) and convert to integer
// paisa in exactly one place (lib/onboarding.ts → applyMenuTemplate).
// Variants carry ABSOLUTE prices, matching the CSV importer and the
// Cheezenes menu (a Small pizza has its own full price, not a delta).
// name_ur is deliberately left blank on every item — Urdu names are the
// restaurant's own to add (schema 018).

export interface MenuTemplateVariant {
  name: string;
  /** Absolute price in whole rupees. */
  price: number;
}

export interface MenuTemplateItem {
  name: string;
  /** Base price in whole rupees. */
  price: number;
  description?: string;
  variants?: MenuTemplateVariant[];
  /** Attach the template's addon group to this item. */
  addons?: boolean;
}

export interface MenuTemplateCategory {
  name: string;
  items: MenuTemplateItem[];
}

export interface MenuTemplateAddon {
  name: string;
  /** Price in whole rupees. */
  price: number;
}

export interface MenuTemplate {
  key: string;
  name: string;
  blurb: string;
  addonGroup?: { name: string; addons: MenuTemplateAddon[] };
  categories: MenuTemplateCategory[];
}

export const MENU_TEMPLATES: MenuTemplate[] = [
  {
    key: "fast-food",
    name: "Fast Food",
    blurb: "Burgers, wraps, fries and drinks — a ready fast-food counter.",
    addonGroup: {
      name: "Extras",
      addons: [
        { name: "Extra Cheese", price: 60 },
        { name: "Extra Patty", price: 180 },
        { name: "Extra Sauce", price: 40 },
        { name: "Jalapenos", price: 50 },
      ],
    },
    categories: [
      {
        name: "Burgers",
        items: [
          { name: "Zinger Burger", price: 380, addons: true },
          { name: "Beef Smash Burger", price: 450, addons: true },
          { name: "Chicken Cheese Burger", price: 420, addons: true },
          { name: "Double Decker Burger", price: 650, addons: true },
        ],
      },
      {
        name: "Wraps & Rolls",
        items: [
          { name: "Chicken Mayo Wrap", price: 320 },
          { name: "Zinger Wrap", price: 350, addons: true },
          { name: "Chicken Paratha Roll", price: 280 },
          { name: "Malai Boti Roll", price: 380 },
        ],
      },
      {
        name: "Fries & Sides",
        items: [
          {
            name: "Masala Fries",
            price: 180,
            variants: [
              { name: "Regular", price: 180 },
              { name: "Large", price: 250 },
            ],
          },
          { name: "Loaded Fries", price: 350 },
          { name: "Chicken Wings (6 pc)", price: 340 },
          { name: "Nuggets (6 pc)", price: 300 },
          { name: "Chicken Strips (4 pc)", price: 360 },
        ],
      },
      {
        name: "Drinks",
        items: [
          { name: "Mint Margarita", price: 180 },
          { name: "Soft Drink", price: 80 },
          { name: "Iced Tea", price: 150 },
          { name: "Fresh Lime Soda", price: 150 },
          { name: "Mineral Water", price: 60 },
        ],
      },
    ],
  },
  {
    key: "pizza",
    name: "Pizza Place",
    blurb: "Pizzas in three sizes with extras, plus sides and drinks.",
    addonGroup: {
      name: "Extras",
      addons: [
        { name: "Extra Cheese", price: 120 },
        { name: "Extra Chicken", price: 200 },
        { name: "Extra Mushrooms", price: 100 },
        { name: "Extra Olives", price: 90 },
      ],
    },
    categories: [
      {
        name: "Pizza",
        items: [
          {
            name: "Chicken Tikka Pizza",
            price: 750,
            addons: true,
            variants: [
              { name: "Small", price: 450 },
              { name: "Medium", price: 750 },
              { name: "Large", price: 1150 },
            ],
          },
          {
            name: "Chicken Fajita Pizza",
            price: 799,
            addons: true,
            variants: [
              { name: "Small", price: 480 },
              { name: "Medium", price: 799 },
              { name: "Large", price: 1249 },
            ],
          },
          {
            name: "Cheese Lovers Pizza",
            price: 699,
            addons: true,
            variants: [
              { name: "Small", price: 399 },
              { name: "Medium", price: 699 },
              { name: "Large", price: 1099 },
            ],
          },
          {
            name: "Veggie Supreme Pizza",
            price: 720,
            addons: true,
            variants: [
              { name: "Small", price: 420 },
              { name: "Medium", price: 720 },
              { name: "Large", price: 1120 },
            ],
          },
          {
            name: "Chicken Supreme Pizza",
            price: 850,
            addons: true,
            variants: [
              { name: "Small", price: 520 },
              { name: "Medium", price: 850 },
              { name: "Large", price: 1350 },
            ],
          },
        ],
      },
      {
        name: "Sides",
        items: [
          { name: "Garlic Bread (4 pc)", price: 250 },
          { name: "Cheesy Garlic Bread", price: 320 },
          { name: "Chicken Wings (6 pc)", price: 340 },
          { name: "Potato Wedges", price: 220 },
          { name: "Chicken Strips (4 pc)", price: 360 },
        ],
      },
      {
        name: "Drinks",
        items: [
          { name: "Mint Margarita", price: 180 },
          { name: "Soft Drink", price: 80 },
          { name: "Fresh Lime Soda", price: 150 },
          { name: "Mineral Water", price: 60 },
        ],
      },
    ],
  },
  {
    key: "desi-bbq",
    name: "Desi & BBQ",
    blurb: "Karahi, BBQ, kebabs and fresh breads — a desi kitchen menu.",
    categories: [
      {
        name: "Karahi",
        items: [
          {
            name: "Chicken Karahi",
            price: 950,
            variants: [
              { name: "Half", price: 950 },
              { name: "Full", price: 1800 },
            ],
          },
          {
            name: "Chicken White Karahi",
            price: 1050,
            variants: [
              { name: "Half", price: 1050 },
              { name: "Full", price: 1950 },
            ],
          },
          {
            name: "Mutton Karahi",
            price: 1850,
            variants: [
              { name: "Half", price: 1850 },
              { name: "Full", price: 3400 },
            ],
          },
        ],
      },
      {
        name: "BBQ",
        items: [
          { name: "Chicken Tikka (Leg)", price: 320 },
          { name: "Chicken Malai Boti", price: 480 },
          { name: "Seekh Kebab Chicken (4 pc)", price: 450 },
          { name: "Seekh Kebab Beef (4 pc)", price: 550 },
          { name: "Chicken Chargha (Full)", price: 1450 },
          { name: "BBQ Platter (Serves 3–4)", price: 2450 },
        ],
      },
      {
        name: "Breads & Sides",
        items: [
          { name: "Roghni Naan", price: 80 },
          { name: "Garlic Naan", price: 100 },
          { name: "Tandoori Roti", price: 40 },
          { name: "Mint Raita", price: 80 },
        ],
      },
      {
        name: "Drinks",
        items: [
          { name: "Mint Margarita", price: 180 },
          { name: "Sweet Lassi", price: 150 },
          { name: "Soft Drink", price: 80 },
        ],
      },
    ],
  },
  {
    key: "cafe",
    name: "Café",
    blurb: "Chai, coffee, breakfast and light bites for a café counter.",
    categories: [
      {
        name: "Tea & Coffee",
        items: [
          { name: "Doodh Patti Chai", price: 120 },
          { name: "Elaichi Chai", price: 150 },
          { name: "Cappuccino", price: 350 },
          { name: "Cafe Latte", price: 380 },
          { name: "Hot Chocolate", price: 320 },
        ],
      },
      {
        name: "Breakfast",
        items: [
          { name: "Halwa Puri Set", price: 350 },
          { name: "Anda Paratha", price: 220 },
          { name: "Cheese Omelette", price: 280 },
        ],
      },
      {
        name: "Sandwiches & Snacks",
        items: [
          { name: "Club Sandwich", price: 450 },
          { name: "Grilled Chicken Sandwich", price: 420 },
        ],
      },
      {
        name: "Desserts",
        items: [
          { name: "Gulab Jamun (4 pc)", price: 200 },
          { name: "Chocolate Brownie", price: 300 },
        ],
      },
    ],
  },
];

export function getMenuTemplate(key: string): MenuTemplate | null {
  return MENU_TEMPLATES.find((t) => t.key === key) ?? null;
}

export interface MenuTemplateSummary {
  key: string;
  name: string;
  blurb: string;
  itemCount: number;
  categoryCount: number;
  variantCount: number;
  addonGroupName: string | null;
  addonCount: number;
  /** First few item names across the template, for card previews. */
  sampleItems: string[];
}

export function summarizeTemplate(t: MenuTemplate): MenuTemplateSummary {
  let itemCount = 0;
  let variantCount = 0;
  const sampleItems: string[] = [];
  for (const cat of t.categories) {
    for (const item of cat.items) {
      itemCount++;
      variantCount += item.variants?.length ?? 0;
      if (sampleItems.length < 5) sampleItems.push(item.name);
    }
  }
  return {
    key: t.key,
    name: t.name,
    blurb: t.blurb,
    itemCount,
    categoryCount: t.categories.length,
    variantCount,
    addonGroupName: t.addonGroup?.name ?? null,
    addonCount: t.addonGroup?.addons.length ?? 0,
    sampleItems,
  };
}

export const MENU_TEMPLATE_SUMMARIES: MenuTemplateSummary[] =
  MENU_TEMPLATES.map(summarizeTemplate);
