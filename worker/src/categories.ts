// Multi-label job categories. A job can carry several labels at once
// (e.g. "ML Engineer, Payments" -> AI + Payments + Engineering).
// Function labels come from the title; domain labels from title OR company;
// Big Tech comes from a fixed company list.

export const CATEGORIES = [
  "Engineering",
  "Product",
  "Data",
  "New grad",
  "Payments",
  "AI",
  "Infra",
  "Defense",
  "Health",
  "Trading",
  "Big Tech",
  "Gaming",
] as const;

// Bump whenever CATEGORIES/RULES/BIG_TECH change: the backfill re-classifies
// rows whose categories_version is lower. '[]' means "classified, no match".
export const CATEGORIES_VERSION = 1;

export type Category = (typeof CATEGORIES)[number];

interface Rule {
  category: Category;
  pattern: RegExp;
  source: "title" | "company";
}

const RULES: Rule[] = [
  // ---- function (title) ----
  { category: "Engineering", source: "title", pattern: /\b(engineer|engineering|developer|software|backend|frontend|full[- ]?stack|sre|devops|platform|mobile|ios|android|embedded|firmware)\b/i },
  { category: "Product", source: "title", pattern: /\b(product|program manager|project manager|pm\b|ux|design(er)?|research)\b/i },
  { category: "Data", source: "title", pattern: /\b(data|analytics|analyst|bi\b|sql|warehouse|insights)\b/i },
  { category: "New grad", source: "title", pattern: /\b(new grad|graduate|grad\b|entry[- ]level|early career|intern(ship)?|apprentice|trainee|working student)\b/i },

  // ---- domain (title or company) ----
  { category: "Payments", source: "title", pattern: /\b(payments?|billing|checkout|fintech|lending|ledger)\b/i },
  { category: "AI", source: "title", pattern: /\b(ai\b|artificial intelligence|machine learning|\bml\b|deep learning|llm|generative|neural|computer vision|nlp)\b/i },
  { category: "Infra", source: "title", pattern: /\b(infrastructure|cloud|kubernetes|terraform|network|storage|compute|hardware|chip|silicon|semiconductor|gpu)\b/i },
  { category: "Defense", source: "title", pattern: /\b(defen[cs]e|military|aerospace|satellite|autonomy|national security|drone)\b/i },
  { category: "Health", source: "title", pattern: /\b(health|medical|clinic|patient|bio|pharma|genom|diagnos)\b/i },
  { category: "Trading", source: "title", pattern: /\b(trading|trader|quant|market|exchange|hft|derivativ)\b/i },
  { category: "Gaming", source: "title", pattern: /\b(game|gaming|gameplay|unreal|unity 3d|esports)\b/i },

  { category: "Payments", source: "company", pattern: /\b(stripe|paypal|adyen|klarna|revolut|wise|checkout\.com|monzo|nubank|mollie)\b/i },
  { category: "Defense", source: "company", pattern: /\b(anduril|palantir|helsing|shield ai|general dynamics|lockheed|rtx\b|bae systems|leidos|northrop)\b/i },
  { category: "Health", source: "company", pattern: /\b(23andme|tempus|doctolib|klarity|bayer|roche|novartis|pfizer)\b/i },
  { category: "Trading", source: "company", pattern: /\b(jane street|hudson river trading|imc\b|optiver|jump trading|drw\b|citadel|two sigma|sig\b|hrt\b|xtx)\b/i },
  { category: "Gaming", source: "company", pattern: /\b(riot games|epic games|unity\b|supercell|king\b|ubisoft|electronic arts|ea\b|valve|nintendo|blizzard)\b/i },
  { category: "Infra", source: "company", pattern: /\b(cloudflare|aws\b|digitalocean|hetzner|vultr|nvidia|arm\b|barefoot|bytemark)\b/i },
];

const BIG_TECH = /\b(google|alphabet|microsoft|apple|amazon|meta|netflix|adobe|salesforce|oracle|ibm\b|sap\b|intel|nvidia|tesla|spotify|airbnb|uber|lyft|linkedin)\b/i;

export function classifyCategories(title: string, company: string): Category[] {
  const found = new Set<Category>();
  for (const rule of RULES) {
    const text = rule.source === "title" ? title : company;
    if (rule.pattern.test(text)) found.add(rule.category);
  }
  if (BIG_TECH.test(company)) found.add("Big Tech");
  return CATEGORIES.filter((c) => found.has(c));
}
