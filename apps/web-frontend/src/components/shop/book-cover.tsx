import { BookOpen } from "lucide-react";
import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * §11.5 cover tile: the cover centred on a --neutral-50 3:4 tile with a soft shadow, so the grid stays uniform
 * whatever the cover's own ratio. `sizes` is the tile's rendered width; `preload` only for the page's LCP image.
 */
export function BookCover({
  src,
  alt,
  sizes,
  preload,
  className,
}: {
  src?: string;
  alt: string;
  sizes: string;
  preload?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("relative aspect-[3/4] overflow-hidden rounded-lg bg-neutral-50", className)}>
      {src ? (
        <div className="absolute inset-[9%]">
          <Image
            src={src}
            alt={alt}
            fill
            sizes={sizes}
            preload={preload}
            className="object-contain drop-shadow-[0_6px_14px_rgb(10_10_10/0.22)]"
          />
        </div>
      ) : (
        <BookOpen aria-label={alt} role="img" strokeWidth={1.5} className="absolute inset-0 m-auto size-10 text-neutral-500" />
      )}
    </div>
  );
}
