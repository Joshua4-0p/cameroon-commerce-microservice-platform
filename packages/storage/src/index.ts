import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost, type PresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Every file the application stores lives in ONE S3 bucket, split by prefix:
 *   public/*   readable by anyone (bucket policy) - product & category images
 *   private/*  never public - read through short-lived presigned URLs or server-side
 */
const IMAGES = ["image/jpeg", "image/png", "image/webp", "image/avif"];
const MB = 1024 * 1024;

export const FOLDERS = {
  "public/products": { types: IMAGES, maxBytes: 5 * MB },
  "public/categories": { types: IMAGES, maxBytes: 2 * MB },
  "private/imports": { types: ["text/csv", "application/json"], maxBytes: 20 * MB },
  "private/import-reports": { types: ["text/csv"], maxBytes: 20 * MB },
  "private/delivery-proofs": { types: IMAGES, maxBytes: 5 * MB },
} as const;
export type Folder = keyof typeof FOLDERS;

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "text/csv": "csv",
  "application/json": "json",
};

export interface Upload extends PresignedPost {
  key: string;
  /** Final public URL for public/* keys, otherwise undefined. */
  publicUrl?: string;
}

export const S3_TIMEOUTS = { connectionTimeout: 5_000, requestTimeout: 60_000 };

export function createStorage(env: NodeJS.ProcessEnv = process.env) {
  const bucket = env.S3_BUCKET;
  if (!bucket) throw new Error("S3_BUCKET is not set");
  const region = env.AWS_REGION ?? "us-east-1";
  // Credentials: AWS SDK default chain (AWS_PROFILE locally, env vars or an IAM role in containers).
  // Timeouts (A-M5): a half-open connection must fail the call instead of stalling the import worker's one-at-a-time
  // queue until a restart. requestTimeout = no byte received for 60 s (not the total transfer time).
  const s3 = new S3Client({ region, requestHandler: S3_TIMEOUTS });
  const publicBase = (env.S3_PUBLIC_BASE_URL || `https://${bucket}.s3.${region}.amazonaws.com`).replace(/\/$/, "");

  const publicUrl = (key: string) => (key.startsWith("public/") ? `${publicBase}/${key}` : undefined);

  return {
    bucket,
    publicUrl,

    /**
     * Browser uploads straight to S3 with a presigned POST. S3 itself enforces the content type
     * and the size limit, so a tampered form cannot upload an executable or a 2 GB file.
     */
    async presignUpload(folder: Folder, contentType: string, expiresIn = 300): Promise<Upload> {
      const rule = FOLDERS[folder];
      if (!rule) throw new Error(`unknown folder ${folder}`);
      if (!(rule.types as readonly string[]).includes(contentType))
        throw new Error(`${contentType} is not allowed in ${folder}`);
      const key = `${folder}/${new Date().getUTCFullYear()}/${randomUUID()}.${EXT[contentType]}`;
      const post = await createPresignedPost(s3, {
        Bucket: bucket,
        Key: key,
        Expires: expiresIn,
        Fields: { "Content-Type": contentType },
        Conditions: [
          ["content-length-range", 1, rule.maxBytes],
          ["eq", "$Content-Type", contentType],
        ],
      });
      return { ...post, key, publicUrl: publicUrl(key) };
    },

    /** Temporary read link for private/* objects. With `filename` the browser saves the file instead of opening it. */
    presignDownload: (key: string, expiresIn = 300, filename?: string) =>
      getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          ...(filename && { ResponseContentDisposition: `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"` }),
        }),
        { expiresIn },
      ),

    /** Server-side read (e.g. the bulk-import worker streams the uploaded CSV). */
    async getObject(key: string) {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!res.Body) throw new Error(`empty object ${key}`);
      return res.Body;
    },

    /** Server-side write (e.g. the bulk-import error report). */
    put: (key: string, body: string | Uint8Array, contentType: string) =>
      s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType })),

    delete: (key: string) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })),
  };
}

export type Storage = ReturnType<typeof createStorage>;
