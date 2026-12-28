/** Legal pages (/terms, /privacy, /returns), text in the "legal" message namespace (server-only, not sent to the client). */
export const LEGAL_PAGES = ["terms", "privacy", "returns"] as const;
export type LegalPage = (typeof LEGAL_PAGES)[number];
