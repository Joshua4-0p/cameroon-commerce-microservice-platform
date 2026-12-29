import type { SignImportResponse, SignUploadResponse } from "@repo/contracts";
import { IMAGE_CONTENT_TYPES, IMAGE_UPLOAD_FOLDERS, IMPORT_MAX_BYTES, type ImageFolder } from "@repo/contracts/constants";
import { api } from "./api";

/**
 * Same type and size rules the gateway signs with (S3 enforces them); checked first so the user gets a clear
 * message. null = OK, else the message key (adminUpload.*).
 */
export function checkImage(file: { type: string; size: number }, folder: ImageFolder): "type" | "size" | null {
  if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(file.type)) return "type";
  if (file.size > IMAGE_UPLOAD_FOLDERS[folder].maxBytes) return "size";
  return null;
}

export class UploadError extends Error {}

/** A stalled S3 POST gives up after this (every other call is capped too), so the row shows its error and Save unblocks. */
export const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * Presigned POST straight to S3 (R7): the gateway signs, the browser sends the file with every signed field and the
 * file last, and reports progress (0..1). Resolves with the public URL to store on the book or category.
 * `signal` cancels it (the row's cancel button).
 */
export async function uploadImage(file: File, folder: ImageFolder, onProgress: (p: number) => void, signal?: AbortSignal): Promise<string> {
  const sign = await api<SignUploadResponse>("/admin/uploads/sign", { method: "POST", body: { folder, contentType: file.type } });
  await postToS3(sign, file, onProgress, signal);
  return sign.publicUrl;
}

/** Sends the file to S3 with a presigned POST form: every signed field, then the file last; progress 0..1. */
async function postToS3(sign: { url: string; fields: Record<string, string> }, file: File, onProgress: (p: number) => void, signal?: AbortSignal) {
  const form = new FormData();
  for (const [k, v] of Object.entries(sign.fields)) form.append(k, v);
  form.append("file", file);
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new UploadError("aborted"));
    const xhr = new XMLHttpRequest();
    xhr.open("POST", sign.url);
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.ontimeout = () => reject(new UploadError("timeout"));
    xhr.onabort = () => reject(new UploadError("aborted"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new UploadError(`S3 ${xhr.status}`)));
    xhr.onerror = () => reject(new UploadError("network"));
    xhr.send(form);
  });
  onProgress(1);
}

/**
 * Import files: the type comes from the extension, since Windows browsers report a CSV as
 * application/vnd.ms-excel (S3 checks the signed form field, not the file).
 */
const IMPORT_TYPES: Record<string, "text/csv" | "application/json"> = { csv: "text/csv", json: "application/json" };
const importType = (name: string) => IMPORT_TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];

/** Same rules as the signed import upload (CSV/JSON, 20 MB). null = OK, else the message key (adminImports.fileErrors.*). */
export function checkImportFile(file: { name: string; size: number }): "type" | "size" | "empty" | null {
  if (!file.name.includes(".") || !importType(file.name)) return "type";
  if (file.size === 0) return "empty";
  if (file.size > IMPORT_MAX_BYTES) return "size";
  return null;
}

/** Uploads an import file to private/imports/ and resolves with the key to send as `fileKey`. */
export async function uploadImportFile(file: File, onProgress: (p: number) => void): Promise<string> {
  const sign = await api<SignImportResponse>("/admin/imports/sign", { method: "POST", body: { contentType: importType(file.name) } });
  await postToS3(sign, file, onProgress);
  return sign.key;
}

/** Moves one item (image reorder by drag or arrows); out-of-range moves return the list unchanged. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}
