// Pure helpers of the demo catalogue seed (demo-seed.ts): no IO here, everything is unit-tested.
import { isValidIsbn13 } from "@repo/contracts";

export type Format = "PAPERBACK" | "HARDCOVER" | "POCKET";
export type Rand = () => number;

// ---------- ISBN ----------

/** ISBN-10 -> its official ISBN-13 (978 prefix + new check digit). Same edition, same identifier; null if invalid. */
export function isbn10to13(raw: string): string | null {
  const s = raw.replace(/[\s-]/g, "").toUpperCase();
  if (!/^\d{9}[\dX]$/.test(s)) return null;
  const sum10 = [...s].reduce((acc, c, i) => acc + (c === "X" ? 10 : Number(c)) * (10 - i), 0);
  if (sum10 % 11 !== 0) return null;
  const d = `978${s.slice(0, 9)}`;
  const sum = [...d].reduce((acc, c, i) => acc + Number(c) * (i % 2 ? 3 : 1), 0);
  return d + ((10 - (sum % 10)) % 10);
}

// ---------- Editions (Open Library /works/{id}/editions.json entries) ----------

export interface OlEdition {
  isbn_13?: string[];
  isbn_10?: string[];
  physical_format?: string;
  languages?: { key: string }[];
  publishers?: string[];
  number_of_pages?: number;
  covers?: number[];
}

export interface Edition {
  isbn13: string;
  format: Format;
  language: string;
  publisher?: string;
  pageCount?: number;
  coverId?: number;
}

/** MARC language codes -> ISO 639-1. The store sells French and English books only. */
const LANGS: Record<string, string> = { fre: "fr", fra: "fr", eng: "en" };

// French pocket collections are almost never tagged with a physical format on Open Library.
const POCKET_PUBLISHER = /poche|pocket|folio|j'ai lu|points|10\s*\/\s*18|press(es)? pocket/i;

export function editionFormat(physicalFormat: string | undefined, publisher: string | undefined): Format {
  const f = physicalFormat ?? "";
  if (/hard|reli[ée]|cartonn[ée]|library binding/i.test(f)) return "HARDCOVER";
  if (/mass market|pocket|poche/i.test(f) || POCKET_PUBLISHER.test(publisher ?? "")) return "POCKET";
  return "PAPERBACK"; // "Paperback", "Broché", "Softcover" or unknown
}

/** Language of an edition: exactly one known language besides "und", otherwise unknown. */
export function editionLanguage(langs: { key: string }[] | undefined): string | null {
  const codes = [...new Set((langs ?? []).map((l) => l.key.split("/").pop() ?? "").filter((c) => c && c !== "und" && c !== "mul"))];
  return codes.length === 1 ? (LANGS[codes[0]!] ?? null) : null;
}

/** First real ISBN-13 of an edition (from isbn_13, else converted from isbn_10). Never invented. */
export function editionIsbn(e: OlEdition): string | null {
  for (const raw of e.isbn_13 ?? []) {
    const s = raw.replace(/[\s-]/g, "");
    if (isValidIsbn13(s)) return s;
  }
  for (const raw of e.isbn_10 ?? []) {
    const s = isbn10to13(raw);
    if (s && isValidIsbn13(s)) return s;
  }
  return null;
}

/**
 * Up to `max` editions with distinct (format, language), a valid ISBN-13 and a French or English language.
 * One French and one English edition first when both exist (bilingual market), editions with a cover first.
 * `taken` = ISBNs already used by other books in this run (Open Library has duplicate works).
 */
export function pickEditions(entries: OlEdition[], taken: ReadonlySet<string> = new Set(), max = 3): Edition[] {
  const all: Edition[] = [];
  for (const e of entries) {
    const isbn13 = editionIsbn(e);
    const language = editionLanguage(e.languages);
    if (!isbn13 || !language || taken.has(isbn13)) continue;
    const publisher = e.publishers?.[0]?.trim() || undefined;
    all.push({
      isbn13,
      language,
      publisher,
      format: editionFormat(e.physical_format, publisher),
      pageCount: e.number_of_pages && e.number_of_pages > 0 && e.number_of_pages < 5000 ? e.number_of_pages : undefined,
      coverId: e.covers?.find((c) => c > 0),
    });
  }
  all.sort((a, b) => Number(!a.coverId) - Number(!b.coverId)); // stable: keeps Open Library order otherwise
  const out: Edition[] = [];
  const add = (e: Edition | undefined) => {
    if (!e || out.length >= max) return;
    if (out.some((o) => o.isbn13 === e.isbn13 || (o.format === e.format && o.language === e.language))) return;
    out.push(e);
  };
  add(all.find((e) => e.language === "fr"));
  add(all.find((e) => e.language === "en"));
  all.forEach(add);
  return out;
}

// ---------- Covers ----------

/** Width/height of a JPEG (first SOFn marker), null if the bytes are not a JPEG. */
export function jpegSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    const len = (buf[i + 2]! << 8) | buf[i + 3]!;
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { height: (buf[i + 5]! << 8) | buf[i + 6]!, width: (buf[i + 7]! << 8) | buf[i + 8]! };
    i += 2 + len;
  }
  return null;
}

/** Real cover: a JPEG of decent size. Rejects Open Library's 1x1 placeholder and tiny thumbnails. */
export function isUsableCover(buf: Uint8Array): boolean {
  if (buf.length < 5_000) return false;
  const s = jpegSize(buf);
  return !!s && s.width >= 180 && s.height >= 250 && s.height >= s.width * 0.9;
}

// ---------- Categories (§11.8) ----------

export const CAMEROONIAN_AUTHORS = [
  "Mongo Beti", "Ferdinand Oyono", "Calixthe Beyala", "Imbolo Mbue", "Léonora Miano", "Djaïli Amadou Amal",
  "Patrice Nganang", "Eugène Ebodé", "Max Lobe", "Gaston-Paul Effa", "Francis Bebey", "Guillaume Oyônô Mbia",
  "Werewere Liking", "Hemley Boum", "Marie-Thérèse Assiga Ahanda", "René Philombe",
];

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const CMR = CAMEROONIAN_AUTHORS.map(fold);
/** Open Library names vary ("Alain Patrice Nganang", "Beti, Mongo"): match on the folded family name + given name. */
const isCameroonian = (author: string) => {
  const a = fold(author);
  return CMR.some((n) => n.split(" ").every((part) => a.includes(part)));
};

/**
 * Sub-category rules per top-level slug: the first rule whose regex matches one of the Open Library subjects
 * (they include BISAC-style headings such as "Fiction, thrillers, general") wins.
 */
const RULES: Record<string, [sub: string, re: RegExp][]> = {
  "romans-fiction": [
    ["horreur", /horror|horreur|ghost stor|vampire/],
    ["science-fiction", /science fiction|science-fiction|dystopi|space opera/],
    ["fantasy", /fantasy|fantastique|dragons|magic|wizards/],
    ["policier-polar", /detective|mystery|crime|murder|polic|roman policier/],
    ["thriller-suspense", /thriller|suspense|espionage|spy stor/],
    ["romance", /love stories|romance|romans d'amour/],
    ["roman-historique", /historical fiction|fiction, historical|roman historique/],
    ["nouvelles", /short stories|nouvelles/],
    ["classiques", /classic|classique/],
  ],
  "litterature-africaine": [
    ["poesie", /poetry|poesie|poems/],
    ["theatre", /drama|theatre|plays/],
  ],
  jeunesse: [
    ["activites-coloriage", /coloring|colouring|coloriage|activity books|activites/],
    ["albums-0-5-ans", /picture books|board books|albums|bedtime|toddler|nursery rhymes/],
    ["young-adult", /young adult|teen|adolescen/],
    ["premieres-lectures-6-8-ans", /readers \(primary\)|early readers|beginning reader|easy reading/],
    ["romans-9-12-ans", /juvenile fiction|children's fiction|chapter books/],
  ],
  scolaire: [
    ["preparation-aux-examens", /examination|study guides|exam|test prep|baccalaur|gce/],
    ["maternelle", /alphabet|counting|nursery|maternelle|preschool/],
    ["primaire", /elementary|primary|primaire/],
    ["secondaire-anglophone", /secondary|high school|textbooks for foreign speakers|english language/],
  ],
  "universite-pro": [
    ["droit", /\blaw\b|droit|legal|jurisprudence/],
    ["medecine-sante", /medic|anatomy|physiology|nursing|pharmac|m[ée]decine/],
    ["informatique", /computer|programming|algorithm|software|informatique/],
    ["ingenierie", /engineering|ingenierie|mechanics|electronics/],
    ["economie-gestion", /economics|accounting|management|economie|finance/],
  ],
  "bd-manga-comics": [
    ["manga", /manga|japan/],
    ["romans-graphiques", /graphic novels|romans graphiques/],
    ["comics", /superhero|comic books, strips|comics \(graphic works\)|marvel|dc comics|batman|superman/],
    ["bandes-dessinees", /bandes dessinees|bande dessinee|french comic|belgian|bd/],
  ],
  "business-economie": [
    ["marketing", /marketing|advertising|sales|branding/],
    ["finance-investissement", /financ|invest|money|wealth|stock/],
    ["entrepreneuriat", /entrepreneur|small business|startup|new business/],
    ["management", /management|leadership|organizational|executive/],
  ],
  "developpement-personnel": [
    ["productivite", /productiv|time management|habits|success/],
    ["relations", /relationship|love|marriage|interpersonal|couple/],
    ["psychologie", /psycholog|mind|emotions|cognitive|happiness/],
    ["epanouissement-personnel", /self-help|self-actualization|personal growth|conduct of life|motivation/],
  ],
  "religion-spiritualite": [
    ["islam", /islam|qur|koran|muslim/],
    ["christianisme-bibles-devotions", /bible|christian|devotion|jesus|church|prayer|gospel/],
    ["spiritualite", /spiritual|meditation|buddhis|mysticism/],
  ],
  "biographies-memoires": [
    ["leaders-politique", /politic|president|statesm|heads of state|leaders|civil rights/],
    ["sport-culture", /athlet|soccer|football|basketball|boxing|tennis|musicians|singers|actors|sport/],
    ["memoires", /memoir|autobiograph|biography/],
  ],
  "histoire-societe": [
    ["philosophie", /philosoph/],
    ["histoire-de-l-afrique", /africa|afrique|cameroon|colonial/],
    ["politique", /politic|government|democracy|political science/],
    ["histoire-du-monde", /history|histoire|war|civilization/],
  ],
  "sciences-tech": [
    ["programmation", /programming|computer|software|python|javascript|algorithm/],
    ["nature-environnement", /nature|environment|ecology|climate|animals|natural history|biology|evolution/],
    ["vulgarisation-scientifique", /science|physics|cosmology|astronomy|mathematics|universe/],
  ],
  "cuisine-bien-etre": [
    ["cuisine-africaine", /african cooking|cooking, african|cuisine africaine|cooking, west african/],
    ["parentalite", /parenting|child rearing|pregnancy|parents/],
    ["sante-forme", /health|fitness|nutrition|diet|exercise|yoga|weight loss/],
    ["cuisine-du-monde", /cooking|cookbooks|cuisine|recipes/],
  ],
  "arts-loisirs-voyages": [
    ["voyages", /travel|guidebooks|voyage/],
    ["musique", /music|musique|jazz|guitar/],
    ["sports", /sports|football|soccer|athletics|fitness/],
    ["art-photographie", /\bart\b|painting|photograph|design|drawing/],
  ],
  "langues-dictionnaires": [
    ["dictionnaires", /dictionar|dictionnaire|encyclop/],
    ["francais", /french language|langue francaise|grammaire francaise|conjugaison/],
    ["anglais", /english language|grammar, english/],
    ["autres-langues", /spanish|german|arabic|chinese|swahili|portuguese|language/],
  ],
};

export const TOP_LEVEL_SLUGS = Object.keys(RULES);

/**
 * Category of a book. The query's own sub-category (`fallback`) wins when given: it was chosen for that subject or
 * author, while Open Library subject lists are long and noisy ("Les Misérables" carries fantasy and romance tags).
 * Without one, the subjects pick a sub-category of `top`, else the top level itself.
 * African literature: Cameroonian author first, then poetry/theatre, then the edition languages.
 */
export function pickCategory(top: string, subjects: string[], opts: { authors?: string[]; languages?: string[]; fallback?: string } = {}): string {
  if (top === "litterature-africaine" && opts.authors?.some(isCameroonian)) return "auteurs-camerounais";
  if (opts.fallback) return opts.fallback;
  const text = subjects.map(fold);
  for (const [sub, re] of RULES[top] ?? []) if (text.some((s) => re.test(s))) return sub;
  if (top === "litterature-africaine" && opts.languages?.length) {
    if (opts.languages.includes("fr")) return "romans-africains-francophones";
    if (opts.languages.includes("en")) return "romans-africains-anglophones";
  }
  return top;
}

// ---------- Prices & stock ----------

const RANGES: Record<Format, [number, number]> = { POCKET: [2_500, 5_000], PAPERBACK: [4_000, 12_000], HARDCOVER: [9_000, 25_000] };
const TOP_RANGES: Record<string, [number, number]> = { scolaire: [2_000, 8_000], "universite-pro": [10_000, 35_000] };

/** Realistic FCFA price: integer, within the category/format range, a multiple of 100 (of 500 from 10 000). */
export function generatePrice(top: string, format: Format, rand: Rand): number {
  const [min, max] = TOP_RANGES[top] ?? RANGES[format];
  const raw = min + rand() * (max - min);
  const step = raw >= 10_000 ? 500 : 100;
  return Math.min(max, Math.max(min, Math.round(raw / step) * step));
}

/** ~5 % out of stock, ~10 % low (1..threshold), the rest comfortably stocked. */
export function generateStock(rand: Rand, threshold = 5): number {
  const r = rand();
  if (r < 0.05) return 0;
  if (r < 0.15) return 1 + Math.floor(rand() * threshold);
  return threshold + 1 + Math.floor(rand() * 45);
}

// ---------- Descriptions ----------

/** Open Library description (string or {value}) without its trailing link lists and markdown links. */
export function cleanDescription(d: unknown): string {
  const raw = typeof d === "string" ? d : typeof d === "object" && d && "value" in d && typeof d.value === "string" ? d.value : "";
  return raw
    .split(/\n-{3,}|\n\*\*Contains|\n\[\d+\]:/)[0]!
    .replace(/\[([^\]]+)\]\[\d+\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\r/g, "")
    .trim()
    .slice(0, 4_000);
}
