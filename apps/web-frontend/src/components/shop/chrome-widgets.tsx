"use client";

import { ArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

/** Centre of the announcement bar: rotates every 5 s (static when the user prefers reduced motion). */
export function RotatingMessage({ messages }: { messages: string[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setI((n) => (n + 1) % messages.length), 5000);
    return () => clearInterval(id);
  }, [messages.length]);
  return <p className="truncate text-center">{messages[i]}</p>;
}

/** Round back-to-top button, bottom-right, shown once the user has scrolled a screen down. */
export function BackToTop() {
  const t = useTranslations("footer");
  const [show, setShow] = useState(false);
  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > window.innerHeight);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!show) return null;
  return (
    <button
      type="button"
      aria-label={t("backToTop")}
      onClick={() => window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
      className="fixed right-4 bottom-4 z-30 flex size-12 items-center justify-center rounded-full bg-white text-black shadow-lg outline-none ring-1 ring-border focus-visible:ring-[3px] focus-visible:ring-ring md:right-8 md:bottom-8 [&_svg]:size-5"
    >
      <ArrowUp strokeWidth={1.5} />
    </button>
  );
}

/** Footer newsletter form. No subscription backend yet: it confirms nothing is sent (ponytail: wire in Phase 11). */
export function NewsletterForm() {
  const t = useTranslations("footer");
  const [note, setNote] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setNote(t("newsletterSoon"));
      }}
      className="flex flex-col gap-3"
    >
      <div className="flex rounded-full bg-white p-1">
        <input
          type="email"
          required
          autoComplete="email"
          aria-label={t("email")}
          placeholder={t("emailPlaceholder")}
          className="min-w-0 flex-1 rounded-full bg-transparent px-4 text-base text-black outline-none placeholder:text-neutral-500 focus-visible:ring-[3px] focus-visible:ring-ring"
        />
        <button
          type="submit"
          className="h-10 shrink-0 rounded-full bg-brand-500 px-5 text-sm font-medium text-black outline-none hover:bg-brand-600 focus-visible:ring-[3px] focus-visible:ring-white"
        >
          {t("subscribe")}
        </button>
      </div>
      <label className="flex items-start gap-2 text-[13px] text-white/80">
        <input type="checkbox" required className="mt-0.5 size-4 accent-brand-500" />
        {t("consent")}
      </label>
      <p role="status" className="text-[13px] text-white/80">
        {note}
      </p>
    </form>
  );
}
