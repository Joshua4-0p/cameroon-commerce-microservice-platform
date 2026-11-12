// Creates the first ADMIN from SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD (+ optional SEED_ADMIN_NAME).
// Idempotent: if the phone already exists, nothing is changed. Run: pnpm --filter auth-service seed:admin
import { phoneSchema, passwordSchema } from "@repo/contracts";
import { createPrismaClient } from "@repo/database";
import { hashPassword } from "./crypto";

async function main() {
  try {
    process.loadEnvFile("../../.env");
  } catch {
    // env injected
  }
  const phone = phoneSchema.parse(process.env.SEED_ADMIN_PHONE ?? "");
  const password = passwordSchema.parse(process.env.SEED_ADMIN_PASSWORD ?? "");
  const db = createPrismaClient();
  try {
    const existing = await db.user.findUnique({ where: { phone } });
    if (existing) {
      console.log(`seed-admin: ${phone} already exists (role ${existing.role}); nothing changed`);
      return;
    }
    const user = await db.user.create({
      data: { phone, fullName: process.env.SEED_ADMIN_NAME || "Admin", role: "ADMIN", passwordHash: await hashPassword(password) },
    });
    console.log(`seed-admin: created ADMIN ${user.phone} (${user.id})`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error("seed-admin failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
