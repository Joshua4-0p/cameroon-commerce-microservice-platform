// Admin only (the root contracts entry bundles zod, which the admin forms load anyway).
import { IMAGE_CONTENT_TYPES, IMAGE_UPLOAD_FOLDERS, type ImageFolder, type SignUploadResponse } from "@repo/contracts";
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

/**
 * Presigned POST straight to S3 (R7): the gateway signs, the browser sends the file with every signed field and the
 * file last, and reports progress (0..1). Resolves with the public URL to store on the book or category.
 */
export async function uploadImage(file: File, folder: ImageFolder, onProgress: (p: number) => void): Promise<string> {
  const sign = await api<SignUploadResponse>("/admin/uploads/sign", { method: "POST", body: { folder, contentType: file.type } });
  const form = new FormData();
  for (const [k, v] of Object.entries(sign.fields)) form.append(k, v);
  form.append("file", file);
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", sign.url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new UploadError(`S3 ${xhr.status}`)));
    xhr.onerror = () => reject(new UploadError("network"));
    xhr.send(form);
  });
  onProgress(1);
  return sign.publicUrl;
}

/** Moves one item (image reorder by drag or arrows); out-of-range moves return the list unchanged. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}
