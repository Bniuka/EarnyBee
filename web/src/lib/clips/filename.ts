/**
 * Builds a filesystem- and HTTP-safe MP4 download filename from a clip's title.
 * Falls back to `earnybee-clip.mp4` when the title is empty or has no usable characters.
 */
export function getClipDownloadFilename(
  title?: string | null,
  fallback = "earnybee-clip"
): string {
  const raw = (title ?? "").trim();
  const withoutExt = raw.replace(/\.mp4$/i, "");
  const sanitized = withoutExt
    // Strip characters disallowed on Windows/macOS/Linux or unsafe in Content-Disposition
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f;]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 100)
    .trim();

  const base = sanitized || fallback;
  return `${base}.mp4`;
}
