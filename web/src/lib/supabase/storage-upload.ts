import type { SupabaseClient } from "@supabase/supabase-js";

const TUS_CHUNK_SIZE_BYTES = 6 * 1024 * 1024; // 6 MB (required by Supabase Storage TUS)

function encodeTusMetadataValue(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function buildTusMetadataHeader(entries: Record<string, string>): string {
  return Object.entries(entries)
    .map(([key, val]) => `${key} ${encodeTusMetadataValue(val)}`)
    .join(",");
}

async function readStorageErrorMessage(
  res: Response,
  fallback: string
): Promise<string> {
  if (res.status === 413) {
    return "This video file is too large for direct storage upload (exceeds the Supabase Storage file size limit). Please compress the video or use a YouTube link / Google Drive.";
  }
  const text = (await res.text().catch(() => "")).trim();
  if (!text) return `${fallback} (HTTP ${res.status})`;
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: string };
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
  } catch {
    // Plain-text error body
  }
  return text.slice(0, 200);
}

async function uploadViaTusResumable(params: {
  supabaseUrl: string;
  anonKey: string;
  accessToken: string;
  bucket: string;
  objectPath: string;
  file: File;
  contentType: string;
  onProgress?: (percent: number) => void;
}): Promise<void> {
  const baseUrl = params.supabaseUrl.replace(/\/+$/, "");
  const createEndpoint = `${baseUrl}/storage/v1/upload/resumable`;

  const createRes = await fetch(createEndpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      apikey: params.anonKey,
      "Tus-Resumable": "1.0.0",
      "Upload-Length": String(params.file.size),
      "Upload-Metadata": buildTusMetadataHeader({
        bucketName: params.bucket,
        objectName: params.objectPath,
        contentType: params.contentType,
        cacheControl: "3600",
      }),
      "x-upsert": "false",
    },
  });

  if (!createRes.ok) {
    throw new Error(
      await readStorageErrorMessage(
        createRes,
        "Failed to start resumable video upload"
      )
    );
  }

  const rawLocation = createRes.headers.get("Location");
  if (!rawLocation) {
    throw new Error("Storage upload did not return an upload URL.");
  }

  const resolvedUrl = new URL(rawLocation, createEndpoint);
  if (baseUrl.startsWith("https://") && resolvedUrl.protocol === "http:") {
    resolvedUrl.protocol = "https:";
  }
  const uploadUrl = resolvedUrl.toString();

  let offset = 0;
  params.onProgress?.(0);

  while (offset < params.file.size) {
    const end = Math.min(offset + TUS_CHUNK_SIZE_BYTES, params.file.size);
    const chunk = params.file.slice(offset, end);

    const patchRes = await fetch(uploadUrl, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        apikey: params.anonKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": String(offset),
        "Content-Type": "application/offset+octet-stream",
      },
      body: chunk,
    });

    if (!patchRes.ok) {
      throw new Error(
        await readStorageErrorMessage(patchRes, "Failed while uploading video chunk")
      );
    }

    const nextOffsetHeader = patchRes.headers.get("Upload-Offset");
    const nextOffset = nextOffsetHeader ? Number(nextOffsetHeader) : end;
    offset = Number.isFinite(nextOffset) && nextOffset > offset ? nextOffset : end;

    params.onProgress?.(
      Math.min(100, Math.round((offset / params.file.size) * 100))
    );
  }
}

function uploadFileToPresignedUrl(params: {
  uploadUrl: string;
  file: File;
  contentType: string;
  onProgress?: (percent: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", params.uploadUrl, true);
    xhr.setRequestHeader("Content-Type", params.contentType);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        params.onProgress?.(
          Math.min(100, Math.round((evt.loaded / evt.total) * 100))
        );
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        params.onProgress?.(100);
        resolve();
      } else {
        reject(
          new Error(
            `Cloudflare R2 upload failed (HTTP ${xhr.status}). Ensure CORS allows PUT from ${window.location.origin}.`
          )
        );
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          `Network/CORS error while uploading video to Cloudflare R2. Ensure your R2 bucket CORS policy allows PUT from ${window.location.origin}.`
        )
      );
    };

    xhr.send(params.file);
  });
}

/**
 * Uploads a local PC video file directly from the browser:
 *  - Primary: Cloudflare R2 presigned PUT ($0 egress, no Supabase 5GB limit)
 *  - Fallback: Supabase Storage (`sources` bucket, TUS resumable for > 6 MB)
 * Returns the final `storagePath` to store on `projects.storage_path`
 * (`r2:sources/...` for R2, or `{userId}/...` for Supabase).
 */
export async function uploadVideoToSupabaseSources(params: {
  supabase: SupabaseClient;
  storagePath: string;
  file: File;
  contentType: string;
  onProgress?: (percent: number) => void;
}): Promise<string> {
  const { supabase, storagePath, file, contentType, onProgress } = params;

  // Prefer Cloudflare R2 direct presigned PUT when configured on the server
  try {
    const initRes = await fetch("/api/projects/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePath, contentType }),
    });
    if (initRes.ok) {
      const initData = (await initRes.json()) as {
        provider?: string;
        storagePath?: string;
        uploadUrl?: string | null;
      };
      if (initData.provider === "r2" && initData.uploadUrl && initData.storagePath) {
        onProgress?.(1);
        await uploadFileToPresignedUrl({
          uploadUrl: initData.uploadUrl,
          file,
          contentType,
          onProgress,
        });
        return initData.storagePath;
      }
    }
  } catch (r2Err) {
    // If R2 presigned upload itself failed (e.g. CORS misconfigured), surface the real error
    if (
      r2Err instanceof Error &&
      /Cloudflare R2/i.test(r2Err.message)
    ) {
      throw r2Err;
    }
  }

  if (file.size <= TUS_CHUNK_SIZE_BYTES) {
    onProgress?.(10);
    const { error } = await supabase.storage
      .from("sources")
      .upload(storagePath, file, {
        contentType,
        upsert: false,
      });
    if (error) {
      const msg = error.message || "Failed to upload video file to storage.";
      if (/413|too large|maximum allowed size/i.test(msg)) {
        throw new Error(
          "This video file exceeds the storage upload size limit. Please compress the video or use a YouTube link / Google Drive."
        );
      }
      throw new Error(msg);
    }
    onProgress?.(100);
    return storagePath;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (supabaseUrl && anonKey && session?.access_token) {
    await uploadViaTusResumable({
      supabaseUrl,
      anonKey,
      accessToken: session.access_token,
      bucket: "sources",
      objectPath: storagePath,
      file,
      contentType,
      onProgress,
    });
    return storagePath;
  }

  // Fallback if session token wasn't directly readable
  const { error } = await supabase.storage
    .from("sources")
    .upload(storagePath, file, {
      contentType,
      upsert: false,
    });
  if (error) {
    throw new Error(error.message || "Failed to upload video file to storage.");
  }
  onProgress?.(100);
  return storagePath;
}
