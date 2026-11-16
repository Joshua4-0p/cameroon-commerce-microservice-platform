import type { ImportJob } from "@repo/contracts";
import { environmentManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importJobQuery, initialWizard, jobCounts, type JobView, pollDelay, rowErrorParts, type WizardAction, type WizardState, wizard } from "./import-wizard";

const run = (...actions: WizardAction[]) => actions.reduce<WizardState>(wizard, initialWizard);

describe("import wizard steps", () => {
  it("goes category -> template -> upload -> preview -> import -> summary", () => {
    const steps = [
      { type: "setCategory", categoryId: "c1" },
      { type: "next" },
      { type: "next" },
      { type: "checkStarted", fileKey: "private/imports/2026/k.csv", fileName: "books.csv", jobId: "dry" },
      { type: "importStarted", jobId: "real" },
      { type: "finished" },
    ] as const;
    const seen = steps.map((_, i) => run(...steps.slice(0, i + 1)).step);
    expect(seen).toEqual(["category", "template", "upload", "preview", "import", "summary"]);
    expect(run(...steps)).toEqual({ step: "summary", categoryId: "c1", fileKey: "private/imports/2026/k.csv", fileName: "books.csv", checkId: "dry", importId: "real" });
  });

  it("needs a category before the template", () => {
    expect(run({ type: "next" }).step).toBe("category");
    expect(run({ type: "setCategory", categoryId: "" }, { type: "next" }).step).toBe("category");
  });

  it("back goes one step back; from the preview it forgets the file and its check", () => {
    const preview = run({ type: "setCategory", categoryId: "c1" }, { type: "next" }, { type: "next" }, { type: "checkStarted", fileKey: "k", fileName: "f", jobId: "dry" });
    expect(wizard(preview, { type: "back" })).toEqual({ step: "upload", categoryId: "c1" });
    expect(run({ type: "setCategory", categoryId: "c1" }, { type: "next" }, { type: "back" }).step).toBe("category");
    expect(run({ type: "setCategory", categoryId: "c1" }, { type: "next" }, { type: "next" }, { type: "back" }).step).toBe("template");
    // No way back once the import runs or is done (the job keeps going on the server).
    const importing = wizard(preview, { type: "importStarted", jobId: "real" });
    expect(wizard(importing, { type: "back" })).toBe(importing);
  });

  it("ignores actions that do not fit the current step", () => {
    expect(run({ type: "importStarted", jobId: "x" })).toEqual(initialWizard); // no file checked yet
    expect(run({ type: "checkStarted", fileKey: "k", fileName: "f", jobId: "x" })).toEqual(initialWizard);
    expect(run({ type: "finished" })).toEqual(initialWizard);
    expect(run({ type: "again" })).toEqual(initialWizard);
    const upload = run({ type: "setCategory", categoryId: "c1" }, { type: "next" }, { type: "next" });
    expect(wizard(upload, { type: "setCategory", categoryId: "c2" })).toBe(upload);
  });

  it("a failed import can be started again; 'import another file' keeps the category", () => {
    const importing = run(
      { type: "setCategory", categoryId: "c1" },
      { type: "next" },
      { type: "next" },
      { type: "checkStarted", fileKey: "k", fileName: "f", jobId: "dry" },
      { type: "importStarted", jobId: "real1" },
    );
    expect(wizard(importing, { type: "importStarted", jobId: "real2" })).toMatchObject({ step: "import", importId: "real2", fileKey: "k" });
    expect(wizard(wizard(importing, { type: "finished" }), { type: "again" })).toEqual({ step: "upload", categoryId: "c1" });
  });
});

describe("job poll cadence", () => {
  const state = (status: ImportJob["status"] | undefined, extra: { dataUpdateCount?: number; errorUpdatedAt?: number } = {}) => ({
    data: status && ({ status } as ImportJob),
    dataUpdateCount: extra.dataUpdateCount ?? 1,
    dataUpdatedAt: 1000,
    errorUpdatedAt: extra.errorUpdatedAt ?? 0,
  });
  it("every second while the job runs, then slower on long jobs", () => {
    expect(pollDelay(state(undefined, { dataUpdateCount: 0 }))).toBe(1_000);
    for (const s of ["QUEUED", "VALIDATING", "IMPORTING"] as const) expect(pollDelay(state(s))).toBe(1_000);
    expect(pollDelay(state("IMPORTING", { dataUpdateCount: 30 }))).toBe(2_000);
    expect(pollDelay(state("IMPORTING", { dataUpdateCount: 120 }))).toBe(5_000);
  });
  it("backs off after a failed poll", () => {
    expect(pollDelay(state("VALIDATING", { errorUpdatedAt: 2000 }))).toBe(5_000);
  });
  it("stops at DONE and FAILED", () => {
    expect(pollDelay(state("DONE"))).toBe(false);
    expect(pollDelay(state("FAILED"))).toBe(false);
  });
});

describe("job polling (the query the wizard mounts)", () => {
  const job = (status: ImportJob["status"]) => ({ id: "j1", status, errorsPreview: [] });
  /** The gateway answers each poll with the next status; the last one repeats. */
  const gateway = (...statuses: ImportJob["status"][]) => {
    const fetch = vi.fn(async () => Response.json(job(statuses.length > 1 ? statuses.shift()! : statuses[0])));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  let client: QueryClient;
  beforeEach(() => {
    vi.useFakeTimers();
    environmentManager.setIsServer(() => false); // node has no window; polling only runs in a browser
    client = new QueryClient();
  });
  afterEach(() => {
    client.clear();
    environmentManager.setIsServer(() => true);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("polls every second while the job runs and stops at DONE", async () => {
    const fetch = gateway("QUEUED", "VALIDATING", "VALIDATING", "DONE");
    const unmount = new QueryObserver(client, importJobQuery("j1")).subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_050);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(client.getQueryData<ImportJob>(["admin-import", "j1"])?.status).toBe("DONE");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(4);
    unmount();
  });

  it("stops at FAILED", async () => {
    const fetch = gateway("IMPORTING", "FAILED");
    const unmount = new QueryObserver(client, importJobQuery("j1")).subscribe(() => {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("stops when the page that shows the job unmounts (the job goes on server-side)", async () => {
    const fetch = gateway("IMPORTING");
    const unmount = new QueryObserver(client, importJobQuery("j1")).subscribe(() => {});
    await vi.advanceTimersByTimeAsync(2_050);
    expect(fetch).toHaveBeenCalledTimes(3);
    unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe("reading a job", () => {
  const base = { createdRows: 40, updatedRows: 7, stockChangedRows: 3, failedRows: 3 } as JobView;
  it("derives created / restocked / unchanged / rejected from the counters", () => {
    expect(jobCounts(base)).toEqual({ created: 40, restocked: 3, unchanged: 4, rejected: 3 });
  });
  it("uses the job's summary when the backend sends one", () => {
    expect(jobCounts({ ...base, summary: { created: 40, restocked: 5, unchanged: 2, rejected: 1 } })).toEqual({ created: 40, restocked: 5, unchanged: 2, rejected: 1 });
  });
  it("lists a row's issues (column + localized message), one line each", () => {
    const e = {
      row: 3,
      isbn13: "x",
      error: "isbn13: …; price_xaf: …",
      issues: [
        { column: "isbn13", code: "isbn_checksum", message: "ISBN-13 invalide" },
        { column: "price_xaf", code: "not_whole", message: "Entrez un nombre entier" },
      ],
    };
    expect(rowErrorParts(e)).toEqual([
      { column: "isbn13", message: "ISBN-13 invalide" },
      { column: "price_xaf", message: "Entrez un nombre entier" },
    ]);
  });
  it("without issues, splits the older 'column: message' text", () => {
    expect(rowErrorParts({ row: 3, isbn13: "x", error: "isbn13: Enter a valid ISBN-13" })).toEqual([{ column: "isbn13", message: "Enter a valid ISBN-13" }]);
    expect(rowErrorParts({ row: 3, isbn13: "x", error: "Stock below reserved: 4" })).toEqual([{ column: "", message: "Stock below reserved: 4" }]);
    expect(rowErrorParts({ row: 3, isbn13: "x", error: "note: not a column" })).toEqual([{ column: "", message: "note: not a column" }]);
    expect(rowErrorParts({ row: 3, isbn13: "x", error: "x", issues: [] })).toEqual([{ column: "", message: "x" }]);
  });
});
