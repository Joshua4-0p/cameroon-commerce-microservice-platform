"use client";

import { useTranslations } from "next-intl";
import { lazy, Suspense, useEffect, useState } from "react";
import type { BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { leavesPage } from "@/lib/utils";

// §11.6 details (create / edit) page shape: back arrow + title + status badges, two columns of cards, a sticky
// "Unsaved changes" bar, destructive actions at the bottom behind a confirmation that states the consequence.

export { Badge, type BadgeTone } from "@/components/ui/badge";
// Server-safe layout pieces (no client JS when a server page uses them), re-exported for the client editors.
export { DetailsColumns, DetailsHeader } from "@/components/admin/details-layout";
/** Stock status (lib/edition stockStatus kind) -> badge tone (§11.6: In stock success / Low warning / Out danger). */
export const STOCK_TONE: Record<"in" | "low" | "out", BadgeTone> = { in: "success", low: "warning", out: "danger" };

/**
 * Sticky "Unsaved changes" bar, shown as soon as the form differs from what is saved. While it shows, a reload,
 * tab close or link click asks first: Next keeps a hidden page's state for 3 routes only, so a draft left behind
 * can be lost silently. Give the page bottom padding (pb-24) so the bar never covers the last card.
 */
export function SaveBar({
  dirty,
  saving,
  saveLabel,
  onSave,
  onDiscard,
  note,
}: {
  dirty: boolean;
  saving: boolean;
  saveLabel: string;
  onSave: () => void;
  onDiscard: () => void;
  /** Why saving is blocked right now (e.g. uploads running); disables Save. */
  note?: string;
}) {
  const t = useTranslations("adminUi");
  const leaveMessage = t("leave");
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture phase on document: runs before Next's <Link> handler, which a stopped event never reaches.
    const leave = (e: MouseEvent) => {
      if (!leavesPage(e) || window.confirm(leaveMessage)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", leave, true);
    };
  }, [dirty, leaveMessage]);
  if (!dirty) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-4 py-3 shadow-[0_-4px_16px_rgb(10_10_10/0.08)] backdrop-blur md:left-16 md:px-8 lg:left-60">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
        <p className="mr-auto font-medium">{t("unsaved")}</p>
        {note && <p className="text-muted-foreground">{note}</p>}
        <Button type="button" variant="outline" size="sm" onClick={onDiscard} disabled={saving}>
          {t("discard")}
        </Button>
        <Button type="button" size="sm" onClick={onSave} disabled={saving || !!note}>
          {saving ? t("saving") : saveLabel}
        </Button>
      </div>
    </div>
  );
}

type ConfirmProps = React.ComponentProps<typeof import("@/components/admin/confirm-dialog").default>;
const Confirm = lazy(() => import("@/components/admin/confirm-dialog"));

/**
 * Confirmation for destructive actions (confirm-dialog.tsx). U1: Radix AlertDialog is fetched on the first open, and
 * stays mounted afterwards so focus returns to the trigger on close.
 */
export function ConfirmDialog(props: ConfirmProps) {
  const [used, setUsed] = useState(props.open);
  if (props.open && !used) setUsed(true);
  return used ? (
    <Suspense fallback={null}>
      <Confirm {...props} />
    </Suspense>
  ) : null;
}

/** Bottom-of-page zone for destructive actions (§11.6). */
export function DangerZone({ children }: { children: React.ReactNode }) {
  return <div className="mt-8 flex flex-wrap justify-end gap-3 border-t border-border pt-6">{children}</div>;
}
