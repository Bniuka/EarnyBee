import { EDITORIAL_MIX_PRESET } from "./planner";
import type { EditorialPreset } from "./types";

let loadedPromise: Promise<void> | null = null;
let fontsReadyFlag = false;

export function areEditorialMixFontsReady(): boolean {
  return fontsReadyFlag;
}

/**
 * Loads all bundled Editorial Mix TTF fonts from `/fonts/editorial-mix/` via the
 * FontFace API and awaits `document.fonts.ready` before any Canvas2D frame renders.
 */
export function loadEditorialMixFonts(
  preset: EditorialPreset = EDITORIAL_MIX_PRESET
): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.resolve();
  }
  if (fontsReadyFlag) {
    return Promise.resolve();
  }
  if (loadedPromise) {
    return loadedPromise;
  }

  loadedPromise = (async () => {
    const entries = Object.values(preset.fonts);
    await Promise.all(
      entries.map(async (spec) => {
        try {
          const url = `/fonts/editorial-mix/${spec.file}`;
          const face = new FontFace(spec.family, `url(${url}) format('truetype')`, {
            weight: String(spec.weight),
            style: spec.style,
          });
          const loaded = await face.load();
          document.fonts.add(loaded);
        } catch {
          // Fall back to CSS @font-face declaration if FontFace fails
        }
      })
    );
    await document.fonts.ready;
    fontsReadyFlag = true;
  })();

  return loadedPromise;
}
