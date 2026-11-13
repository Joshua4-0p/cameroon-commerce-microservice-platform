/**
 * Top of every admin page (§11.6): title left, the page's ONE primary action top-right (index shape: "Add book").
 * Index pages: <PageHeader title action={<Button>…</Button>} /> then a white card with the table or <EmptyState>.
 */
export function PageHeader({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl">{title}</h1>
        {description && <p className="mt-1 text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/** Index empty state (§11.6): illustration (an outline icon), one sentence, one button. */
export function EmptyState({ text, action, icon: Icon }: { text: string; action?: React.ReactNode; icon?: React.ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }> }) {
  return (
    <div className="flex flex-col items-center gap-4 px-6 py-16 text-center">
      {Icon && <Icon className="size-12 text-muted-foreground" strokeWidth={1} aria-hidden />}
      <p className="text-muted-foreground">{text}</p>
      {action}
    </div>
  );
}
