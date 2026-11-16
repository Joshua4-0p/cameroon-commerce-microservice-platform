import { createStorage } from "@repo/storage";
import { describe, expect, it } from "vitest";

describe("presignDownload", () => {
  process.env.AWS_ACCESS_KEY_ID = "AKIATEST";
  process.env.AWS_SECRET_ACCESS_KEY = "secret";
  const s3 = createStorage({ S3_BUCKET: "b", AWS_REGION: "us-east-1" } as NodeJS.ProcessEnv);

  it("forces a download with the given file name; no header without one", async () => {
    const url = new URL(await s3.presignDownload("private/import-reports/2026/j.csv", 300, 'rapport "x"/é.csv'));
    expect(url.searchParams.get("response-content-disposition")).toBe('attachment; filename="rapport__x___.csv"');
    expect(new URL(await s3.presignDownload("private/import-reports/2026/j.csv")).searchParams.has("response-content-disposition")).toBe(false);
  });
});
