import { afterEach, describe, expect, it, vi } from "vitest";
import { checkImage, checkImportFile, moveItem, UPLOAD_TIMEOUT_MS, UploadError, uploadImage, uploadImportFile } from "./upload";

describe("image reorder", () => {
  const imgs = ["front", "back", "page"];
  it("moves an image to a new position (drag or arrows)", () => {
    expect(moveItem(imgs, 2, 0)).toEqual(["page", "front", "back"]); // new front cover
    expect(moveItem(imgs, 0, 1)).toEqual(["back", "front", "page"]);
    expect(moveItem(imgs, 1, 2)).toEqual(["front", "page", "back"]);
  });
  it("out-of-range or no-op moves leave the order as it is, and never mutate the input", () => {
    expect(moveItem(imgs, 0, -1)).toEqual(imgs);
    expect(moveItem(imgs, 2, 3)).toEqual(imgs);
    expect(moveItem(imgs, 1, 1)).toEqual(imgs);
    expect(imgs).toEqual(["front", "back", "page"]);
  });
});

describe("image file checks", () => {
  it("accepts the signed image types within the folder limit", () => {
    expect(checkImage({ type: "image/webp", size: 5 * 1024 * 1024 }, "public/products")).toBeNull();
    expect(checkImage({ type: "image/gif", size: 10 }, "public/products")).toBe("type");
    expect(checkImage({ type: "image/png", size: 5 * 1024 * 1024 + 1 }, "public/products")).toBe("size");
    expect(checkImage({ type: "image/png", size: 3 * 1024 * 1024 }, "public/categories")).toBe("size");
  });
});

describe("presigned upload", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("signs, posts every signed field then the file, reports progress and returns the public URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ url: "https://s3.example/b", fields: { key: "public/products/k.png", Policy: "p" }, key: "k", publicUrl: "https://s3.example/b/public/products/k.png", maxBytes: 1 }, { status: 201 })),
    );
    const sent: { url?: string; keys?: string[] } = {};
    class FakeXhr {
      status = 204;
      upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
      onload?: () => void;
      onerror?: () => void;
      open(_m: string, url: string) {
        sent.url = url;
      }
      send(form: FormData) {
        sent.keys = [...form.keys()];
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
        this.onload?.();
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const progress: number[] = [];
    const url = await uploadImage(new File(["x"], "c.png", { type: "image/png" }), "public/products", (p) => progress.push(p));
    expect(url).toBe("https://s3.example/b/public/products/k.png");
    expect(sent).toEqual({ url: "https://s3.example/b", keys: ["key", "Policy", "file"] });
    expect(progress).toEqual([0.5, 1]);
  });
});

describe("stalled or cancelled upload (B-I5)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const signed = () =>
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ url: "https://s3.example/b", fields: {}, key: "k", publicUrl: "u", maxBytes: 1 }, { status: 201 })));
  // An XHR that never answers: only its timeout or an abort can end it.
  class StalledXhr {
    static last?: StalledXhr;
    timeout = 0;
    upload = {};
    ontimeout?: () => void;
    onabort?: () => void;
    open() {}
    send() {
      StalledXhr.last = this;
    }
    abort() {
      this.onabort?.();
    }
  }
  const file = () => new File(["x"], "c.png", { type: "image/png" });

  it("times out instead of hanging, so the row turns into its error state and Save unblocks", async () => {
    signed();
    vi.stubGlobal("XMLHttpRequest", StalledXhr);
    const upload = uploadImage(file(), "public/products", () => undefined);
    await vi.waitFor(() => expect(StalledXhr.last?.timeout).toBe(UPLOAD_TIMEOUT_MS));
    StalledXhr.last!.ontimeout?.();
    await expect(upload).rejects.toBeInstanceOf(UploadError);
  });

  it("the row's cancel button aborts the request", async () => {
    signed();
    vi.stubGlobal("XMLHttpRequest", StalledXhr);
    StalledXhr.last = undefined;
    const cancel = new AbortController();
    const upload = uploadImage(file(), "public/products", () => undefined, cancel.signal);
    await vi.waitFor(() => expect(StalledXhr.last).toBeDefined());
    cancel.abort();
    await expect(upload).rejects.toThrow("aborted");
  });
});

describe("import file checks (CSV/JSON, 20 MB)", () => {
  const MB = 1024 * 1024;
  it("accepts .csv and .json by extension, whatever the browser says the type is", () => {
    expect(checkImportFile({ name: "livres.csv", size: 10 })).toBeNull();
    expect(checkImportFile({ name: "LIVRES.CSV", size: 10 })).toBeNull();
    expect(checkImportFile({ name: "books.v2.json", size: 20 * MB })).toBeNull();
  });
  it("refuses other files, empty files and files over 20 MB", () => {
    for (const name of ["books.xlsx", "books.txt", "csv", "books.csv.exe", "books."]) expect(checkImportFile({ name, size: 10 })).toBe("type");
    expect(checkImportFile({ name: "books.csv", size: 0 })).toBe("empty");
    expect(checkImportFile({ name: "books.csv", size: 20 * MB + 1 })).toBe("size");
  });
});

describe("import upload", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("signs with the type from the extension, posts to S3 and returns the file key", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json({ url: "https://s3.example/b", fields: { key: "private/imports/2026/k.csv" }, key: "private/imports/2026/k.csv", maxBytes: 1 }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        status = 204;
        upload = {};
        onload?: () => void;
        open() {}
        send() {
          this.onload?.();
        }
      },
    );
    const progress: number[] = [];
    // Windows reports CSV files as application/vnd.ms-excel: the extension decides.
    const key = await uploadImportFile(new File(["a,b"], "books.csv", { type: "application/vnd.ms-excel" }), (p) => progress.push(p));
    expect(key).toBe("private/imports/2026/k.csv");
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/admin\/imports\/sign$/);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ contentType: "text/csv" });
    expect(progress).toEqual([1]);
  });
});
