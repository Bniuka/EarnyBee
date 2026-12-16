import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createR2PresignedUrl,
  isR2Configured,
  isR2StoragePath,
} from "@/lib/storage/r2";

/**
 * Generates a short-lived signed URL for a clip video, preview, or thumbnail.
 * - `r2:...` paths are signed via Cloudflare R2 ($0 egress!).
 * - Legacy paths fall back cleanly to Supabase Storage (`clips` bucket).
 */
export async function signClipMediaUrl(
  supabase: SupabaseClient,
  storagePath: string | null | undefined,
  options?: {
    expiresInSeconds?: number;
    downloadFilename?: string;
  }
): Promise<string | null> {
  if (!storagePath) return null;
  const expires = options?.expiresInSeconds ?? 3600;

  if (isR2StoragePath(storagePath)) {
    if (!isR2Configured()) return null;
    try {
      return createR2PresignedUrl({
        method: "GET",
        objectKey: storagePath,
        expiresInSeconds: expires,
        downloadFilename: options?.downloadFilename,
      });
    } catch {
      return null;
    }
  }

  const { data } = await supabase.storage
    .from("clips")
    .createSignedUrl(
      storagePath,
      expires,
      options?.downloadFilename
        ? { download: options.downloadFilename }
        : undefined
    );
  return data?.signedUrl ?? null;
}
