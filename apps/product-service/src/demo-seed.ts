// Demo catalogue seed (plan Phase 2, §11.9): ~300 real books from Open Library, covers copied once into our S3
// (public/products/demo/<isbn13>.jpg, never hot-linked), category tile photos from Unsplash (public/categories/).
// Prices and stock are generated. Every book carries attributes.demo = true so `--purge` can remove it before launch.
//
// Run:   pnpm --filter product-service seed:demo            (idempotent: works already seeded are skipped, ISBNs never reused)
// Purge: pnpm --filter product-service seed:demo -- --purge  (demo books, their movements, covers and tile photos)
//
// Open Library is called at ~1 request/second with a descriptive User-Agent. Every response is cached on disk
// (os.tmpdir()/bookstore-demo-seed) so an interrupted run resumes without calling Open Library again.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaClient, type PrismaClient } from "@repo/database";
import { createStorage, type Storage } from "@repo/storage";
import { nextSlug, slugify } from "./common";
import {
  cleanDescription,
  generatePrice,
  generateStock,
  isUsableCover,
  type OlEdition,
  pickCategory,
  pickEditions,
} from "./demo-seed-lib";

const UA = "bookstore-demo-seed/1.0 (one-off demo catalogue loader; ~1 req/s)";
const CACHE = join(tmpdir(), "bookstore-demo-seed");
const DEMO_REF = "demo-seed";
const DEMO_COVER_PREFIX = "public/products/demo/";
const TARGET = 20; // books per top-level category (African literature: 26)

// [top-level slug, Open Library search query, sub-category when the subjects say nothing more precise]
type Query = [top: string, q: string, fallback?: string];
const QUERIES: Query[] = [
  ["romans-fiction", 'author:"Victor Hugo"', "classiques"],
  ["romans-fiction", 'author:"Albert Camus"', "classiques"],
  ["romans-fiction", 'author:"Jane Austen"', "classiques"],
  ["romans-fiction", 'author:"Guillaume Musso"', "litterature-generale"],
  ["romans-fiction", 'author:"Agatha Christie"', "policier-polar"],
  ["romans-fiction", 'subject:thriller', "thriller-suspense"],
  ["romans-fiction", 'subject:fantasy', "fantasy"],
  ["romans-fiction", 'subject:"science fiction"', "science-fiction"],
  ["romans-fiction", 'subject:"love stories"', "romance"],
  ["romans-fiction", 'author:"Stephen King"', "horreur"],
  ["romans-fiction", 'subject:"historical fiction"', "roman-historique"],
  ["romans-fiction", 'subject:"short stories"', "nouvelles"],

  ["litterature-africaine", 'author:"Mongo Beti"'],
  ["litterature-africaine", 'author:"Ferdinand Oyono"'],
  ["litterature-africaine", 'author:"Calixthe Beyala"'],
  ["litterature-africaine", 'author:"Imbolo Mbue"'],
  ["litterature-africaine", 'author:"Léonora Miano"'],
  ["litterature-africaine", 'author:"Djaïli Amadou Amal"'],
  ["litterature-africaine", 'author:"Patrice Nganang"'],
  ["litterature-africaine", 'author:"Chinua Achebe"', "romans-africains-anglophones"],
  ["litterature-africaine", 'author:"Chimamanda Ngozi Adichie"', "romans-africains-anglophones"],
  ["litterature-africaine", 'author:"Ngugi wa Thiong\'o"', "romans-africains-anglophones"],
  ["litterature-africaine", 'author:"Mariama Bâ"', "romans-africains-francophones"],
  ["litterature-africaine", 'author:"Ahmadou Kourouma"', "romans-africains-francophones"],
  ["litterature-africaine", 'author:"Camara Laye"', "romans-africains-francophones"],
  ["litterature-africaine", 'author:"Alain Mabanckou"', "romans-africains-francophones"],
  ["litterature-africaine", 'author:"Cheikh Hamidou Kane"', "romans-africains-francophones"],
  ["litterature-africaine", 'author:"Yaa Gyasi"', "romans-africains-anglophones"],
  ["litterature-africaine", 'author:"Léopold Sédar Senghor"', "poesie"],
  ["litterature-africaine", 'author:"Wole Soyinka"', "theatre"],

  ["jeunesse", 'subject:"picture books"', "albums-0-5-ans"],
  ["jeunesse", 'subject:"board books"', "albums-0-5-ans"],
  ["jeunesse", 'subject:"readers (primary)"', "premieres-lectures-6-8-ans"],
  ["jeunesse", 'author:"Roald Dahl"', "romans-9-12-ans"],
  ["jeunesse", 'author:"J. K. Rowling"', "romans-9-12-ans"],
  ["jeunesse", 'subject:"young adult fiction"', "young-adult"],
  ["jeunesse", 'subject:"coloring books"', "activites-coloriage"],
  ["jeunesse", 'title:"petit nicolas"', "romans-9-12-ans"],

  ["scolaire", "bescherelle", "secondaire-francophone"],
  ["scolaire", 'subject:mathematics subject:textbooks', "secondaire-francophone"],
  ["scolaire", 'subject:"study guides"', "preparation-aux-examens"],
  ["scolaire", 'subject:"alphabet books"', "maternelle"],
  ["scolaire", 'subject:"english language" subject:"textbooks for foreign speakers"', "secondaire-anglophone"],
  ["scolaire", 'subject:"french language" subject:textbooks', "secondaire-francophone"],
  ["scolaire", 'subject:physics subject:textbooks', "secondaire-anglophone"],
  ["scolaire", 'subject:"counting"', "maternelle"],

  ["universite-pro", 'subject:"constitutional law"', "droit"],
  ["universite-pro", 'subject:"human anatomy"', "medecine-sante"],
  ["universite-pro", 'subject:"computer algorithms"', "informatique"],
  ["universite-pro", 'subject:"engineering mathematics"', "ingenierie"],
  ["universite-pro", 'subject:economics subject:textbooks', "economie-gestion"],
  ["universite-pro", 'subject:accounting', "economie-gestion"],
  ["universite-pro", 'subject:"internal medicine"', "medecine-sante"],

  ["bd-manga-comics", 'author:"Hergé"', "bandes-dessinees"],
  ["bd-manga-comics", 'author:"René Goscinny"', "bandes-dessinees"],
  ["bd-manga-comics", 'author:"Marguerite Abouet"', "bandes-dessinees"],
  ["bd-manga-comics", 'author:"Eiichiro Oda"', "manga"],
  ["bd-manga-comics", 'author:"Masashi Kishimoto"', "manga"],
  ["bd-manga-comics", 'subject:manga', "manga"],
  ["bd-manga-comics", 'subject:superheroes', "comics"],
  ["bd-manga-comics", 'author:"Marjane Satrapi"', "romans-graphiques"],
  ["bd-manga-comics", 'subject:"graphic novels"', "romans-graphiques"],

  ["business-economie", "subject:entrepreneurship", "entrepreneuriat"],
  ["business-economie", "subject:management", "management"],
  ["business-economie", "subject:leadership", "management"],
  ["business-economie", 'subject:"finance, personal"', "finance-investissement"],
  ["business-economie", "subject:investments", "finance-investissement"],
  ["business-economie", "subject:marketing", "marketing"],

  ["developpement-personnel", 'subject:"self-help techniques"', "epanouissement-personnel"],
  ["developpement-personnel", 'subject:"success"', "epanouissement-personnel"],
  ["developpement-personnel", 'subject:"time management"', "productivite"],
  ["developpement-personnel", 'subject:habits', "productivite"],
  ["developpement-personnel", 'subject:"interpersonal relations"', "relations"],
  ["developpement-personnel", 'subject:"popular psychology"', "psychologie"],

  ["religion-spiritualite", 'subject:bible', "christianisme-bibles-devotions"],
  ["religion-spiritualite", 'subject:"christian life"', "christianisme-bibles-devotions"],
  ["religion-spiritualite", 'subject:devotional', "christianisme-bibles-devotions"],
  ["religion-spiritualite", "subject:islam", "islam"],
  ["religion-spiritualite", "subject:koran", "islam"],
  ["religion-spiritualite", "subject:spirituality", "spiritualite"],

  ["biographies-memoires", 'title:"long walk to freedom"', "leaders-politique"],
  ["biographies-memoires", 'title:"becoming" author:"Michelle Obama"', "memoires"],
  ["biographies-memoires", 'title:"a promised land"', "leaders-politique"],
  ["biographies-memoires", 'title:"born a crime"', "memoires"],
  ["biographies-memoires", 'subject:presidents subject:biography', "leaders-politique"],
  ["biographies-memoires", 'subject:"soccer players" subject:biography', "sport-culture"],
  ["biographies-memoires", 'subject:musicians subject:biography', "sport-culture"],
  ["biographies-memoires", 'subject:autobiographies', "memoires"],

  ["histoire-societe", 'author:"Cheikh Anta Diop"', "histoire-de-l-afrique"],
  ["histoire-societe", 'author:"Frantz Fanon"', "politique"],
  ["histoire-societe", 'author:"Achille Mbembe"', "politique"],
  ["histoire-societe", 'subject:"africa history"', "histoire-de-l-afrique"],
  ["histoire-societe", 'subject:"cameroon history"', "histoire-de-l-afrique"],
  ["histoire-societe", 'subject:"world history"', "histoire-du-monde"],
  ["histoire-societe", 'author:"Yuval Noah Harari"', "histoire-du-monde"],
  ["histoire-societe", "subject:philosophy", "philosophie"],

  ["sciences-tech", 'author:"Stephen Hawking"', "vulgarisation-scientifique"],
  ["sciences-tech", 'author:"Carl Sagan"', "vulgarisation-scientifique"],
  ["sciences-tech", "subject:cosmology", "vulgarisation-scientifique"],
  ["sciences-tech", 'subject:"computer programming"', "programmation"],
  ["sciences-tech", 'subject:"python (computer program language)"', "programmation"],
  ["sciences-tech", 'subject:javascript', "programmation"],
  ["sciences-tech", "subject:ecology", "nature-environnement"],
  ["sciences-tech", "subject:evolution", "nature-environnement"],

  ["cuisine-bien-etre", 'subject:"cooking, african"', "cuisine-africaine"],
  ["cuisine-bien-etre", 'subject:"african cooking"', "cuisine-africaine"],
  ["cuisine-bien-etre", 'subject:"cooking, french"', "cuisine-du-monde"],
  ["cuisine-bien-etre", "subject:cookbooks", "cuisine-du-monde"],
  ["cuisine-bien-etre", "subject:nutrition", "sante-forme"],
  ["cuisine-bien-etre", 'subject:"physical fitness"', "sante-forme"],
  ["cuisine-bien-etre", "subject:parenting", "parentalite"],

  ["arts-loisirs-voyages", "subject:photography", "art-photographie"],
  ["arts-loisirs-voyages", "subject:painting", "art-photographie"],
  ["arts-loisirs-voyages", "subject:jazz", "musique"],
  ["arts-loisirs-voyages", 'subject:"music history"', "musique"],
  ["arts-loisirs-voyages", "subject:guidebooks", "voyages"],
  ["arts-loisirs-voyages", "subject:soccer", "sports"],
  ["arts-loisirs-voyages", "subject:sports", "sports"],

  ["langues-dictionnaires", 'subject:"french language" subject:grammar', "francais"],
  ["langues-dictionnaires", 'subject:"english language" subject:grammar', "anglais"],
  ["langues-dictionnaires", 'subject:"french language" subject:dictionaries', "dictionnaires"],
  ["langues-dictionnaires", 'subject:"english language" subject:dictionaries', "dictionnaires"],
  ["langues-dictionnaires", 'subject:"spanish language"', "autres-langues"],
  ["langues-dictionnaires", 'subject:"swahili language"', "autres-langues"],
  ["langues-dictionnaires", 'subject:"german language"', "autres-langues"],
];

// Category tiles (first 8 top-level categories): Unsplash photos under the Unsplash License, credit kept here.
// [slug, images.unsplash.com photo id, photographer, photo page]
export const CATEGORY_PHOTOS: [slug: string, photo: string, photographer: string, sourceUrl: string][] = [
  ["romans-fiction", "photo-1610116306796-6fea9f4fae38", "Gülfer ERGİN", "https://unsplash.com/photos/pile-of-open-paperback-books-LUGuCtvlk1Q"],
  ["litterature-africaine", "photo-1666281269793-da06484657e8", "Fatima Yusuf", "https://unsplash.com/photos/a-group-of-women-holding-books-0sljWIZH4IQ"],
  ["jeunesse", "photo-1549737221-bef65e2604a6", "Josh Applegate", "https://unsplash.com/photos/girl-sitting-while-reading-book-p_KJvKVsH14"],
  ["scolaire", "photo-1497633762265-9d179a990aa6", "Kimberly Farmer", "https://unsplash.com/photos/shallow-focus-photography-of-books-lUaaKCUANVI"],
  ["universite-pro", "photo-1460518451285-97b6aa326961", "Alexis Brown", "https://unsplash.com/photos/people-reading-and-writing-at-table-omeaHbEFlN4"],
  ["bd-manga-comics", "photo-1612036782180-6f0b6cd846fe", "Erik Mclean", "https://unsplash.com/photos/a-pile-of-comics-sitting-next-to-each-other-8SeJUmfahu0"],
  ["business-economie", "photo-1512820790803-83ca734da794", "Daria Nepriakhina", "https://unsplash.com/photos/pile-of-assorted-title-books-xY55bL5mZAM"],
  ["developpement-personnel", "photo-1637689113621-73951984fcc1", "Andres Molina", "https://unsplash.com/photos/a-cup-of-coffee-and-a-notebook-on-a-table-8CGOX7oSMbI"],
];
const tileKey = (slug: string) => `public/categories/demo-${slug}.jpg`;

// ---------- HTTP: polite, cached ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

/** GET with a disk cache; Open Library calls are spaced ~1 s apart. 404 -> null (cached too). */
async function get(url: string, polite = true): Promise<Buffer | null> {
  const file = join(CACHE, createHash("sha1").update(url).digest("hex"));
  try {
    const b = readFileSync(file);
    return b.length ? b : null;
  } catch {
    // not cached
  }
  for (let attempt = 1; ; attempt++) {
    if (polite) {
      const wait = lastCall + 1_000 - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
    }
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) }).catch((e: unknown) => e as Error);
    if (!(res instanceof Error) && (res.ok || res.status === 404)) {
      const body = res.ok ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0);
      writeFileSync(`${file}.tmp`, body); // atomic: an interrupted write must not leave a truncated cache entry
      renameSync(`${file}.tmp`, file);
      return body.length ? body : null;
    }
    const why = res instanceof Error ? res.message : `HTTP ${res.status}`;
    if (attempt >= 4) throw new Error(`${url.replace(/([?&]key=)[^&]*/, "$1***")}: ${why}`);
    console.warn(`  retry ${attempt} after ${why}: ${url}`);
    await sleep(5_000 * attempt);
  }
}
const getJson = async <T>(url: string) => {
  const b = await get(url);
  return b ? (JSON.parse(b.toString("utf8")) as T) : null;
};

interface SearchDoc {
  key: string;
  title?: string;
  author_name?: string[];
  cover_i?: number;
  first_publish_year?: number;
  number_of_pages_median?: number;
  subject?: string[];
}
const SEARCH_FIELDS = "key,title,author_name,cover_i,first_publish_year,number_of_pages_median,subject";

async function googleDescription(isbn: string): Promise<string> {
  const key = process.env.GOOGLE_BOOKS_API_KEY;
  if (!key) return "";
  const r = await getJson<{ items?: { volumeInfo?: { description?: string } }[] }>(
    `https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&key=${encodeURIComponent(key)}`,
  ).catch(() => null);
  return cleanDescription(r?.items?.[0]?.volumeInfo?.description);
}

// ---------- Seed ----------

const keyOf = (url: string, base: string) => (url.startsWith(`${base}/`) ? url.slice(base.length + 1) : null);

async function seedTiles(db: PrismaClient, storage: Storage) {
  for (const [slug, photo] of CATEGORY_PHOTOS) {
    const url = storage.publicUrl(tileKey(slug))!;
    const cat = await db.category.findUnique({ where: { slug } });
    if (!cat) throw new Error(`category ${slug} is missing: run seed:categories first`);
    if (cat.imageUrl === url) continue;
    if (cat.imageUrl) {
      console.warn(`  tile ${slug}: category already has its own image, left untouched`);
      continue;
    }
    const img = await get(`https://images.unsplash.com/${photo}?w=800&h=800&fit=crop&crop=entropy&fm=jpg&q=75`, false);
    if (!img) throw new Error(`tile photo ${photo} not found`);
    await storage.put(tileKey(slug), img, "image/jpeg");
    await db.category.update({ where: { slug }, data: { imageUrl: url } });
    console.log(`  tile ${slug}`);
  }
}

async function seedBooks(db: PrismaClient, storage: Storage) {
  const cats = new Map((await db.category.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));
  const taken = new Set((await db.productVariant.findMany({ select: { isbn13: true } })).map((v) => v.isbn13));
  const seenWorks = new Set<string>();
  // Idempotency: a work seeded by an earlier run is recognised by its Open Library key (its ISBNs are unique too).
  const seededWorks = new Set(
    (await db.product.findMany({ where: { attributes: { path: ["demo"], equals: true } }, select: { attributes: true } })).map(
      (p) => (p.attributes as { openLibraryWork?: string }).openLibraryWork,
    ),
  );
  const perTop = new Map<string, number>();
  let created = 0;
  let existing = 0;

  const tops = [...new Set(QUERIES.map(([t]) => t))];
  for (const top of tops) {
    const target = top === "litterature-africaine" ? 26 : TARGET;
    const queries = QUERIES.filter(([t]) => t === top);
    // first pass: an even share per query, for variety inside a category; second pass fills the gaps
    for (const cap of [Math.max(2, Math.ceil(target / queries.length)), Infinity]) {
      for (const [, q, fallback] of queries) {
        if ((perTop.get(top) ?? 0) >= target) break;
        const res = await getJson<{ docs: SearchDoc[] }>(
          `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&fields=${SEARCH_FIELDS}&limit=25`,
        );
        let fromQuery = 0;
        for (const doc of res?.docs ?? []) {
          if (fromQuery >= cap || (perTop.get(top) ?? 0) >= target) break;
          if (seenWorks.has(doc.key) || !doc.cover_i || !doc.title || !doc.author_name?.length || doc.title.length > 200) continue;
          seenWorks.add(doc.key);

          if (seededWorks.has(doc.key)) {
            // already seeded (re-run): counts toward the target, nothing is fetched or written
            fromQuery++;
            perTop.set(top, (perTop.get(top) ?? 0) + 1);
            existing++;
            continue;
          }
          const eds = await getJson<{ entries: OlEdition[] }>(`https://openlibrary.org${doc.key}/editions.json?limit=100`);
          const editions = pickEditions(eds?.entries ?? [], taken); // ISBNs already in the DB are never reused
          if (!editions.length) continue;

          const cover = await get(`https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg?default=false`);
          if (!cover || !isUsableCover(cover)) continue;

          const work = await getJson<{ description?: unknown; subtitle?: string }>(`https://openlibrary.org${doc.key}.json`);
          const description = cleanDescription(work?.description) || (await googleDescription(editions[0]!.isbn13));

          const categorySlug = pickCategory(top, doc.subject ?? [], {
            authors: doc.author_name,
            languages: editions.map((e) => e.language),
            fallback,
          });
          const categoryId = cats.get(categorySlug);
          if (!categoryId) throw new Error(`unknown category slug ${categorySlug}`);

          const coverKey = `${DEMO_COVER_PREFIX}${editions[0]!.isbn13}.jpg`;
          await storage.put(coverKey, cover, "image/jpeg");

          const prices = editions.map((e) => generatePrice(top, e.format, Math.random));
          const base = prices[0]!;
          const base0 = slugify(doc.title) || "livre";
          const slug = nextSlug(base0, (await db.product.findMany({ where: { slug: { startsWith: base0 } }, select: { slug: true } })).map((p) => p.slug));

          await db.$transaction(async (tx) => {
            const p = await tx.product.create({
              data: {
                categoryId,
                title: doc.title!.trim(),
                subtitle: work?.subtitle?.trim() || null,
                authors: [...new Set(doc.author_name)].slice(0, 3), // Open Library repeats names ("Stephen King" twice)
                publisher: editions[0]!.publisher ?? null,
                publishedYear: doc.first_publish_year ?? null,
                pageCount: doc.number_of_pages_median ?? editions[0]!.pageCount ?? null,
                slug,
                description,
                priceXaf: base,
                imageUrls: [storage.publicUrl(coverKey)!],
                attributes: { demo: true, source: "Open Library", openLibraryWork: doc.key },
                variants: {
                  create: editions.map((e, i) => ({
                    format: e.format,
                    language: e.language,
                    isbn13: e.isbn13,
                    priceXaf: prices[i] === base ? null : prices[i],
                    stockOnHand: generateStock(Math.random),
                    lowStockThreshold: 5,
                  })),
                },
              },
              include: { variants: true },
            });
            const moves = p.variants.filter((v) => v.stockOnHand > 0);
            if (moves.length)
              await tx.stockMovement.createMany({
                data: moves.map((v) => ({ variantId: v.id, delta: v.stockOnHand, reason: "INITIAL" as const, refId: DEMO_REF })),
              });
          });
          editions.forEach((e) => taken.add(e.isbn13));
          fromQuery++;
          created++;
          perTop.set(top, (perTop.get(top) ?? 0) + 1);
          console.log(`  [${top}] ${doc.title} (${editions.map((e) => `${e.language}/${e.format}`).join(", ")}) -> ${categorySlug}`);
        }
      }
    }
    console.log(`${top}: ${perTop.get(top) ?? 0}/${target}`);
  }
  console.log(`books: ${created} created, ${existing} already present`);
}

async function report(db: PrismaClient) {
  const products = await db.product.findMany({
    where: { attributes: { path: ["demo"], equals: true } },
    select: { category: { select: { slug: true, parent: { select: { slug: true } } } }, variants: { select: { stockOnHand: true, stockReserved: true, lowStockThreshold: true, language: true } } },
  });
  const byTop = new Map<string, number>();
  for (const p of products) {
    const top = p.category.parent?.slug ?? p.category.slug;
    byTop.set(top, (byTop.get(top) ?? 0) + 1);
  }
  const vs = products.flatMap((p) => p.variants);
  const avail = (v: (typeof vs)[number]) => v.stockOnHand - v.stockReserved;
  console.log("demo books per top-level category:", Object.fromEntries([...byTop].sort()));
  console.log(
    `demo books ${products.length}, editions ${vs.length} (fr ${vs.filter((v) => v.language === "fr").length}, en ${vs.filter((v) => v.language === "en").length}), ` +
      `out of stock ${vs.filter((v) => avail(v) <= 0).length}, low ${vs.filter((v) => avail(v) > 0 && avail(v) <= v.lowStockThreshold).length}`,
  );
}

async function purge(db: PrismaClient, storage: Storage, base: string) {
  const demo = await db.product.findMany({ where: { attributes: { path: ["demo"], equals: true } }, select: { id: true, imageUrls: true } });
  const ids = demo.map((p) => p.id);
  // One transaction: a failure must not leave movements deleted but books kept. Reservations have no cascade either.
  const [, moves, prods] = await db.$transaction([
    db.stockReservation.deleteMany({ where: { variant: { productId: { in: ids } } } }),
    db.stockMovement.deleteMany({ where: { variant: { productId: { in: ids } } } }),
    db.product.deleteMany({ where: { id: { in: ids } } }), // editions cascade
  ]);
  // Only objects under the demo prefix are ever deleted, whatever the rows' imageUrls say.
  const keys = demo.flatMap((p) => p.imageUrls.map((u) => keyOf(u, base))).filter((k): k is string => !!k && k.startsWith(DEMO_COVER_PREFIX));
  for (const key of keys) await storage.delete(key);
  let tiles = 0;
  for (const [slug] of CATEGORY_PHOTOS) {
    const url = storage.publicUrl(tileKey(slug))!;
    const r = await db.category.updateMany({ where: { slug, imageUrl: url }, data: { imageUrl: null } });
    if (r.count) {
      await storage.delete(tileKey(slug));
      tiles++;
    }
  }
  console.log(`purged ${prods.count} demo books, ${moves.count} stock movements, their covers and ${tiles} category tiles`);
}

async function main() {
  try {
    process.loadEnvFile("../../.env");
  } catch {
    // env injected
  }
  const base = process.env.S3_PUBLIC_BASE_URL?.replace(/\/$/, "");
  if (!base) throw new Error("S3_PUBLIC_BASE_URL is not set");
  mkdirSync(CACHE, { recursive: true });
  const db = createPrismaClient();
  const storage = createStorage();
  try {
    if (process.argv.includes("--purge")) return await purge(db, storage, base);
    await seedTiles(db, storage);
    await seedBooks(db, storage);
    await report(db);
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module)
  main().catch((e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("demo-seed failed:", msg);
    if (/expired|credential|security token/i.test(msg)) console.error("AWS session expired: refresh it and re-run; finished books are kept and the run resumes.");
    process.exit(1);
  });
