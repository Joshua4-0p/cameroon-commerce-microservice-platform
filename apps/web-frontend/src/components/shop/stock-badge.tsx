import { useTranslations } from "next-intl";
import type { StockStatus } from "@/lib/edition";
import { cn } from "@/lib/utils";

const tone = { in: "text-success", low: "text-warning", out: "text-danger" } as const;

/** "In stock" (green) / "Only N left" (amber) / "Out of stock" (red). Works in server and client components. */
export function StockBadge({ status, className }: { status: StockStatus; className?: string }) {
  const t = useTranslations("catalog.stock");
  return (
    <p className={cn("inline-flex items-center gap-2 text-sm font-medium", tone[status.kind], className)}>
      <span aria-hidden className="size-2 rounded-full bg-current" />
      {status.kind === "low" ? t("low", { count: status.left }) : t(status.kind)}
    </p>
  );
}
