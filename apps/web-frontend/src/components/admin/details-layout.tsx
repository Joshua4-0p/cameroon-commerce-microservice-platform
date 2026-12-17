import { ArrowLeft } from "lucide-react";
import Link from "next/link";

// §11.6 details page layout: back arrow + title + status badges (+ actions), then two columns of cards. No client
// state: server pages import this module directly; client editors get it through details.tsx.

export function DetailsHeader({
  backHref,
  backLabel,
  title,
  badges,
  actions,
}: {
  backHref: string;
  backLabel: string;
  title: string;
  badges?: React.ReactNode;
  /** The page's actions, top-right (an order: the next step as the primary button, then "More actions"). */
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3">
      <Link
        href={backHref}
        aria-label={backLabel}
        title={backLabel}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-background outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5"
      >
        <ArrowLeft strokeWidth={1.5} />
      </Link>
      <h1 className="min-w-0 truncate text-2xl">{title}</h1>
      <div className="flex shrink-0 flex-wrap gap-2">{badges}</div>
      {actions && <div className="flex flex-wrap items-center gap-2 sm:ml-auto">{actions}</div>}
    </div>
  );
}

/** Main column (wide cards) + side column (Status, Category, ...); one column below xl (tablet). */
export function DetailsColumns({ main, side }: { main: React.ReactNode; side: React.ReactNode }) {
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-6">{main}</div>
      <div className="flex min-w-0 flex-col gap-6">{side}</div>
    </div>
  );
}
