import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { retryFailed } from "./load-error";

it("Retry refetches the list and every other failed query on the page, each once (not a failed one of another page)", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let up = false;
  const fn = { list: vi.fn(), categories: vi.fn(), ok: vi.fn(), otherPage: vi.fn() };
  const load = (k: keyof typeof fn) => () => (fn[k](), k === "ok" || up ? Promise.resolve(k) : Promise.reject(new Error("503")));
  await Promise.all(Object.keys(fn).map((k) => qc.prefetchQuery({ queryKey: [k], queryFn: load(k as keyof typeof fn) })));
  // on the page = observed; otherPage failed earlier and is no longer shown
  for (const k of ["list", "categories", "ok"]) new QueryObserver(qc, { queryKey: [k], queryFn: load(k as keyof typeof fn), staleTime: Infinity, retryOnMount: false }).subscribe(() => {});
  for (const f of Object.values(fn)) f.mockClear();

  up = true;
  await retryFailed(qc, () => qc.refetchQueries({ queryKey: ["list"] }));
  expect(Object.values(fn).map((f) => f.mock.calls.length)).toEqual([1, 1, 0, 0]);
  expect(qc.getQueryData(["categories"])).toBe("categories");
});
