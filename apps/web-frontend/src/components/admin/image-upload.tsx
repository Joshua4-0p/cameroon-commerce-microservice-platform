"use client";

import type { ImageFolder } from "@repo/contracts";
import { ChevronLeft, ChevronRight, ImagePlus, X } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiRequestError, errorKey } from "@/lib/api";
import { checkImage, moveItem, uploadImage } from "@/lib/upload";
import { cn } from "@/lib/utils";

interface Upload {
  id: number;
  name: string;
  progress: number;
  error?: string;
}

let seq = 0;
const iconBtn =
  "inline-flex size-8 items-center justify-center rounded-full bg-background/90 shadow outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-40 [&_svg]:size-4";

/**
 * Image upload widget (§11.6 Images card): drag and drop or choose files, straight to S3 with per-file progress,
 * then reorder (drag a thumbnail, or the arrow buttons) and remove. With max > 1 the first image is the front cover;
 * with max = 1 a new upload replaces the image. `onChange` takes an updater, since parallel uploads finish in any order.
 * `onBusyChange(true)` while files are uploading (block saving until then).
 */
export function ImageUpload({
  folder,
  value,
  onChange,
  max,
  label,
  help,
  onBusyChange,
}: {
  folder: ImageFolder;
  value: string[];
  onChange: (update: (urls: string[]) => string[]) => void;
  max: number;
  label: string;
  help: string;
  onBusyChange?: (busy: boolean) => void;
}) {
  const t = useTranslations("adminUpload");
  const te = useTranslations("errors");
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [hover, setHover] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const cancels = useRef(new Map<number, AbortController>());
  const multiple = max > 1;
  const running = uploads.filter((u) => !u.error).length;

  useEffect(() => onBusyChange?.(running > 0), [running, onBusyChange]);

  const patch = (id: number, p: Partial<Upload> | null) =>
    setUploads((list) => (p ? list.map((u) => (u.id === id ? { ...u, ...p } : u)) : list.filter((u) => u.id !== id)));

  function addFiles(files: File[]) {
    const room = multiple ? max - value.length - running : 1;
    files.slice(0, multiple ? files.length : 1).forEach((file, i) => {
      const id = ++seq;
      const bad = i >= room ? "tooMany" : checkImage(file, folder);
      setUploads((list) => [...list, { id, name: file.name, progress: 0, ...(bad && { error: t(bad, { max }) }) }]);
      if (bad) return;
      const cancel = new AbortController();
      cancels.current.set(id, cancel);
      uploadImage(file, folder, (progress) => patch(id, { progress }), cancel.signal)
        .then((url) => {
          onChange((urls) => (multiple ? [...urls, url] : [url]));
          patch(id, null);
        })
        .catch((e) => {
          if (cancel.signal.aborted) return; // cancelled: the row is already gone
          // a stalled upload times out (UploadError) and lands here too: "failed", and Save unblocks
          patch(id, { error: e instanceof ApiRequestError && e.status !== 403 ? te(errorKey(e)) : t(e instanceof ApiRequestError ? "forbidden" : "failed") });
        })
        .finally(() => cancels.current.delete(id));
    });
  }

  const onDropFiles = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return; // a thumbnail being reordered
    e.preventDefault();
    setHover(false);
    addFiles([...e.dataTransfer.files]);
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setHover(true);
        }}
        onDragLeave={() => setHover(false)}
        onDrop={onDropFiles}
        className={cn(
          "flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-border bg-muted/50 px-4 py-6 text-center transition-colors",
          hover && "border-brand-500 bg-brand-500/5",
        )}
      >
        <ImagePlus className="size-6 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        <p className="font-medium">{t(multiple ? "drop" : "dropOne")}</p>
        <input
          ref={input}
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/avif"
          multiple={multiple}
          tabIndex={-1}
          aria-hidden
          className="hidden"
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <Button type="button" variant="outline" size="sm" aria-describedby={`${inputId}-help`} title={label} onClick={() => input.current?.click()}>
          {t(multiple ? "choose" : "chooseOne")}
        </Button>
        <p id={`${inputId}-help`} className="text-muted-foreground">
          {help}
        </p>
      </div>

      {uploads.length > 0 && (
        <ul className="flex flex-col gap-2">
          {uploads.map((u) => (
            <li key={u.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2">
              <span className="min-w-0 flex-1 truncate">{u.name}</span>
              {u.error ? (
                <>
                  <span role="alert" className="text-danger">
                    {u.error}
                  </span>
                  <button type="button" className={iconBtn} aria-label={t("dismiss", { name: u.name })} onClick={() => patch(u.id, null)}>
                    <X strokeWidth={1.5} />
                  </button>
                </>
              ) : (
                <>
                  <progress value={u.progress} max={1} aria-label={t("uploading", { name: u.name })} className="h-2 w-32 accent-brand-500" />
                  <button
                    type="button"
                    className={iconBtn}
                    aria-label={t("cancel", { name: u.name })}
                    onClick={() => {
                      cancels.current.get(u.id)?.abort();
                      patch(u.id, null);
                    }}
                  >
                    <X strokeWidth={1.5} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {value.length > 0 && (
        <ol className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {value.map((url, i) => {
            const name = multiple && i === 0 ? t("frontCover") : t("imageN", { n: i + 1 });
            return (
              <li
                key={url}
                draggable={multiple}
                onDragStart={(e) => {
                  setDragging(i);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", String(i));
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => dragging !== null && e.preventDefault()}
                onDrop={(e) => {
                  if (dragging === null) return;
                  e.preventDefault();
                  const from = dragging;
                  onChange((urls) => moveItem(urls, from, i));
                  setDragging(null);
                }}
                className={cn("flex flex-col gap-1", multiple && "cursor-grab", dragging === i && "opacity-50")}
              >
                <div className="relative aspect-[3/4] overflow-hidden rounded-lg border border-border bg-neutral-50">
                  <Image src={url} alt={name} fill sizes="160px" className="object-contain p-1" />
                  <div className="absolute inset-x-1 bottom-1 flex justify-between">
                    {multiple ? (
                      <span className="flex gap-1">
                        <button type="button" className={iconBtn} disabled={i === 0} aria-label={t("moveEarlier", { name })} onClick={() => onChange((urls) => moveItem(urls, i, i - 1))}>
                          <ChevronLeft strokeWidth={1.5} />
                        </button>
                        <button
                          type="button"
                          className={iconBtn}
                          disabled={i === value.length - 1}
                          aria-label={t("moveLater", { name })}
                          onClick={() => onChange((urls) => moveItem(urls, i, i + 1))}
                        >
                          <ChevronRight strokeWidth={1.5} />
                        </button>
                      </span>
                    ) : (
                      <span />
                    )}
                    <button type="button" className={iconBtn} aria-label={t("remove", { name })} onClick={() => onChange((urls) => urls.filter((u) => u !== url))}>
                      <X strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
                <span className={cn("text-xs", i === 0 && multiple ? "font-medium" : "text-muted-foreground")}>{name}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
