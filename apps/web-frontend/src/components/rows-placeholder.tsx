import { cn } from "@/lib/utils";

/**
 * §11.5 loading placeholder for a list (or a form) loaded in the browser: grey 48 px rows in the shape of what is
 * coming, inside one role="status" labelled by `label`, no spinner. Rows are --neutral-50, so it sits in a white card.
 */
export function RowsPlaceholder({ label, rows = 6, className }: { label: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-label={label} className={cn("flex animate-pulse flex-col gap-2 p-4", className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-12 rounded-md bg-neutral-50" />
      ))}
    </div>
  );
}
