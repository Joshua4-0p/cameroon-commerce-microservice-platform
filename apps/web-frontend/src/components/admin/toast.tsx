"use client";

import { useSyncExternalStore } from "react";

// One toast at a time for the whole admin (§11.6 "Toasts confirm every save"). It lives in the shell, so a toast
// survives a client navigation (e.g. create -> edit page). Errors still go next to their field, never only here.
let message = "";
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(text: string) {
  message = text;
  clearTimeout(timer);
  timer = setTimeout(() => {
    message = "";
    emit();
  }, 4000);
  emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Rendered once by AdminShell. */
export function Toaster() {
  const text = useSyncExternalStore(
    subscribe,
    () => message,
    () => "",
  );
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex justify-center px-4 print:hidden">
      {text && <p className="rounded-full bg-black px-4 py-2 text-sm text-white shadow-lg">{text}</p>}
    </div>
  );
}
