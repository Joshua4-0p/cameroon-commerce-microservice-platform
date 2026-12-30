"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Children, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const smooth = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/**
 * Native scroll-snap row (swipe on touch, no library). `dots` under full-width slides (hero), or a progress bar
 * with previous/next buttons (product rows). Items are server-rendered and passed as children.
 */
export function Carousel({
  children,
  label,
  indicator,
  itemClassName,
}: {
  children: React.ReactNode;
  label: string;
  indicator: "dots" | "progress";
  itemClassName: string;
}) {
  const t = useTranslations("home.hero");
  const items = Children.toArray(children);
  const ref = useRef<HTMLUListElement>(null);
  const [pos, setPos] = useState({ index: 0, progress: 0, visible: 1 });

  const onScroll = () => {
    const el = ref.current;
    if (!el || el.clientWidth === 0) return; // hidden tab panel
    const max = el.scrollWidth - el.clientWidth;
    setPos({
      index: Math.round(el.scrollLeft / el.clientWidth),
      progress: max > 0 ? el.scrollLeft / max : 0,
      visible: el.clientWidth / el.scrollWidth,
    });
  };
  // Measure once shown and on resize (a tab panel has no width until it is selected).
  useEffect(() => {
    const ro = new ResizeObserver(onScroll);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const go = (left: number) => ref.current?.scrollTo({ left, behavior: smooth() });
  const page = (dir: 1 | -1) => ref.current && go(ref.current.scrollLeft + dir * ref.current.clientWidth);

  return (
    <div role="region" aria-roledescription="carousel" aria-label={label}>
      <ul
        ref={ref}
        onScroll={onScroll}
        className="flex snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain scrollbar-none md:gap-6"
      >
        {items.map((child, i) => (
          <li key={i} className={cn("shrink-0 snap-start", itemClassName)}>
            {child}
          </li>
        ))}
      </ul>
      {indicator === "dots" ? (
        <div className="mt-4 flex justify-center gap-1">
          {items.map((_, i) => (
            <button
              key={i}
              type="button"
              aria-label={t("slide", { n: i + 1, total: items.length })}
              aria-current={pos.index === i}
              onClick={() => ref.current && go(i * ref.current.clientWidth)}
              className="flex size-8 items-center justify-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              <span className={cn("block size-2.5 rounded-full transition-colors", pos.index === i ? "bg-black" : "bg-neutral-200")} />
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-6 flex items-center gap-4">
          <div aria-hidden className="relative h-0.5 flex-1 overflow-hidden rounded-full bg-neutral-200">
            <div
              className="absolute inset-y-0 rounded-full bg-black"
              style={{ width: `${pos.visible * 100}%`, left: `${pos.progress * (1 - pos.visible) * 100}%` }}
            />
          </div>
          <div className="hidden gap-2 md:flex">
            <ArrowButton label={t("prev")} onClick={() => page(-1)}>
              <ChevronLeft strokeWidth={1.5} />
            </ArrowButton>
            <ArrowButton label={t("next")} onClick={() => page(1)}>
              <ChevronRight strokeWidth={1.5} />
            </ArrowButton>
          </div>
        </div>
      )}
    </div>
  );
}

function ArrowButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex size-10 items-center justify-center rounded-full border border-border outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5"
    >
      {children}
    </button>
  );
}

/** Tabs over carousels (§11.4 sections 4 and 7). Hidden panels stay in the HTML; their lazy covers do not load. */
export function TabbedCarousel({ label, tabs }: { label: string; tabs: { label: string; content: React.ReactNode[] }[] }) {
  const id = useId();
  const [active, setActive] = useState(0);
  return (
    <div>
      <div role="tablist" aria-label={label} className="mb-8 flex flex-wrap justify-center gap-x-6 gap-y-2">
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            id={`${id}-tab-${i}`}
            type="button"
            role="tab"
            aria-selected={active === i}
            aria-controls={`${id}-panel-${i}`}
            onClick={() => setActive(i)}
            className={cn(
              "border-b-2 pb-1 text-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:text-xl",
              active === i ? "border-brand-500 text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div key={tab.label} id={`${id}-panel-${i}`} role="tabpanel" aria-labelledby={`${id}-tab-${i}`} hidden={active !== i}>
          <Carousel label={tab.label} indicator="progress" itemClassName="w-[calc((100%-16px)/2)] md:w-[calc((100%-72px)/4)]">
            {tab.content}
          </Carousel>
        </div>
      ))}
    </div>
  );
}
