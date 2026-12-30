import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ refreshFailed: false, retryRefresh: vi.fn() }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/session-provider", () => ({ useSession: () => session }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));

import { SessionPending } from "./session-pending";

it("while the session refreshes: the §11.5 rows placeholder, labelled Loading", () => {
  session.refreshFailed = false;
  const html = renderToStaticMarkup(<SessionPending />);
  expect(html).toContain('role="status"');
  expect(html).toContain('aria-label="loading"');
  expect(html).not.toContain("retry");
});

it("a failed refresh (gateway down, cookies kept): what failed and a Retry that refreshes again, not an endless placeholder", () => {
  session.refreshFailed = true;
  const tree = SessionPending() as React.ReactElement<{ role: string; children: React.ReactElement<{ onClick: () => void }>[] }>;
  expect(tree.props.role).toBe("alert");
  tree.props.children.find((c) => c.type === "button")!.props.onClick();
  expect(session.retryRefresh).toHaveBeenCalledOnce();
});
