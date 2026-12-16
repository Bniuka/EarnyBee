/**
 * Downloads a remote clip MP4 without navigating to or opening the video URL in the browser.
 * Fetches as a Blob so the browser always honors the `download` filename via a same-origin
 * object URL, with a fallback anchor click if Blob fetch fails.
 */
export async function downloadClipFile(
  url: string,
  filename: string
): Promise<void> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  } catch {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noreferrer";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
}
