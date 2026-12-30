"use client";

import { SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";

/** Sort dropdown: each option is a ready-made URL (filters kept, back to page 1). */
export function SortSelect({ label, value, options }: { label: string; value: string; options: { value: string; label: string; href: string }[] }) {
  const router = useRouter();
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select
        value={value}
        onChange={(e) => router.push(options.find((o) => o.value === e.target.value)!.href, { scroll: false })}
        className="h-10 rounded-full border border-input bg-background px-4 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Mobile filter drawer (§11.5); the panel inside is server-rendered links, so any choice closes it. */
export function FilterDrawer({ label, title, closeLabel, children }: { label: string; title: string; closeLabel: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className="inline-flex h-10 items-center gap-2 rounded-full border border-border px-4 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring lg:hidden [&_svg]:size-4">
        <SlidersHorizontal strokeWidth={1.5} aria-hidden />
        {label}
      </SheetTrigger>
      <SheetContent title={title} closeLabel={closeLabel} className="overflow-y-auto">
        <div onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)} onSubmit={() => setOpen(false)}>
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
