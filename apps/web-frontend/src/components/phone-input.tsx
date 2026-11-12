"use client";

import type * as React from "react";
import { cn } from "@/lib/utils";
import { formatPhone, phoneDigits } from "@/lib/phone";

/** U3: fixed "+237" prefix, the user types the 9 national digits. `value`/`onChange` carry digits only. */
export function PhoneInput({
  value,
  onChange,
  className,
  ...props
}: Omit<React.ComponentProps<"input">, "value" | "onChange" | "type"> & { value: string; onChange: (digits: string) => void }) {
  return (
    <div
      className={cn(
        "flex h-11 w-full items-center rounded-md border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40 has-aria-invalid:border-destructive",
        className,
      )}
    >
      <span className="border-r border-border px-3 text-base text-muted-foreground select-none" aria-hidden="true">
        +237
      </span>
      <input
        {...props}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        placeholder="6 71 23 45 67"
        value={formatPhone(value ?? "")}
        onChange={(e) => onChange(phoneDigits(e.target.value))}
        className="h-full min-w-0 flex-1 bg-transparent px-3 text-base outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}
