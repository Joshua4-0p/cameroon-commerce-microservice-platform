"use client";

import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

// §11.6 index (list) page pieces: saved-view tabs with counts, search + filter chips, selection bar for bulk
// actions, pagination (50 rows). The table itself stays in the page (columns differ per resource).

const focus = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring";

export function ViewTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-border px-2">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          aria-pressed={tab.value === value}
          onClick={() => onChange(tab.value)}
          className={cn(
            "relative h-11 shrink-0 rounded-t-md px-3 font-medium text-muted-foreground hover:text-foreground",
            focus,
            tab.value === value && "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[3px] after:rounded-full after:bg-brand-500",
          )}
        >
          {tab.label}
          {tab.count !== undefined && <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-xs tabular-nums">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SearchBox({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  return (
    <div className="relative min-w-56 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        placeholder={placeholder}
        className="h-9 w-full rounded-full border border-input bg-background pr-3 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
    </div>
  );
}

/** A filter chip: a pill-shaped native select (works with touch and keyboard); highlighted when a value is set. */
export function FilterChip({
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  allLabel: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "h-9 max-w-56 rounded-full border border-input bg-background px-3 text-sm",
        focus,
        value && "border-black bg-muted font-medium",
      )}
    >
      <option value="">{allLabel}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const t = useTranslations("adminUi");
  const last = Math.max(1, Math.ceil(total / pageSize));
  const btn = cn("inline-flex size-9 items-center justify-center rounded-full border border-border hover:bg-muted disabled:opacity-40 [&_svg]:size-4", focus);
  return (
    <nav aria-label={t("pagination")} className="flex items-center justify-end gap-3 border-t border-border px-4 py-3">
      <span className="text-muted-foreground tabular-nums">
        {t("range", { from: total ? (page - 1) * pageSize + 1 : 0, to: Math.min(page * pageSize, total), total })}
      </span>
      <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t("previous")}>
        <ChevronLeft strokeWidth={1.5} />
      </button>
      <button type="button" className={btn} disabled={page >= last} onClick={() => onPage(page + 1)} aria-label={t("next")}>
        <ChevronRight strokeWidth={1.5} />
      </button>
    </nav>
  );
}

/** Replaces the table header while rows are selected: count, bulk actions, clear. */
export function SelectionBar({ count, onClear, children }: { count: number; onClear: () => void; children: React.ReactNode }) {
  const t = useTranslations("adminUi");
  return (
    <div className="flex h-11 flex-wrap items-center gap-3 border-b border-border bg-muted px-4">
      <span className="font-medium">{t("selected", { count })}</span>
      {children}
      <button type="button" onClick={onClear} className={cn("ml-auto underline underline-offset-4 hover:text-brand-700", focus)}>
        {t("clearSelection")}
      </button>
    </div>
  );
}
