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
// v3: rows classified as no-match ([]) get the Engineering tag when the title
// is SWE, so no job is ever label-less; nightly backfill re-scans older rows.
export const CATEGORIES_VERSION = 3;

export type Category = (typeof CATEGORIES)[number];

// Non-software engineering / customer-facing / physical engineering / non-SWE titles
// that must be excluded even when they contain "engineer" or "developer".
const NON_SWE_EXCLUSIONS: RegExp[] = [
  // Sales, pre-sales, solutions, customer, support, field, implementation, GTM
  /\b(sales|pre[- ]?sales|solutions?|customer(\s+success)?|support|field(\s+service|\s+applications?)?|implementation|onboarding|partner|channel|demo|gtm|revenue)\s+(engineer|engineering|developer|architect)\b/i,
  /\b(technical|application|it|desktop|production|customer)\s+support\b/i,
  // Physical / traditional / non-software hardware engineering disciplines
  /\b(mechanical|civil|chemical|electrical|electro[- ]?mechanical|industrial|manufacturing|structural|biomedical|environmental|geotechnical|mining|petroleum|nuclear|marine|naval|hvac|piping|mechatronics|commissioning)\b/i,
  /\b(process|packaging|facilities|maintenance|construction|acoustics?|thermal|materials?|pcb|analog|rf|hardware\s+validation|hardware\s+test|validation|field\s+service)\s+engineer\b/i,
];

// Positive software-engineering role patterns.
const SWE_PATTERNS: RegExp[] = [
  // Explicit software / SWE / SDE / SRE / DevOps / developer roles
  /\b(software\s+(engineer|developer|architect|dev)|swe\b|sde\b|sdet\b|sre\b|devops\b|devsecops\b|mlops\b|systems?\s+programmer|application\s+developer|web\s+developer|mobile\s+developer|game\s+developer|full[- ]?stack\s+developer|back[- ]?end\s+developer|front[- ]?end\s+developer|ios\s+developer|android\s+developer|embedded\s+developer|quant(itative)?\s+developer|software\s+engineering\s+(intern|graduate|manager|lead|director)|engineering\s+manager|tech(nical)?\s+lead)\b/i,
  // Software engineering discipline + engineer/developer
  /\b(back[- ]?end|front[- ]?end|full[- ]?stack|systems?|distributed\s+systems?|platform|infrastructure|infra|cloud|site\s+reliability|security|appsec|infosec|product\s+security|application\s+security|cybersecurity|detection|ml|ai|applied\s+ai|machine\s+learning|deep\s+learning|nlp|computer\s+vision|llm|inference|research|data|analytics|mobile|ios|android|embedded|firmware|kernel|compiler|graphics|game|gameplay|storage|database|search|product|founding|core|web|api|sdk|tooling|build|release|developer\s+experience|developer\s+productivity|qa\s+automation|test\s+automation|software\s+test|robotics\s+software|autonomy\s+software|perception\s+software|simulation\s+software|observability|reliability|runtime|networking\s+software)\s+(software\s+)?(engineer|developer)\b/i,
  // Programming language / stack + engineer/developer
  /\b(python|go|golang|rust|java|kotlin|swift|typescript|javascript|react|node\.?js|c\+\+|c#|dotnet|\.net|ruby|scala|elixir|php|sql|postgres|kubernetes|k8s|terraform|linux|cuda|pytorch)\s+(software\s+)?(engineer|developer)\b/i,
  // Seniority-scoped software engineer (physical/sales/support already excluded above)
  /\b(staff|principal|distinguished|founding|lead|senior|junior|graduate|new\s+grad|entry[- ]level|associate)\s+(software\s+)?engineer\b/i,
];

/**
 * Returns true if the job title represents a genuine software engineering role
 * (SWE, backend, frontend, full-stack, systems, infra/cloud/DevOps/SRE, ML/AI,
 * data, security, mobile, embedded/firmware, SWE manager/tech lead), and false
 * for sales/solutions/support/mechanical/electrical/recruiting/PM/design/etc.
 */
export function isSoftwareEngineeringRole(title: string): boolean {
  const t = title.trim();
  if (!t) return false;
  if (NON_SWE_EXCLUSIONS.some((re) => re.test(t))) return false;
  return SWE_PATTERNS.some((re) => re.test(t));
}

interface Rule {
  category: Category;
  pattern: RegExp;
  source: "title" | "company";
}

const RULES: Rule[] = [
  // ---- function (title) ----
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
  if (isSoftwareEngineeringRole(title)) found.add("Engineering");
  for (const rule of RULES) {
    const text = rule.source === "title" ? title : company;
    if (rule.pattern.test(text)) found.add(rule.category);
  }
  if (BIG_TECH.test(company)) found.add("Big Tech");
  return CATEGORIES.filter((c) => found.has(c));
}
