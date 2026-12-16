import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createR2PresignedUrl,
  isR2Configured,
  toR2StoragePath,
} from "@/lib/storage/r2";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const uploadUrlSchema = z.object({
  storagePath: z.string().trim().min(1).max(300),
  contentType: z
    .string()
    .trim()
    .regex(/^video\/[a-z0-9.+-]+$/i, "Content type must be a valid video MIME type."),
});

/**
 * POST /api/projects/upload-url
 * Returns a direct browser PUT presigned URL for Cloudflare R2 when configured
 * ($0 egress, bypasses Vercel body size limits and Supabase 5GB egress cap),
 * or signals `provider: "supabase"` fallback if R2 env vars are not set yet.
 */
export async function POST(request: Request) {
  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "You must be signed in to upload." },
      { status: 401 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = uploadUrlSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid upload request.",
      },
      { status: 400 }
    );
  }

  // Enforce private user folder prefix (never allow path traversal)
  const cleanRel = parsed.data.storagePath.replace(/^\/+/, "");
  if (
    !cleanRel.startsWith(`${user.id}/`) ||
    cleanRel.includes("..")
  ) {
    return NextResponse.json(
      {
        error: "INVALID_STORAGE_PATH",
        message: "Upload path must be inside your private user folder.",
      },
      { status: 403 }
    );
  }

  if (!isR2Configured()) {
    return NextResponse.json(
      {
        provider: "supabase",
        storagePath: cleanRel,
        uploadUrl: null,
      },
      { status: 200 }
    );
  }

  const r2ObjectKey = `sources/${cleanRel}`;
  const uploadUrl = createR2PresignedUrl({
    method: "PUT",
    objectKey: r2ObjectKey,
    contentType: parsed.data.contentType,
    expiresInSeconds: 3600,
  });

  return NextResponse.json(
    {
      provider: "r2",
      storagePath: toR2StoragePath(r2ObjectKey),
      uploadUrl,
    },
    { status: 200 }
  );
}
