"use client";

import type { ImportJob, ImportReportResponse, ImportStatus } from "@repo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, FileUp } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { type Dispatch, useEffect, useId, useReducer, useRef, useState } from "react";
import { Badge, type BadgeTone } from "@/components/admin/details";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Field, FormError, fieldAria } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/load-error";
import { ApiRequestError, api, errorKey } from "@/lib/api";
import { revalidateCatalog } from "@/lib/catalog-actions";
import { categoryName, categoryOptions, useCategories } from "@/lib/category-tree";
import {
  importJobQuery,
  initialWizard,
  isRunning,
  jobCounts,
  type JobView,
  rowErrorParts,
  WIZARD_STEPS,
  type WizardAction,
  type WizardState,
  type WizardStep,
  wizard,
} from "@/lib/import-wizard";
import { checkImportFile, UploadError, uploadImportFile } from "@/lib/upload";
import { cn } from "@/lib/utils";

const STATUS_TONE: Record<ImportStatus, BadgeTone> = { QUEUED: "neutral", VALIDATING: "info", IMPORTING: "info", DONE: "success", FAILED: "danger" };
const HELP = ["rows", "bookColumns", "required", "authors", "isbn", "format", "price", "stock", "threshold", "images", "addEdition", "file"] as const;
const IMPORTS = ["admin-imports"];
const select =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:border-destructive";
const rich = {
  b: (c: React.ReactNode) => <strong className="font-medium">{c}</strong>,
  code: (c: React.ReactNode) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{c}</code>,
};

function useErrorText() {
  const te = useTranslations("errors");
  return (e: unknown) => te(errorKey(e)); // STORAGE_UNAVAILABLE, timeouts, 429... (lib/api.ts)
}

/** Books > Import: choose category -> template -> upload -> dry-run preview -> import progress -> summary. */
export function ImportWizard() {
  const t = useTranslations("adminImports");
  const qc = useQueryClient();
  const errorText = useErrorText();
  const [s, dispatch] = useReducer(wizard, initialWizard);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) heading.current?.focus(); // focus follows the step (not on first load)
    moved.current = true;
  }, [s.step]);

  // The real import: same file and category as the dry run (also "Start again" after a failed import). Row
  // errors come back in the admin's language (the gateway reads the NEXT_LOCALE cookie).
  const start = useMutation({
    mutationFn: () => api<ImportJob>("/admin/imports", { method: "POST", body: { categoryId: s.categoryId, fileKey: s.fileKey, dryRun: false } }),
    onSuccess: (job) => {
      dispatch({ type: "importStarted", jobId: job.id });
      void qc.invalidateQueries({ queryKey: IMPORTS });
    },
  });
  const act = (a: WizardAction) => {
    start.reset();
    dispatch(a);
  };

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <Stepper step={s.step} />
        <div className="flex flex-col gap-6 p-4 sm:p-6">
          <h2 ref={heading} tabIndex={-1} className="text-xl outline-none">
            {t(`heading.${s.step}`)}
          </h2>
          {s.step === "category" && <CategoryStep s={s} dispatch={act} />}
          {s.step === "template" && <TemplateStep dispatch={act} />}
          {s.step === "upload" && <UploadStep s={s} dispatch={act} />}
          {s.step === "preview" && (
            <PreviewStep s={s} dispatch={act} onStart={() => start.mutate()} starting={start.isPending} startError={start.isError ? errorText(start.error) : undefined} />
          )}
          {s.step === "import" && (
            <ImportStep s={s} dispatch={dispatch} onRetry={() => start.mutate()} retrying={start.isPending} retryError={start.isError ? errorText(start.error) : undefined} />
          )}
          {s.step === "summary" && <SummaryStep s={s} dispatch={act} />}
        </div>
      </div>
      <RecentImports />
    </>
  );
}

function Stepper({ step }: { step: WizardStep }) {
  const t = useTranslations("adminImports");
  const at = WIZARD_STEPS.indexOf(step);
  return (
    <ol aria-label={t("steps")} className="relative flex items-center gap-2 overflow-x-auto border-b border-border px-4 py-3 sm:px-6">
      {WIZARD_STEPS.map((k, i) => (
        <li key={k} aria-current={i === at ? "step" : undefined} className="flex shrink-0 items-center gap-2">
          <span
            aria-hidden
            className={cn(
              "inline-flex size-7 items-center justify-center rounded-full border text-xs font-medium tabular-nums",
              i < at && "border-border bg-muted text-foreground",
              i === at && "border-black bg-black text-white",
              i > at && "border-border text-muted-foreground",
            )}
          >
            {i < at ? <Check className="size-4" strokeWidth={2} /> : i + 1}
          </span>
          <span className={cn("text-sm", i === at ? "font-medium" : "sr-only text-muted-foreground xl:not-sr-only")}>
            {t(`step.${k}`)}
            {i < at && <span className="sr-only"> ({t("stepDone")})</span>}
          </span>
          {i < WIZARD_STEPS.length - 1 && <span aria-hidden className="hidden h-px w-6 bg-border sm:block" />}
        </li>
      ))}
    </ol>
  );
}

function CategoryStep({ s, dispatch }: { s: WizardState; dispatch: Dispatch<WizardAction> }) {
  const t = useTranslations("adminImports");
  const te = useTranslations("errors");
  const locale = useLocale();
  const id = useId();
  const categories = useCategories();
  const [tried, setTried] = useState(false);
  const error = categories.isError ? te("generic") : tried && !s.categoryId ? t("categoryRequired") : undefined;
  return (
    <form
      noValidate
      className="flex max-w-xl flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        dispatch({ type: "next" });
      }}
    >
      <Field id={id} label={t("category")} help={t("categoryHelp")} error={error}>
        <select
          {...fieldAria(id, error, true)}
          value={s.categoryId}
          disabled={categories.isPending}
          onChange={(e) => dispatch({ type: "setCategory", categoryId: e.target.value })}
          className={select}
        >
          <option value="">{categories.isPending ? t("loadingCategories") : t("chooseCategory")}</option>
          {categoryOptions(categories.data ?? [], locale).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <div>
        <Button type="submit">{t("next")}</Button>
      </div>
    </form>
  );
}

function saveBlob(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function TemplateStep({ dispatch }: { dispatch: Dispatch<WizardAction> }) {
  const t = useTranslations("adminImports");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Through api(): an expired access token is refreshed, and the page is never navigated away from.
  const download = async () => {
    setBusy(true);
    setFailed(false);
    try {
      saveBlob(await api<Blob>("/admin/imports/template"), t("templateFile"));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="text-muted-foreground">{t("templateIntro")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={download} disabled={busy}>
          <Download strokeWidth={1.5} aria-hidden />
          {t("downloadTemplate")}
        </Button>
        {failed && (
          <p role="alert" className="text-sm text-danger">
            {t("templateFailed")}
          </p>
        )}
      </div>
      <div className="rounded-lg border border-border bg-muted p-4 text-sm">
        <p className="font-medium">{t("existingTitle")}</p>
        <p className="mt-1">{t.rich("existing", rich)}</p>
      </div>
      <ul className="flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm">
        {HELP.map((k) => (
          <li key={k}>{t.rich(`help.${k}`, rich)}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" onClick={() => dispatch({ type: "back" })}>
          {t("back")}
        </Button>
        <Button onClick={() => dispatch({ type: "next" })}>{t("next")}</Button>
      </div>
    </>
  );
}

const fileSize = (bytes: number, locale: string) =>
  bytes < 1024 * 1024
    ? new Intl.NumberFormat(locale, { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 }).format(Math.max(1, bytes / 1024))
    : new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(bytes / 1024 / 1024);

function UploadStep({ s, dispatch }: { s: WizardState; dispatch: Dispatch<WizardAction> }) {
  const t = useTranslations("adminImports");
  const locale = useLocale();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<number | null>(null);
  const [hover, setHover] = useState(false);
  const busy = progress !== null;

  const pick = (f: File | undefined) => {
    if (!f || busy) return;
    const bad = checkImportFile(f);
    setFile(f);
    setError(bad ? t(`fileErrors.${bad}`) : undefined);
  };
  const check = async () => {
    const bad = file ? checkImportFile(file) : "none";
    if (!file || bad) return setError(t(`fileErrors.${bad}`));
    setError(undefined);
    setProgress(0);
    try {
      const fileKey = await uploadImportFile(file, setProgress);
      const job = await api<ImportJob>("/admin/imports", { method: "POST", body: { categoryId: s.categoryId, fileKey, dryRun: true } });
      void qc.invalidateQueries({ queryKey: IMPORTS });
      dispatch({ type: "checkStarted", fileKey, fileName: file.name, jobId: job.id });
    } catch (e) {
      setError(e instanceof UploadError ? t("uploadFailed") : errorText(e));
      setProgress(null);
    }
  };

  return (
    <>
      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setHover(true);
        }}
        onDragLeave={() => setHover(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setHover(false);
          pick(e.dataTransfer.files[0]);
        }}
        className={cn(
          "flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-border bg-muted/50 px-4 py-8 text-center transition-colors",
          hover && "border-brand-500 bg-brand-500/5",
        )}
      >
        <FileUp className="size-6 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        <p className="font-medium">{t("drop")}</p>
        <input
          ref={input}
          type="file"
          accept=".csv,.json,text/csv,application/json"
          tabIndex={-1}
          aria-hidden
          className="hidden"
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button type="button" variant="outline" size="sm" aria-describedby={`${id}-help`} disabled={busy} onClick={() => input.current?.click()}>
          {t("choose")}
        </Button>
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {t("fileHelp")}
        </p>
      </div>
      {file && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-medium">{file.name}</span>
          <span className="text-muted-foreground tabular-nums">{fileSize(file.size, locale)}</span>
          {busy && <progress value={progress} max={1} aria-label={t("uploading", { name: file.name })} className="h-2 w-32 accent-brand-500" />}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" disabled={busy} onClick={() => dispatch({ type: "back" })}>
          {t("back")}
        </Button>
        <Button onClick={check} disabled={busy}>
          {busy ? t("uploadingShort") : t("checkFile")}
        </Button>
      </div>
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "success" | "danger" }) {
  const locale = useLocale();
  return (
    <div className="rounded-lg border border-border p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-3xl tabular-nums", tone === "success" && "text-success", tone === "danger" && "text-danger")}>{value.toLocaleString(locale)}</p>
    </div>
  );
}

function JobLoading({ query }: { query: { isError: boolean; error: unknown; refetch: () => unknown } }) {
  const t = useTranslations("adminImports");
  return query.isError ? (
    <LoadError error={query.error} onRetry={query.refetch} />
  ) : (
    <p role="status" className="text-muted-foreground">
      {t("loadingJob")}
    </p>
  );
}

/** A failed job: a localized line first, then the service's reason (may be English) in small text. */
function Failed({ title, reason }: { title: string; reason?: string }) {
  return (
    <div role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm">
      <p className="font-medium text-danger">{title}</p>
      {reason && <p className="mt-1 text-xs break-words text-muted-foreground">{reason}</p>}
    </div>
  );
}

function PreviewStep({
  s,
  dispatch,
  onStart,
  starting,
  startError,
}: {
  s: WizardState;
  dispatch: Dispatch<WizardAction>;
  onStart: () => void;
  starting: boolean;
  startError?: string;
}) {
  const t = useTranslations("adminImports");
  const job = useQuery(importJobQuery(s.checkId!));
  const j = job.data as JobView | undefined;
  const another = (
    <Button variant="outline" onClick={() => dispatch({ type: "back" })}>
      {t("anotherFile")}
    </Button>
  );
  if (!j) return <JobLoading query={job} />;
  if (isRunning(j))
    return (
      <div className="flex flex-col gap-3">
        <p className="font-medium">{t("checking", { name: s.fileName ?? "" })}</p>
        <progress aria-label={t("checking", { name: s.fileName ?? "" })} className="h-2 w-full max-w-md accent-brand-500" />
        <p role="status" className="text-muted-foreground tabular-nums">
          {t("rowsChecked", { count: j.totalRows })}
        </p>
      </div>
    );
  if (j.status === "FAILED")
    return (
      <>
        <Failed title={t("checkFailed")} reason={j.error} />
        <div>{another}</div>
      </>
    );
  const c = jobCounts(j);
  return (
    <>
      <p className="text-muted-foreground">{t("checked", { name: s.fileName ?? "", count: j.totalRows })}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Stat label={t("valid")} value={j.validRows} tone="success" />
        <Stat label={t("invalid")} value={j.failedRows} tone={j.failedRows ? "danger" : undefined} />
      </div>
      {j.validRows > 0 ? (
        <p>{t("willDo", c)}</p>
      ) : (
        <p role="alert" className="text-danger">
          {t("nothingToImport")}
        </p>
      )}
      {j.failedRows > 0 && <RowErrors job={j} />}
      <FormError message={startError} />
      <div className="flex flex-wrap gap-3">
        {another}
        {j.validRows > 0 && (
          <Button onClick={onStart} disabled={starting}>
            {t("startImport", { count: j.validRows })}
          </Button>
        )}
      </div>
    </>
  );
}

function RowErrors({ job }: { job: JobView }) {
  const t = useTranslations("adminImports");
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{t("errorsTitle")}</h3>
          <p className="text-sm text-muted-foreground">{t("errorsSkipped")}</p>
        </div>
        <ReportButton jobId={job.id} />
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted text-muted-foreground">
            <tr>
              <th className="h-10 px-3 font-medium">{t("row")}</th>
              <th className="h-10 px-3 font-medium">{t("isbn")}</th>
              <th className="h-10 px-3 font-medium">{t("column")}</th>
              <th className="h-10 px-3 font-medium">{t("message")}</th>
            </tr>
          </thead>
          <tbody>
            {job.errorsPreview.flatMap((e, i) =>
              rowErrorParts(e).map((p, k) => (
                <tr key={`${i}-${k}`} className="border-t border-border align-top">
                  <td className="px-3 py-2 tabular-nums">{e.row}</td>
                  <td className="px-3 py-2 break-all tabular-nums">{e.isbn13 || "—"}</td>
                  <td className="px-3 py-2">{p.column ? <code className="font-mono text-[0.85em]">{p.column}</code> : "—"}</td>
                  <td className="min-w-48 px-3 py-2">{p.message}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      {job.failedRows > job.errorsPreview.length && (
        <p className="text-sm text-muted-foreground">{t("firstShown", { shown: job.errorsPreview.length, total: job.failedRows })}</p>
      )}
    </section>
  );
}

/** The report link is presigned for 5 minutes, so it is fetched on each click. */
function ReportButton({ jobId, compact }: { jobId: string; compact?: boolean }) {
  const t = useTranslations("adminImports");
  const [busy, setBusy] = useState(false);
  const te = useTranslations("errors");
  const [failed, setFailed] = useState<string>();
  const open = async () => {
    setBusy(true);
    setFailed(undefined);
    try {
      const { url } = await api<ImportReportResponse>(`/admin/imports/${jobId}/report`);
      window.location.assign(url); // a text/csv download: the page stays
    } catch (e) {
      setFailed(e instanceof ApiRequestError && e.body.error === "STORAGE_UNAVAILABLE" ? te("storage") : t("reportFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {compact ? (
        <Button variant="outline" size="icon" className="size-9 [&_svg]:size-4" onClick={open} disabled={busy} aria-label={t("downloadReport")} title={t("downloadReport")}>
          <Download strokeWidth={1.5} aria-hidden />
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={open} disabled={busy}>
          <Download strokeWidth={1.5} aria-hidden />
          {t("downloadReport")}
        </Button>
      )}
      {failed && (
        <span role="alert" className="text-sm text-danger">
          {failed}
        </span>
      )}
    </span>
  );
}

function ImportStep({
  s,
  dispatch,
  onRetry,
  retrying,
  retryError,
}: {
  s: WizardState;
  dispatch: Dispatch<WizardAction>;
  onRetry: () => void;
  retrying: boolean;
  retryError?: string;
}) {
  const t = useTranslations("adminImports");
  const qc = useQueryClient();
  const job = useQuery(importJobQuery(s.importId!));
  const j = job.data as JobView | undefined;
  const status = j?.status;

  useEffect(() => {
    if (status !== "DONE" || !j) return;
    const c = jobCounts(j);
    // New books and new counts: list caches (products tag); cached product pages refresh within minutes.
    if (c.created || c.restocked) void revalidateCatalog({}).catch(() => undefined);
    toast(t("done"));
    for (const queryKey of [IMPORTS, ["admin-inventory"], ["admin-products"]]) void qc.invalidateQueries({ queryKey });
    dispatch({ type: "finished" });
  }, [status, j, t, qc, dispatch]);

  if (!j) return <JobLoading query={job} />;
  if (j.status === "FAILED")
    return (
      <>
        <Failed title={t("importFailed")} reason={j.error} />
        <p className="text-sm text-muted-foreground">{t("retrySafe")}</p>
        <FormError message={retryError} />
        <div>
          <Button onClick={onRetry} disabled={retrying}>
            {t("startAgain")}
          </Button>
        </div>
      </>
    );
  const importing = j.status === "IMPORTING" || j.status === "DONE";
  return (
    <>
      <div className="flex flex-col gap-3">
        <p className="font-medium">{importing ? t("importing", { name: s.fileName ?? "" }) : t("preparing")}</p>
        <progress value={importing ? j.progress : undefined} max={100} aria-label={t("importing", { name: s.fileName ?? "" })} className="h-2 w-full accent-brand-500" />
        <p role="status" className="text-muted-foreground tabular-nums">
          {importing ? t("progress", { processed: j.processedRows, total: j.validRows, percent: j.progress }) : t("rowsChecked", { count: j.totalRows })}
        </p>
      </div>
      <p className="rounded-lg bg-muted p-4 text-sm">{t("leaveOk")}</p>
    </>
  );
}

function SummaryStep({ s, dispatch }: { s: WizardState; dispatch: Dispatch<WizardAction> }) {
  const t = useTranslations("adminImports");
  const job = useQuery(importJobQuery(s.importId!));
  const j = job.data as JobView | undefined;
  if (!j) return <JobLoading query={job} />;
  const c = jobCounts(j);
  return (
    <>
      <p className="text-muted-foreground">{t("summaryOf", { name: s.fileName ?? "" })}</p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(["created", "restocked", "unchanged", "rejected"] as const).map((k) => (
          <Stat key={k} label={t(`counts.${k}`)} value={c[k]} tone={k === "rejected" && c[k] ? "danger" : undefined} />
        ))}
      </div>
      {j.failedRows > 0 && <RowErrors job={j} />}
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" asChild>
          <Link href="/admin/inventory">{t("openInventory")}</Link>
        </Button>
        <Button onClick={() => dispatch({ type: "again" })}>{t("importAnother")}</Button>
      </div>
    </>
  );
}

/** The last imports and checks, refreshed while one of them runs (the job goes on when the page is left). */
function RecentImports() {
  const t = useTranslations("adminImports");
  const locale = useLocale();
  const jobs = useQuery({
    queryKey: IMPORTS,
    queryFn: () => api<{ items: JobView[] }>("/admin/imports?limit=10"),
    refetchInterval: (q) => (q.state.data?.items.some(isRunning) ? 5_000 : false),
  });
  const categories = useCategories();
  const catById = new Map((categories.data ?? []).map((c) => [c.id, c]));
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const items = jobs.data?.items ?? [];
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xl">{t("recent")}</h2>
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        {jobs.isPending ? (
          <p role="status" className="p-6 text-muted-foreground">
            {t("loadingJob")}
          </p>
        ) : jobs.isError ? (
          <LoadError error={jobs.error} onRetry={jobs.refetch} />
        ) : items.length === 0 ? (
          <EmptyState icon={FileUp} text={t("recentEmpty")} />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted text-muted-foreground">
                <tr>
                  <th className="h-10 px-4 font-medium">{t("when")}</th>
                  <th className="h-10 px-4 font-medium">{t("type")}</th>
                  <th className="hidden h-10 px-4 font-medium xl:table-cell">{t("categoryColumn")}</th>
                  <th className="h-10 px-4 font-medium">{t("status")}</th>
                  <th className="h-10 px-4 font-medium">{t("rows")}</th>
                  <th className="h-10 px-4">
                    <span className="sr-only">{t("report")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((j) => {
                  const cat = catById.get(j.categoryId);
                  return (
                    <tr key={j.id} className="h-12 border-b border-border last:border-0">
                      <td className="px-4 py-2 whitespace-nowrap">{when.format(new Date(j.createdAt))}</td>
                      <td className="px-4 py-2">{t(j.dryRun ? "kind.check" : "kind.import")}</td>
                      <td className="hidden px-4 py-2 xl:table-cell">{cat ? categoryName(cat, locale) : "—"}</td>
                      <td className="px-4 py-2">
                        <Badge tone={STATUS_TONE[j.status]}>{t(`statusBadge.${j.status}`)}</Badge>
                      </td>
                      <td className="px-4 py-2 tabular-nums">
                        {j.status === "FAILED" ? (
                          <span className="block max-w-64">
                            <span className="text-danger">{t(j.dryRun ? "checkFailed" : "importFailed")}</span>
                            {j.error && (
                              <span className="line-clamp-2 text-xs text-muted-foreground" title={j.error}>
                                {j.error}
                              </span>
                            )}
                          </span>
                        ) : j.status === "IMPORTING" ? (
                          t("percent", { percent: j.progress })
                        ) : j.status === "DONE" ? (
                          t("summaryLine", jobCounts(j))
                        ) : (
                          t("rowsChecked", { count: j.totalRows })
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">{j.errorReportKey && j.status === "DONE" && <ReportButton jobId={j.id} compact />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
