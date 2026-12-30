import { NextRequest } from "next/server";
import { expect, it } from "vitest";
import { config, proxy } from "./proxy";

it("a guest opening checkout is sent to sign-in with the checkout as return URL", () => {
  expect(config.matcher).toContain("/checkout");
  const res = proxy(new NextRequest("http://localhost:3000/checkout"));
  expect(new URL(res.headers.get("location")!).pathname + new URL(res.headers.get("location")!).search).toBe("/sign-in?next=%2Fcheckout");
  // with a session cookie it goes through (the layout checks the session itself)
  const signedIn = proxy(new NextRequest("http://localhost:3000/checkout", { headers: { cookie: "refresh_token=x" } }));
  expect(signedIn.headers.get("location")).toBeNull();
});
