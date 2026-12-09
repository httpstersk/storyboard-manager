/**
 * Provider-option and sizing builders for fal.ai image generation and
 * single-scene editing.
 *
 * Centralizes per-model parameter shapes (`aspect_ratio` + `resolution`
 * for Nano Banana 3; custom or preset `image_size` for Seedream 5.5) so
 * route handlers stay declarative and model additions are checked
 * exhaustively at compile time.
 */

import { type StoryboardLayout } from "@/lib/generation"
import {
  clampResolution,
  type ImageAspectRatio,
  type ImageModel,
  type ImageResolution,
  resolveSupportedAspectRatios,
} from "@/lib/image-models"

/** Numeric width-to-height ratio for every supported {@link ImageAspectRatio}. */
const ASPECT_RATIO_VALUES: Record<ImageAspectRatio, number> = {
  "1:1": 1,
  "1:4": 1 / 4,
  "1:8": 1 / 8,
  "2:3": 2 / 3,
  "3:2": 3 / 2,
  "3:4": 3 / 4,
  "4:1": 4,
  "4:3": 4 / 3,
  "4:5": 4 / 5,
  "5:4": 5 / 4,
  "8:1": 8,
  "9:16": 9 / 16,
  "16:9": 16 / 9,
  "21:9": 21 / 9,
}

/** Aspect ratio of every individual storyboard frame (16:9). */
const SCENE_FRAME_ASPECT_RATIO = 16 / 9

/**
 * Custom 16:9 4K dimensions for Seedream 5.5 single-scene edits on fal.ai.
 * Fal's Seedream 5.5 `auto_*` presets cap at `auto_2K`, whereas custom
 * `image_size` accepts up to 8,294,400 px (exact 3840×2160).
 */
const SEEDREAM_4K_SCENE_IMAGE_SIZE = {
  height: 2_160,
  width: 3_840,
} as const

/**
 * Total-pixel targets per resolution tier for Seedream 5.5 custom
 * `image_size` inputs on fal.ai (documented API bounds: 921,600 to
 * 8,294,400 total pixels).
 */
const SEEDREAM_COMPOSITE_PIXEL_BUDGETS: Record<ImageResolution, number> = {
  "1K": 1_024 * 1_024,
  "2K": 2_048 * 2_048,
  "4K": 3_840 * 2_160,
}

/** Custom pixel dimensions accepted by fal.ai Seedream `image_size`. */
export type FalCustomImageSize = {
  /** Output height in pixels. */
  height: number
  /** Output width in pixels. */
  width: number
}

/** Allowed values in the `providerOptions.fal` payload for image routes. */
export type FalImageProviderOptions = Record<
  string,
  boolean | FalCustomImageSize | string
>

/** Input for {@link buildCompositeFalProviderOptions}. */
export interface CompositeFalProviderOptionsInput {
  /** Selected image model for this generation. */
  imageModel: ImageModel
  /** Grid dimensions of the composite contact sheet. */
  layout: StoryboardLayout
  /** Number of reference images attached to the prompt. */
  referenceImageCount: number
  /** Preferred output resolution; clamped to what the model supports on fal. */
  resolution: ImageResolution
}

/** Input for {@link buildSceneEditFalProviderOptions}. */
export interface SceneEditFalProviderOptionsInput {
  /** Selected image model for this edit. */
  imageModel: ImageModel
  /** Preferred output resolution; clamped to what the model supports on fal. */
  resolution: ImageResolution
}

/**
 * Builds the fal provider options for composite contact-sheet generation.
 * Nano Banana 3 sizes via `aspect_ratio` + `resolution`; Seedream 5.5 sizes
 * via a custom `image_size` matching the grid's aspect ratio and pixel budget.
 */
export function buildCompositeFalProviderOptions({
  imageModel,
  layout,
  referenceImageCount,
  resolution,
}: CompositeFalProviderOptionsInput): FalImageProviderOptions {
  const clampedResolution = clampResolution(imageModel, resolution)
  const sharedOptions: FalImageProviderOptions = {
    outputFormat: "jpeg",
    // Both models' edit endpoints require `image_urls` even for one image.
    useMultipleImages: referenceImageCount > 0,
  }

  switch (imageModel) {
    case "nano-banana-3":
      return {
        ...sharedOptions,
        aspect_ratio: chooseCompositeAspectRatio(layout, imageModel),
        limit_generations: true,
        resolution: clampedResolution,
      }
    case "seedream-5.5":
      return {
        ...sharedOptions,
        image_size: chooseCompositeImageSize(layout, clampedResolution),
      }
    default: {
      const exhaustiveCheck: never = imageModel
      throw new Error(`Unsupported image model: ${String(exhaustiveCheck)}`)
    }
  }
}

/**
 * Builds the fal provider options for single-scene image editing.
 */
export function buildSceneEditFalProviderOptions({
  imageModel,
  resolution,
}: SceneEditFalProviderOptionsInput): FalImageProviderOptions {
  const clampedResolution = clampResolution(imageModel, resolution)
  const sharedOptions: FalImageProviderOptions = {
    outputFormat: "png",
    // Both edit endpoints accept `image_urls`, not the singular `image_url`
    // that `@ai-sdk/fal` sends by default for a single prompt image.
    useMultipleImages: true,
  }

  switch (imageModel) {
    case "nano-banana-3":
      return {
        ...sharedOptions,
        limit_generations: true,
        resolution: clampedResolution,
      }
    case "seedream-5.5":
      return {
        ...sharedOptions,
        image_size: resolveSeedreamSceneEditImageSize(clampedResolution),
      }
    default: {
      const exhaustiveCheck: never = imageModel
      throw new Error(`Unsupported image model: ${String(exhaustiveCheck)}`)
    }
  }
}

/**
 * Picks the supported aspect ratio for `imageModel` nearest to the physical
 * grid composition (16:9 cells arranged in `columns` × `rows`).
 */
export function chooseCompositeAspectRatio(
  { columns, rows }: StoryboardLayout,
  imageModel: ImageModel
): ImageAspectRatio {
  const supportedRatios = resolveSupportedAspectRatios(imageModel)
  const targetRatio = (columns / rows) * SCENE_FRAME_ASPECT_RATIO
  let closest = supportedRatios[0]
  let closestDistance = Math.abs(ASPECT_RATIO_VALUES[closest] - targetRatio)

  for (const candidate of supportedRatios.slice(1)) {
    const distance = Math.abs(ASPECT_RATIO_VALUES[candidate] - targetRatio)

    if (distance < closestDistance) {
      closest = candidate
      closestDistance = distance
    }
  }

  return closest
}

/**
 * Computes a custom Seedream 5.5 `image_size` matching the grid's aspect
 * ratio. Rounds outward at 1K to stay above the API minimum area and inward
 * at 4K so total pixels never exceed fal's 8,294,400 px ceiling.
 */
export function chooseCompositeImageSize(
  { columns, rows }: StoryboardLayout,
  resolution: ImageResolution
): FalCustomImageSize {
  const clampedResolution = clampResolution("seedream-5.5", resolution)
  const targetRatio = (columns / rows) * SCENE_FRAME_ASPECT_RATIO
  const pixelBudget = SEEDREAM_COMPOSITE_PIXEL_BUDGETS[clampedResolution]
  const round =
    clampedResolution === "1K"
      ? Math.ceil
      : clampedResolution === "4K"
        ? Math.floor
        : Math.round
  const exactHeight = Math.sqrt(pixelBudget / targetRatio)

  return {
    height: round(exactHeight),
    width: round(exactHeight * targetRatio),
  }
}

/**
 * Maps a resolution tier to the fal Seedream 5.5 `image_size` input for
 * single-scene edits. Uses `auto_1K` / `auto_2K` where preset strings exist
 * and exact 16:9 4K dimensions at 4K.
 */
function resolveSeedreamSceneEditImageSize(
  resolution: ImageResolution
): FalCustomImageSize | string {
  switch (resolution) {
    case "1K":
      return "auto_1K"
    case "2K":
      return "auto_2K"
    case "4K":
      return { ...SEEDREAM_4K_SCENE_IMAGE_SIZE }
    default: {
      const exhaustiveCheck: never = resolution
      throw new Error(`Unsupported resolution: ${String(exhaustiveCheck)}`)
    }
  }
}
