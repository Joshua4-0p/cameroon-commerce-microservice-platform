"use client";

import { useTranslations } from "next-intl";
import { AlertDialog } from "radix-ui";
import { Button } from "@/components/ui/button";

/**
 * Confirmation for destructive actions: the text states the consequence ("Deactivate X? It disappears from the shop.").
 * `onConfirm` may be async; the dialog stays open while it runs and shows `error` if it fails.
 * `destructive={false}` for a confirmed action that destroys nothing (bulk "Mark as shipped"): black button, not red (§11.6).
 */
export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  consequence,
  confirmLabel,
  onConfirm,
  pending,
  error,
  destructive = true,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  consequence: string;
  confirmLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  error?: string;
  destructive?: boolean;
  /** Extra fields between the consequence and the buttons (e.g. a cancel reason). */
  children?: React.ReactNode;
}) {
  const t = useTranslations("adminUi");
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-lg bg-background p-6 text-sm shadow-lg">
          <AlertDialog.Title className="text-lg">{title}</AlertDialog.Title>
          <AlertDialog.Description>{consequence}</AlertDialog.Description>
          {children}
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="outline" size="sm">
                {t("cancel")}
              </Button>
            </AlertDialog.Cancel>
            <Button variant={destructive ? "destructive" : "secondary"} size="sm" onClick={onConfirm} disabled={pending}>
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
