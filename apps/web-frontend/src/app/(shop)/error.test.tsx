import { expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));

import ShopError from "./error";

it("the retry button re-fetches the page (retry), not just re-renders the failed payload (reset)", () => {
  const retry = vi.fn();
  const reset = vi.fn();
  const tree = ShopError({ error: new Error("gateway down"), retry, reset } as Parameters<typeof ShopError>[0]);
  const button = (tree.props.children as React.ReactElement<{ onClick: () => void }>[]).find((c) => c.type === "button")!;
  button.props.onClick();
  expect(retry).toHaveBeenCalledOnce();
  expect(reset).not.toHaveBeenCalled();
});
