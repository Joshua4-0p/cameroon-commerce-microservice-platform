"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { ApiRequestError } from "@/lib/api";

/**
 * A failed read is retried once, and only when another try may help (no answer, 502, 503): TanStack's default (3 tries
 * with backoff) kept a list on "Loading…" for over a minute behind a slow backend. A timeout (504) is not retried:
 * the screen shows its error and a Retry button (LoadError).
 */
export const retryRead = (failures: number, e: unknown) => failures < 1 && (!(e instanceof ApiRequestError) || e.status === 502 || e.status === 503);

/** Client-side providers. One QueryClient per browser tab (never shared between requests on the server). */
export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: retryRead } } }));
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
