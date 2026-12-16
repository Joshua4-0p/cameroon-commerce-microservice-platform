"use client";

import { lazy, Suspense } from "react";
import type { PaymentStepProps } from "@/components/account/payment-step";

// U1: the payment step is its own chunk, fetched only by an order awaiting payment (the order page is at the ~200 KB
// budget). Rendered on the server as usual; the chunk hydrates it.
const Step = lazy(() => import("@/components/account/payment-step").then((m) => ({ default: m.PaymentStep })));

export function PaymentStepLazy(props: PaymentStepProps) {
  return (
    <Suspense fallback={<div className="min-h-64 rounded-xl border border-border" />}>
      <Step {...props} />
    </Suspense>
  );
}
