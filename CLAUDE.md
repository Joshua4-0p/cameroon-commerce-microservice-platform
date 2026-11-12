# Project rules for AI assistants

- The plan is `docs/02-implementation-plan.md`. Follow its phases and §2 conventions.
- **Any frontend work** (storefront, account or admin pages, components, styles, seed images or demo data) **must follow §11 of that plan** (colours, fonts, layouts, home page sections, admin page shapes, allowed image sources). Read §11 before writing frontend code. If a screen needs to differ, update §11 first.
- The store sells **books**: a product is a book, a variant is an edition (format × language) with its ISBN-13 as SKU (§11.8).
- Next.js in this repo has breaking changes from older versions: read `apps/web-frontend/AGENTS.md` before writing frontend code.
