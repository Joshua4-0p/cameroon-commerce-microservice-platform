"use client";

import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { type ReactNode, useRef } from "react";
import { cn } from "@/lib/utils";

// Slide-in panel (drawer) on Radix Dialog: focus trap, Esc to close, scroll lock. Also used as a centred modal.
export const Sheet = Dialog.Root;
export const SheetTrigger = Dialog.Trigger;
export const SheetClose = Dialog.Close;

export function SheetContent({
  side = "left",
  title,
  closeLabel,
  className,
  children,
}: {
  side?: "left" | "right" | "center";
  title: string;
  closeLabel: string;
  className?: string;
  children: ReactNode;
}) {
  // A sheet opened from code (the cart drawer after "Add to cart", controlled sheets) has no Trigger, so Radix has
  // nothing to give the focus back to on close: remember what had it when the sheet opened.
  const returnTo = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <Dialog.Content
        aria-describedby={undefined}
        onOpenAutoFocus={() => void (returnTo.current = document.activeElement as HTMLElement | null)}
        onCloseAutoFocus={(e) => {
          const el = returnTo.current;
          if (el?.isConnected && el !== document.body) {
            e.preventDefault();
            el.focus();
          }
        }}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-background p-6 shadow-lg outline-none duration-200 ease-out data-[state=open]:animate-in",
          side === "left" && "inset-y-0 left-0 w-72 max-w-[85vw] data-[state=open]:slide-in-from-left",
          side === "right" && "inset-y-0 right-0 w-80 max-w-[85vw] data-[state=open]:slide-in-from-right",
          side === "center" &&
            "top-1/2 left-1/2 w-[calc(100%-32px)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg data-[state=open]:fade-in-0",
          className,
        )}
      >
        <div className="flex items-center justify-between gap-4">
          <Dialog.Title className="text-lg">{title}</Dialog.Title>
          <Dialog.Close
            aria-label={closeLabel}
            className="rounded-full p-2 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5"
          >
            <X strokeWidth={1.5} />
          </Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  );
}
