"use client";

import { lazy, Suspense, useState } from "react";
import type { MenuProps } from "@/components/ui/dropdown-menu";

const load = () => import("@/components/ui/dropdown-menu");
const Menu = lazy(load);

/**
 * U1: Radix DropdownMenu (~25 KB gz) is not in the first load. Until the first click the trigger is a plain button
 * (hover or focus starts the download); the click mounts the Radix menu already open.
 */
export function DeferredMenu(props: MenuProps) {
  const [on, setOn] = useState(false);
  const button = (
    <button
      type="button"
      {...props.triggerProps}
      aria-haspopup="menu"
      aria-expanded={false}
      onPointerEnter={() => void load()}
      onFocus={() => void load()}
      onClick={() => setOn(true)}
    >
      {props.trigger}
    </button>
  );
  return on ? <Suspense fallback={button}>{<Menu {...props} />}</Suspense> : button;
}
