// zod-free: runs in the import wizard (client)
import type { ImportJob, ImportRowError } from "@repo/contracts";
import { IMPORT_COLUMNS } from "@repo/contracts/constants";
import { queryOptions, type QueryState } from "@tanstack/react-query";
import { api } from "./api";

// ---- Wizard steps (choose category -> template -> upload -> dry-run preview -> import progress -> summary) ----

export const WIZARD_STEPS = ["category", "template", "upload", "preview", "import", "summary"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export interface WizardState {
  step: WizardStep;
  categoryId: string;
  fileKey?: string;
  fileName?: string;
  /** The dry-run job (preview step). */
  checkId?: string;
  /** The real import job (import and summary steps). */
  importId?: string;
}

export type WizardAction =
  | { type: "setCategory"; categoryId: string }
  | { type: "next" }
  | { type: "back" }
  | { type: "checkStarted"; fileKey: string; fileName: string; jobId: string }
  | { type: "importStarted"; jobId: string }
  | { type: "finished" }
  | { type: "again" };

export const initialWizard: WizardState = { step: "category", categoryId: "" };

/** Step transitions; an action that does not fit the current step leaves the state as it is. */
export function wizard(s: WizardState, a: WizardAction): WizardState {
  switch (a.type) {
    case "setCategory":
      return s.step === "category" ? { ...s, categoryId: a.categoryId } : s;
    case "next":
      if (s.step === "category" && s.categoryId) return { ...s, step: "template" };
      return s.step === "template" ? { ...s, step: "upload" } : s;
    case "back":
      if (s.step === "template") return { ...s, step: "category" };
      if (s.step === "upload") return { ...s, step: "template" };
      // A new file is a new check; the old dry run just finishes on the server.
      return s.step === "preview" ? { step: "upload", categoryId: s.categoryId } : s;
    case "checkStarted":
      return s.step === "upload" ? { ...s, step: "preview", fileKey: a.fileKey, fileName: a.fileName, checkId: a.jobId } : s;
    case "importStarted":
      // From the preview, or again after a failed import (re-running is safe: stock is set, never added).
      return (s.step === "preview" || s.step === "import") && s.fileKey ? { ...s, step: "import", importId: a.jobId } : s;
    case "finished":
      return s.step === "import" ? { ...s, step: "summary" } : s;
    case "again":
      return s.step === "summary" ? { step: "upload", categoryId: s.categoryId } : s;
  }
}

// ---- Job polling ----

const RUNNING = new Set<ImportJob["status"]>(["QUEUED", "VALIDATING", "IMPORTING"]);
export const isRunning = (j: Pick<ImportJob, "status">) => RUNNING.has(j.status);

/**
 * Poll cadence for a job: every second while it runs (T3a), slowing down on long jobs and after a failed poll;
 * stops at DONE / FAILED. TanStack Query also stops polling when no component shows the job (page left).
 */
export function pollDelay(s: Pick<QueryState<ImportJob>, "data" | "dataUpdateCount" | "dataUpdatedAt" | "errorUpdatedAt">): number | false {
  if (s.data && !isRunning(s.data)) return false;
  if (s.errorUpdatedAt > s.dataUpdatedAt) return 5_000; // the last poll failed (after its own retries)
  return s.dataUpdateCount < 30 ? 1_000 : s.dataUpdateCount < 120 ? 2_000 : 5_000;
}

export const importJobQuery = (id: string) =>
  queryOptions({
    queryKey: ["admin-import", id],
    queryFn: () => api<ImportJob>(`/admin/imports/${id}`),
    refetchInterval: (q) => pollDelay(q.state),
    staleTime: 0, // the admin default is 60 s; a running job must be read again on mount
  });

// ---- Reading a job (newer backends add fields; older ones are derived) ----

/** One problem in a row; newer backends send them per row, already in the admin's language. */
export interface RowIssue {
  column: string;
  code: string;
  message: string;
}
export type RowError = ImportRowError & { issues?: RowIssue[] };
export type JobSummary = { created: number; restocked: number; unchanged: number; rejected: number };
export type JobView = ImportJob & { errorsPreview: RowError[]; summary?: JobSummary };

/** Summary counts: new editions, existing editions whose stock changes, existing editions left as they are, rejected rows. */
export function jobCounts(j: JobView): JobSummary {
  return (
    j.summary ?? {
      created: j.createdRows,
      restocked: j.stockChangedRows,
      unchanged: Math.max(0, j.updatedRows - j.stockChangedRows),
      rejected: j.failedRows,
    }
  );
}

/** The error table's lines for one row: its `issues`, else the "column: message" text the older worker writes. */
export function rowErrorParts(e: RowError): { column: string; message: string }[] {
  if (e.issues?.length) return e.issues.map((i) => ({ column: i.column, message: i.message }));
  const m = /^([a-z0-9_]+): ([\s\S]*)$/.exec(e.error);
  return [m && (IMPORT_COLUMNS as readonly string[]).includes(m[1]) ? { column: m[1], message: m[2] } : { column: "", message: e.error }];
}
