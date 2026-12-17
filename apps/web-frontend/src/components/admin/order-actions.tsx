"use client";

import type { AdminOrderView } from "@repo/contracts";
import type { OrderStatus, Role, StaffOrderTarget } from "@repo/contracts/constants";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { lazy, Suspense, useId, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { toast } from "@/components/admin/toast";
import { Field, fieldAria } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { orderActions, ORDERS_KEY, TODO_KEY } from "@/lib/admin-orders";
import { ApiRequestError, api } from "@/lib/api";

const REASON_MAX = 500;
// Radix AlertDialog: fetched on the first "Cancel order", not with every order page (U1).
const ConfirmDialog = lazy(() => import("@/components/admin/details").then((m) => ({ default: m.ConfirmDialog })));

/**
 * The order page's actions (§11.6): the next fulfilment step as the one primary button, "Print packing slip", and
 * "More actions" > Cancel (ADMIN, before shipping) behind a confirmation that states the consequences. Each call sends
 * the status on screen (expectedStatus): if the order changed meanwhile, the page reloads instead of skipping a step.
 */
export function OrderActions({ id, number, status: shown, paid, role }: { id: string; number: string; status: OrderStatus; paid: boolean; role: Role }) {
  const t = useTranslations("adminOrders");
  const te = useTranslations("errors");
  const router = useRouter();
  const qc = useQueryClient();
  const reasonId = useId();
  // The step just made, until the refreshed page brings it (the page keys this island by the server's status).
  const [status, setStatus] = useState(shown);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string>();
  const [error, setError] = useState<string>();
  const { next, cancel } = orderActions(status, role);

  const change = useMutation({
    retry: false,
    mutationFn: (body: { status: StaffOrderTarget; reason?: string }) =>
      api<AdminOrderView>(`/admin/orders/${id}/status`, { method: "PATCH", body: { ...body, expectedStatus: status } }),
    onSuccess: (o) => {
      setStatus(o.status);
      setCancelling(false);
      toast(t(`done.${o.status as StaffOrderTarget}`, { number }));
      void qc.invalidateQueries({ queryKey: TODO_KEY });
      void qc.invalidateQueries({ queryKey: ORDERS_KEY });
      router.refresh();
    },
    onError: (e) => {
      const changed = e instanceof ApiRequestError && e.status === 409;
      setError(!(e instanceof ApiRequestError) ? te("network") : changed ? t("changed") : e.status === 403 ? te("forbidden") : te("generic"));
      if (changed) router.refresh(); // show what it is now
    },
  });
  const run = (target: StaffOrderTarget, why?: string) => {
    setError(undefined);
    change.mutate({ status: target, reason: why });
  };
  const confirmCancel = () => {
    const why = reason.trim();
    if (!why) return setReasonError(t("reasonRequired"));
    run("CANCELLED", why);
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => window.print()}>
        <Printer strokeWidth={1.5} aria-hidden />
        {t("printSlip")}
      </Button>
      {cancel && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button variant="outline" size="sm">
              {t("moreActions")}
              <ChevronDown strokeWidth={1.5} aria-hidden />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-48 rounded-lg border border-border bg-background p-1 text-sm shadow-lg">
              <DropdownMenu.Item
                className="flex h-9 cursor-default items-center rounded-md px-2 text-danger outline-none data-highlighted:bg-muted"
                onSelect={() => {
                  setError(undefined);
                  setReasonError(undefined);
                  setCancelling(true);
                }}
              >
                {t("cancelOrder")}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      {next && (
        <Button size="sm" disabled={change.isPending} onClick={() => run(next)}>
          {change.isPending && !cancelling ? t("saving") : t(`next.${next}`)}
        </Button>
      )}
      {error && !cancelling && (
        <p role="alert" className="basis-full text-danger sm:text-right">
          {error}
        </p>
      )}

      {cancelling && (
        <Suspense fallback={null}>
          <ConfirmDialog
            open={cancelling}
            onOpenChange={(o) => !change.isPending && setCancelling(o)}
            title={t("cancelTitle", { number })}
            consequence={`${t("cancelConsequence")}${paid ? ` ${t("cancelRefund")}` : ""}`}
            confirmLabel={change.isPending ? t("saving") : t("cancelConfirm")}
            onConfirm={confirmCancel}
            pending={change.isPending}
            error={cancelling ? error : undefined}
          >
            <Field id={reasonId} label={t("reason")} help={t("reasonHelp")} error={reasonError}>
              <textarea
                {...fieldAria(reasonId, reasonError, true)}
                rows={3}
                maxLength={REASON_MAX}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setReasonError(undefined);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:border-destructive"
              />
            </Field>
          </ConfirmDialog>
        </Suspense>
      )}
    </>
  );
}
