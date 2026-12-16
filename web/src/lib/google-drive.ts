import type { SupabaseClient } from "@supabase/supabase-js";
import { isR2Configured, uploadBufferToR2 } from "@/lib/storage/r2";

export const ALLOWED_VIDEO_MIME_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
] as const;

export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

/** Maximum duration (in seconds) allowed for normal direct video uploads: 10 minutes. */
export const MAX_NORMAL_UPLOAD_DURATION_SECONDS = 600;

const MIME_TO_EXT: Record<AllowedVideoMimeType, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-matroska": ".mkv",
};

export function isAllowedVideoMimeType(mime: string): mime is AllowedVideoMimeType {
  return (ALLOWED_VIDEO_MIME_TYPES as readonly string[]).includes(
    mime.trim().toLowerCase()
  );
}

export function extensionForVideoMime(mime: AllowedVideoMimeType): string {
  return MIME_TO_EXT[mime];
}

export interface GoogleDriveVideoMeta {
  fileId: string;
  name: string;
  mimeType: AllowedVideoMimeType;
  sizeBytes: number;
  durationSeconds: number | null;
}

const DRIVE_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{10,80}$/;

/**
 * Accepts either a raw Google Drive file ID (from Google Picker)
 * or a Google Drive share URL and returns the validated file ID.
 */
export function parseGoogleDriveFileId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (DRIVE_FILE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  try {
    const url = new URL(trimmed);
    const host = url.hostname.toLowerCase();
    if (host !== "drive.google.com" && host !== "docs.google.com") {
      return null;
    }

    const fileMatch = url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,80})/);
    if (fileMatch) return fileMatch[1];

    const idParam = url.searchParams.get("id");
    if (idParam && DRIVE_FILE_ID_REGEX.test(idParam)) return idParam;
  } catch {
    return null;
  }

  return null;
}

/**
 * Fetches metadata for a file selected via Google Drive Picker using the
 * user's short-lived Google OAuth access token. Rejects non-video files.
 */
export async function fetchGoogleDriveVideoMetadata(
  fileId: string,
  accessToken: string
): Promise<GoogleDriveVideoMeta> {
  const metaUrl = new URL(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  );
  metaUrl.searchParams.set("fields", "id,name,mimeType,size,videoMediaMetadata");
  metaUrl.searchParams.set("supportsAllDrives", "true");

  const res = await fetch(metaUrl.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error(
      "Google Drive access denied or expired. Please click 'Pick from Google Drive' again."
    );
  }
  if (res.status === 404) {
    throw new Error("The selected Google Drive file could not be found.");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Failed to read Google Drive file metadata (HTTP ${res.status}): ${text.slice(0, 200)}`
    );
  }

  const data = (await res.json()) as {
    id?: string;
    name?: string;
    mimeType?: string;
    size?: string;
    videoMediaMetadata?: { durationMillis?: string };
  };

  const mimeType = (data.mimeType ?? "").trim().toLowerCase();
  if (!isAllowedVideoMimeType(mimeType)) {
    throw new Error(
      `Unsupported Google Drive file type "${mimeType || "unknown"}". Only MP4, MOV, WebM, and MKV videos are allowed.`
    );
  }

  const durationMs = data.videoMediaMetadata?.durationMillis
    ? Number(data.videoMediaMetadata.durationMillis)
    : NaN;
  const durationSeconds =
    Number.isFinite(durationMs) && durationMs > 0
      ? Math.round(durationMs / 1000)
      : null;

  return {
    fileId: data.id ?? fileId,
    name: data.name ?? `drive-video${extensionForVideoMime(mimeType)}`,
    mimeType,
    sizeBytes: Number(data.size ?? 0),
    durationSeconds,
  };
}

/**
 * Downloads the chosen Google Drive video using the user's Picker OAuth token
 * and uploads it directly into the user's private Supabase `sources` bucket
 * (`{userId}/{projectId}/source.{ext}`), so OAuth tokens are never stored in DB.
 */
export async function copyGoogleDriveVideoToSourcesBucket(
  supabase: SupabaseClient,
  params: {
    userId: string;
    projectId: string;
    fileId: string;
    mimeType: AllowedVideoMimeType;
    accessToken: string;
  }
): Promise<string> {
  const downloadUrl = new URL(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(params.fileId)}`
  );
  downloadUrl.searchParams.set("alt", "media");
  downloadUrl.searchParams.set("supportsAllDrives", "true");

  const driveRes = await fetch(downloadUrl.toString(), {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
    },
    cache: "no-store",
  });

  if (!driveRes.ok || !driveRes.body) {
    throw new Error(
      `Failed to download video from Google Drive (HTTP ${driveRes.status}).`
    );
  }

  const ext = extensionForVideoMime(params.mimeType);
  const storagePath = `${params.userId}/${params.projectId}/source${ext}`;
  const buffer = Buffer.from(await driveRes.arrayBuffer());

  if (isR2Configured()) {
    return uploadBufferToR2({
      objectKey: `sources/${storagePath}`,
      body: buffer,
      contentType: params.mimeType,
    });
  }

  const { error: uploadError } = await supabase.storage
    .from("sources")
    .upload(storagePath, buffer, {
      contentType: params.mimeType,
      upsert: true,
    });

  if (uploadError) {
    throw new Error(
      `Failed to store Google Drive video in Supabase Storage: ${uploadError.message}`
    );
  }

  return storagePath;
}
