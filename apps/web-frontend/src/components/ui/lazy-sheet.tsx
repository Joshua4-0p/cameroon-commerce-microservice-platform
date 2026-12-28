"use client";

import { lazy, Suspense, useState } from "react";

// U1: the same Sheet API (controlled only), but Radix Dialog (~25 KB gz) is fetched the first time the sheet opens.
const load = () => import("@/components/ui/sheet");
const Root = lazy(() => load().then((m) => ({ default: m.Sheet })));
export const SheetContent = lazy(() => load().then((m) => ({ default: m.SheetContent })));
export const SheetClose = lazy(() => load().then((m) => ({ default: m.SheetClose })));

export function Sheet({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: React.ReactNode }) {
  // Stays mounted after the first open, so Radix can hand focus back to the trigger on close.
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  return used ? (
    <Suspense fallback={null}>
      <Root open={open} onOpenChange={onOpenChange}>
        {children}
      </Root>
    </Suspense>
  ) : null;
}
