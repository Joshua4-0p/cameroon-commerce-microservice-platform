"use client";

import { DropdownMenu } from "radix-ui";
import type * as React from "react";

export type MenuProps = {
  /** Trigger contents and attributes; the trigger is a plain button until the menu is first opened. */
  trigger: React.ReactNode;
  triggerProps: React.ComponentProps<"button">;
  contentProps?: DropdownMenu.DropdownMenuContentProps;
  /** The menu body, built from the Radix parts passed in (they live in this lazily loaded chunk). */
  content: (M: typeof DropdownMenu) => React.ReactNode;
};

/** Radix DropdownMenu, mounted open. Loaded only through DeferredMenu (deferred-menu.tsx). */
export default function Menu({ trigger, triggerProps, contentProps, content }: MenuProps) {
  return (
    <DropdownMenu.Root defaultOpen>
      <DropdownMenu.Trigger {...triggerProps}>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} {...contentProps}>
          {content(DropdownMenu)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
