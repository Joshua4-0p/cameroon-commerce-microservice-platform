import { afterEach, describe, expect, it, vi } from "vitest";
import { checkImage, moveItem, uploadImage } from "./upload";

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
