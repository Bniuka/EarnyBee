"use client";

import { useCallback, useState } from "react";
import { ALLOWED_VIDEO_MIME_TYPES } from "@/lib/google-drive";

export interface GoogleDrivePickedFile {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
  accessToken: string;
}

interface GoogleDrivePickerButtonProps {
  onSelect: (file: GoogleDrivePickedFile) => void;
  onError?: (message: string) => void;
  disabled?: boolean;
  className?: string;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: {
              access_token?: string;
              error?: string;
            }) => void;
          }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
        };
      };
      picker?: {
        DocsView: new (viewId?: unknown) => {
          setIncludeFolders: (v: boolean) => unknown;
          setMimeTypes: (mimes: string) => unknown;
        };
        ViewId: { DOCS_VIDEOS: unknown };
        PickerBuilder: new () => {
          addView: (view: unknown) => unknown;
          setOAuthToken: (token: string) => unknown;
          setDeveloperKey: (key: string) => unknown;
          setTitle: (title: string) => unknown;
          setCallback: (
            cb: (data: {
              action?: string;
              docs?: Array<{
                id?: string;
                name?: string;
                mimeType?: string;
                sizeBytes?: number;
              }>;
            }) => void
          ) => unknown;
          build: () => { setVisible: (visible: boolean) => void };
        };
        Action: { PICKED: string };
      };
    };
    gapi?: {
      load: (api: string, cb: () => void) => void;
    };
  }
}

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

/**
 * Reusable "Pick from Google Drive" button for Phase 2 UI.
 * Opens the official Google Drive Picker restricted strictly to video files
 * (MP4, MOV, WebM, MKV) and returns { fileId, name, mimeType, accessToken }.
 */
export function GoogleDrivePickerButton({
  onSelect,
  onError,
  disabled = false,
  className,
}: GoogleDrivePickerButtonProps) {
  const [loading, setLoading] = useState(false);

  const handleOpenPicker = useCallback(async () => {
    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_API_KEY;

    if (!clientId || !apiKey) {
      onError?.(
        "Google Drive Picker is not configured yet (missing NEXT_PUBLIC_GOOGLE_CLIENT_ID or NEXT_PUBLIC_GOOGLE_API_KEY)."
      );
      return;
    }

    setLoading(true);
    try {
      await Promise.all([
        loadScriptOnce("https://accounts.google.com/gsi/client"),
        loadScriptOnce("https://apis.google.com/js/api.js"),
      ]);

      await new Promise<void>((resolve, reject) => {
        if (!window.gapi) {
          reject(new Error("Google API loader unavailable."));
          return;
        }
        window.gapi.load("picker", () => resolve());
      });

      const oauth2 = window.google?.accounts?.oauth2;
      const pickerNs = window.google?.picker;
      if (!oauth2 || !pickerNs) {
        throw new Error("Google Drive Picker failed to initialize.");
      }

      const tokenClient = oauth2.initTokenClient({
        client_id: clientId,
        scope: "https://www.googleapis.com/auth/drive.readonly",
        callback: (tokenResp) => {
          setLoading(false);
          if (tokenResp.error || !tokenResp.access_token) {
            onError?.("Google sign-in was cancelled or denied.");
            return;
          }

          const accessToken = tokenResp.access_token;
          const videoView = new pickerNs.DocsView(pickerNs.ViewId.DOCS_VIDEOS);
          videoView.setIncludeFolders(true);
          videoView.setMimeTypes(ALLOWED_VIDEO_MIME_TYPES.join(","));

          const builder = new pickerNs.PickerBuilder();
          builder.addView(videoView);
          builder.setOAuthToken(accessToken);
          builder.setDeveloperKey(apiKey);
          builder.setTitle("Select a video from Google Drive");
          builder.setCallback((data) => {
            if (data.action === pickerNs.Action.PICKED && data.docs?.[0]) {
              const doc = data.docs[0];
              if (!doc.id || !doc.mimeType) {
                onError?.("Selected Drive item is missing file details.");
                return;
              }
              onSelect({
                fileId: doc.id,
                name: doc.name ?? "Google Drive Video",
                mimeType: doc.mimeType,
                sizeBytes: doc.sizeBytes,
                accessToken,
              });
            }
          });
          builder.build().setVisible(true);
        },
      });

      tokenClient.requestAccessToken({ prompt: "" });
    } catch (err) {
      setLoading(false);
      onError?.(
        err instanceof Error ? err.message : "Could not open Google Drive Picker."
      );
    }
  }, [onError, onSelect]);

  return (
    <button
      type="button"
      onClick={handleOpenPicker}
      disabled={disabled || loading}
      className={
        className ??
        "inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-900 shadow-xs transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"
      }
    >
      {loading ? "Opening Google Drive..." : "Pick from Google Drive"}
    </button>
  );
}
