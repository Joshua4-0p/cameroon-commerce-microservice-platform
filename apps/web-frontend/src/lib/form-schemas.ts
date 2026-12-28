// The shared schemas the client forms validate with, loaded lazily through lib/lazy-schema.ts. Only named re-exports:
// a dynamic import of the whole "@repo/contracts" namespace would keep every constant in every page's bundle.
export {
  changePasswordSchema,
  createCategorySchema,
  createProductSchema,
  inviteStaffSchema,
  loginSchema,
  registerSchema,
  updateCategorySchema,
} from "@repo/contracts";
