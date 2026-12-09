/**
 * Persisted user preference for the image generation model.
 *
 * Backed by `atomWithStorage` on Jotai's default store, so no Provider is
 * required. Storage is read after mount (the `atomWithStorage` default),
 * keeping the server and first client render in sync.
 */

import { atomWithStorage } from "jotai/utils"

import { DEFAULT_IMAGE_MODEL, type ImageModel } from "@/lib/image-models"

/**
 * Versioned localStorage key for {@link imageModelAtom}.
 * v3 migrated values from `nano-banana-pro` / `seedream-5-pro` to
 * `nano-banana-3` / `seedream-5.5`.
 */
const IMAGE_MODEL_SETTINGS_KEY = "storyboard-studio:image-model:v3"

/** Global, persisted Nano Banana 3 / Seedream 5.5 preference. */
export const imageModelAtom = atomWithStorage<ImageModel>(
  IMAGE_MODEL_SETTINGS_KEY,
  DEFAULT_IMAGE_MODEL
)
