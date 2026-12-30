"use client";

import { ZoomIn } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { BookCover } from "@/components/shop/book-cover";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

const MAIN_SIZES = "(min-width: 1024px) 560px, 92vw";

/** §11.5 gallery: front cover first, thumbnails when there are more images, click to enlarge (lightbox). */
export function CoverGallery({ images, title }: { images: string[]; title: string }) {
  const t = useTranslations("catalog");
  const [i, setI] = useState(0);
  const src = images[i];
  const alt = i === 0 ? t("coverOf", { title }) : t("imageN", { n: i + 1, title });
  return (
    <div className="flex flex-col gap-4">
      {src ? (
        <Sheet>
          <SheetTrigger aria-label={t("zoom")} className="group relative block cursor-zoom-in rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            <BookCover src={src} alt={alt} sizes={MAIN_SIZES} preload={i === 0} />
            <ZoomIn strokeWidth={1.5} aria-hidden className="absolute right-4 bottom-4 size-6 opacity-60 group-hover:opacity-100" />
          </SheetTrigger>
          <SheetContent side="center" title={title} closeLabel={t("close")} className="max-w-3xl">
            <div className="relative h-[75dvh]">
              <Image src={src} alt={alt} fill sizes="(min-width: 768px) 720px, 92vw" className="object-contain" />
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <BookCover alt={t("coverOf", { title })} sizes={MAIN_SIZES} />
      )}
      {images.length > 1 && (
        <ul className="flex gap-3">
          {images.map((img, n) => (
            <li key={img} className="w-20">
              <button
                type="button"
                aria-label={n === 0 ? t("coverOf", { title }) : t("imageN", { n: n + 1, title })}
                aria-pressed={n === i}
                onClick={() => setI(n)}
                className={cn("block w-full rounded-lg outline-none ring-offset-2 focus-visible:ring-[3px] focus-visible:ring-ring", n === i && "ring-2 ring-black")}
              >
                <BookCover src={img} alt="" sizes="80px" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
