import { ACCESS_COOKIE, REFRESH_COOKIE } from "@repo/contracts";
import { type NextRequest, NextResponse } from "next/server";

// Optimistic check only (cookie presence): no session cookies at all -> sign-in with the exact return URL.
// The real checks are in the layouts (lib/session.ts requireUser) and, for data, in the gateway.
export function proxy(req: NextRequest) {
  if (req.cookies.has(ACCESS_COOKIE) || req.cookies.has(REFRESH_COOKIE)) return NextResponse.next();
  const url = new URL("/sign-in", req.url);
  url.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/account/:path*", "/admin/:path*", "/change-password", "/checkout"] };
