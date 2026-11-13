"use client";

import { Minus, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ComingSoonButton } from "@/components/shop/coming-soon";
import { StockBadge } from "@/components/shop/stock-badge";
import { buttonVariants } from "@/components/ui/button";
import { type Chip, chips, type Edition, editionPrice, initialEdition, stockStatus, withEdition } from "@/lib/edition";
import { formatXaf } from "@/lib/format";
import { cn } from "@/lib/utils";

/** ponytail: the cart (Phase 5) re-checks stock; this only keeps the stepper sensible. */
const MAX_QTY = 10;

/**
 * §11.5 edition picker: format chips × language chips; price, ISBN and stock badge follow the selected edition,
 * which is kept in the URL (`?edition=<isbn>`) so it can be shared. Chips leading to an out-of-stock edition are
 * disabled. Add to cart (orange) + Buy now (black) wait for the cart (Phase 5).
 */
export function EditionPicker({
  basePriceXaf,
  editions,
  initialIsbn,
  languageLabels,
}: {
  basePriceXaf: number;
  editions: Edition[];
  initialIsbn?: string;
  languageLabels: Record<string, string>;
}) {
  const t = useTranslations("catalog");
  const [isbn, setIsbn] = useState(() => initialEdition(editions, initialIsbn)?.isbn13);
  const [qty, setQty] = useState(1);
  const current = editions.find((e) => e.isbn13 === isbn) ?? editions[0];
  if (!current) return <p className="text-danger">{t("unavailable")}</p>;

  const select = (e: Edition) => {
    setIsbn(e.isbn13);
    setQty(1);
    window.history.replaceState(null, "", withEdition(window.location.search, e.isbn13));
  };
  const status = stockStatus(current.stockAvailable, current.lowStockThreshold);
  const out = status.kind === "out";
  const max = Math.max(1, Math.min(MAX_QTY, current.stockAvailable));

  return (
    <div className="flex flex-col gap-6">
      <p className="text-[28px] leading-none" aria-live="polite">
        {formatXaf(editionPrice(basePriceXaf, current))}
      </p>
      <ChipGroup legend={t("format")} chips={chips(editions, current, "format")} label={(v) => t(`formats.${v}`)} onSelect={select} />
      <ChipGroup legend={t("language")} chips={chips(editions, current, "language")} label={(v) => languageLabels[v] ?? v.toUpperCase()} onSelect={select} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <StockBadge status={status} />
        <p className="text-sm text-muted-foreground">
          {t("isbn")} {current.isbn13}
        </p>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div role="group" aria-label={t("quantity")} className="flex h-12 w-fit items-center rounded-full border border-border">
          <StepButton label={t("decrease")} disabled={out || qty <= 1} onClick={() => setQty(qty - 1)}>
            <Minus strokeWidth={1.5} />
          </StepButton>
          <output aria-live="polite" className="w-8 text-center tabular-nums">
            {qty}
          </output>
          <StepButton label={t("increase")} disabled={out || qty >= max} onClick={() => setQty(qty + 1)}>
            <Plus strokeWidth={1.5} />
          </StepButton>
        </div>
        <ComingSoonButton disabled={out} className={cn(buttonVariants({ size: "lg" }), "w-full sm:w-auto sm:flex-1")}>
          {t("addToCart")}
        </ComingSoonButton>
      </div>
      <ComingSoonButton disabled={out} className={buttonVariants({ variant: "secondary", size: "lg" })}>
        {t("buyNow")}
      </ComingSoonButton>
    </div>
  );
}

function ChipGroup({
  legend,
  chips,
  label,
  onSelect,
}: {
  legend: string;
  chips: Chip<Edition>[];
  label: (value: string) => string;
  onSelect: (e: Edition) => void;
}) {
  const t = useTranslations("catalog");
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <button
            key={c.value}
            type="button"
            aria-pressed={c.selected}
            disabled={c.disabled}
            title={c.disabled ? t("stock.out") : undefined}
            onClick={() => onSelect(c.target)}
            className={cn(
              "h-10 rounded-full border px-4 text-sm font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring",
              c.selected ? "border-black bg-black text-white" : "border-border hover:border-black",
              c.disabled && "cursor-not-allowed text-neutral-500 line-through hover:border-border",
            )}
          >
            {label(c.value)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function StepButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-12 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-40 [&_svg]:size-4"
    >
      {children}
    </button>
  );
}
