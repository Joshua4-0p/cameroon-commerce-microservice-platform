// Loads the §11.8 category tree (15 top-level categories + sub-categories, FR/EN names, table order).
// Idempotent: upserts by slug, so re-running updates names, parent and order and never duplicates.
// Run: pnpm --filter product-service seed:categories
import { createPrismaClient } from "@repo/database";
import { slugify } from "./common";

type Node = [fr: string, en: string, children?: [fr: string, en: string, slug?: string][]];

export const CATEGORY_TREE: Node[] = [
  ["Romans & Fiction", "Fiction", [
    ["Littérature générale", "Literary fiction"],
    ["Romance", "Romance"],
    ["Thriller & suspense", "Thriller & suspense"],
    ["Policier & polar", "Mystery & crime"],
    ["Fantasy", "Fantasy"],
    ["Science-fiction", "Science fiction"],
    ["Horreur", "Horror"],
    ["Roman historique", "Historical fiction"],
    ["Nouvelles", "Short stories"],
    ["Classiques", "Classics"],
  ]],
  ["Littérature africaine", "African literature", [
    ["Auteurs camerounais", "Cameroonian authors"],
    ["Romans africains (francophones)", "African novels (francophone)"],
    ["Romans africains (anglophones)", "African novels (anglophone)"],
    ["Poésie", "Poetry"],
    ["Théâtre", "Theatre"],
  ]],
  ["Jeunesse", "Children & teens", [
    ["Albums 0–5 ans", "Picture books 0–5"],
    ["Premières lectures 6–8 ans", "Early readers 6–8"],
    ["Romans 9–12 ans", "Middle grade 9–12"],
    ["Young adult", "Young adult"],
    ["Activités & coloriage", "Activity & colouring"],
  ]],
  ["Scolaire", "School books", [
    ["Maternelle", "Nursery"],
    ["Primaire", "Primary"],
    ["Secondaire (francophone)", "Secondary (francophone)"],
    ["Secondaire (anglophone)", "Secondary (anglophone)"],
    ["Préparation aux examens (BEPC, Probatoire, Bac, GCE O/A Level)", "Exam prep (BEPC, Probatoire, Bac, GCE O/A Level)", "preparation-aux-examens"],
  ]],
  ["Université & Pro", "Higher education", [
    ["Droit", "Law"],
    ["Médecine & santé", "Medicine & health"],
    ["Ingénierie", "Engineering"],
    ["Économie & gestion", "Economics & management"],
    ["Informatique", "Computer science"],
  ]],
  ["BD, Manga & Comics", "BD, Manga & Comics", [
    ["Bandes dessinées", "Bandes dessinées"],
    ["Manga", "Manga"],
    ["Comics", "Comics"],
    ["Romans graphiques", "Graphic novels"],
  ]],
  ["Business & Économie", "Business", [
    ["Entrepreneuriat", "Entrepreneurship"],
    ["Management", "Management"],
    ["Finance & investissement", "Finance & investing"],
    ["Marketing", "Marketing"],
  ]],
  ["Développement personnel", "Self-help", [
    ["Épanouissement personnel", "Personal growth"],
    ["Productivité", "Productivity"],
    ["Psychologie", "Psychology"],
    ["Relations", "Relationships"],
  ]],
  ["Religion & Spiritualité", "Religion", [
    ["Christianisme (Bibles, dévotions)", "Christianity (Bibles, devotionals)"],
    ["Islam", "Islam"],
    ["Spiritualité", "Spirituality"],
  ]],
  ["Biographies & Mémoires", "Biographies", [
    ["Leaders & politique", "Leaders & politics"],
    ["Sport & culture", "Sport & culture"],
    ["Mémoires", "Memoirs"],
  ]],
  ["Histoire & Société", "History & society", [
    ["Histoire de l'Afrique", "African history"],
    ["Histoire du monde", "World history"],
    ["Politique", "Politics"],
    ["Philosophie", "Philosophy"],
  ]],
  ["Sciences & Tech", "Sciences & Tech", [
    ["Vulgarisation scientifique", "Popular science"],
    ["Programmation", "Programming"],
    ["Nature & environnement", "Nature & environment"],
  ]],
  ["Cuisine & Bien-être", "Food & wellbeing", [
    ["Cuisine africaine", "African cooking"],
    ["Cuisine du monde", "World cooking"],
    ["Santé & forme", "Health & fitness"],
    ["Parentalité", "Parenting"],
  ]],
  ["Arts, Loisirs & Voyages", "Arts & leisure", [
    ["Art & photographie", "Art & photography"],
    ["Musique", "Music"],
    ["Voyages", "Travel"],
    ["Sports", "Sports"],
  ]],
  ["Langues & Dictionnaires", "Languages", [
    ["Français", "French"],
    ["Anglais", "English"],
    ["Autres langues", "Other languages"],
    ["Dictionnaires", "Dictionaries"],
  ]],
];

async function main() {
  try {
    process.loadEnvFile("../../.env");
  } catch {
    // env injected
  }
  const slugs = CATEGORY_TREE.flatMap(([fr, , kids = []]) => [slugify(fr), ...kids.map(([kfr, , s]) => s ?? slugify(kfr))]);
  const dup = slugs.find((s, i) => slugs.indexOf(s) !== i);
  if (dup) throw new Error(`duplicate slug in the tree: ${dup}`);

  const db = createPrismaClient();
  try {
    let count = 0;
    for (const [i, [nameFr, nameEn, kids = []]] of CATEGORY_TREE.entries()) {
      const slug = slugify(nameFr);
      const top = await db.category.upsert({
        where: { slug },
        create: { slug, nameFr, nameEn, sortOrder: i },
        update: { nameFr, nameEn, sortOrder: i, parentId: null },
      });
      count++;
      for (const [j, [kFr, kEn, kSlug]] of kids.entries()) {
        const s = kSlug ?? slugify(kFr);
        const data = { nameFr: kFr, nameEn: kEn, sortOrder: j, parentId: top.id };
        await db.category.upsert({ where: { slug: s }, create: { slug: s, ...data }, update: data });
        count++;
      }
    }
    console.log(`seed-categories: ${CATEGORY_TREE.length} top-level, ${count} categories upserted`);
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module)
  main().catch((e: unknown) => {
    console.error("seed-categories failed:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
