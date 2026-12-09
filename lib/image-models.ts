/**
 * Registry of the selectable image generation models.
 *
 * Owns the model enum, per-model fal endpoint IDs, Pika fallback paths,
 * display labels, aspect ratios, and resolution support so the UI,
 * schemas, and API routes share one source of truth.
 */

/** Supported aspect-ratio labels accepted across the configured image models. */
export const IMAGE_ASPECT_RATIOS = [
  "1:1",
  "1:4",
  "1:8",
  "2:3",
  "3:2",
  "3:4",
  "4:1",
  "4:3",
  "4:5",
  "5:4",
  "8:1",
  "9:16",
  "16:9",
  "21:9",
] as const

/** Aspect-ratio enum string accepted by fal and Pika image endpoints. */
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number]

/** Supported image models for storyboard generation and scene editing. */
export const IMAGE_MODELS = ["nano-banana-3", "seedream-5.5"] as const

/** Selected image model for fal generation and editing. */
export type ImageModel = (typeof IMAGE_MODELS)[number]

/** Default image model used by settings persistence and API validation. */
export const DEFAULT_IMAGE_MODEL: ImageModel = "nano-banana-3"

/** Output resolutions offered by the Resolution segmented control. */
export const IMAGE_RESOLUTIONS = ["1K", "2K", "4K"] as const

/** Selected output resolution for generation and editing. */
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number]

/** Aspect ratios accepted by Nano Banana 3 on fal.ai and Pika. */
const NANO_BANANA_3_ASPECT_RATIOS: readonly ImageAspectRatio[] = [
  "1:1",
  "1:4",
  "1:8",
  "2:3",
  "3:2",
  "3:4",
  "4:1",
  "4:3",
  "4:5",
  "5:4",
  "8:1",
  "9:16",
  "16:9",
  "21:9",
]

/** Aspect ratios accepted by Seedream 5.5 on Pika. */
const SEEDREAM_5_5_ASPECT_RATIOS: readonly ImageAspectRatio[] = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "9:16",
  "16:9",
  "21:9",
]

/** Static configuration describing one selectable image model. */
export interface ImageModelConfig {
  /** Fal model ID used when reference images accompany the prompt. */
  editModelId: string
  /** Fal model ID used for pure text-to-image generation. */
  generateModelId: string
  /** Human-readable name shown in the Model segmented control. */
  label: string
  /**
   * Pika endpoint path used as the fallback provider for this model's
   * image-to-image generation (composite and single-scene edit).
   */
  pikaEditPath: string
  /**
   * Maximum reference images Pika's endpoint accepts for this model, when
   * documented. `undefined` when Pika states no explicit cap — the
   * fallback is attempted regardless and any rejection surfaces normally.
   */
  pikaMaxReferenceImages: number | undefined
  /** Output resolutions Pika's fallback endpoint accepts, ordered low to high. */
  pikaSupportedResolutions: readonly ImageResolution[]
  /** Output aspect ratios the model accepts for enum-based aspect sizing. */
  supportedAspectRatios: readonly ImageAspectRatio[]
  /** Output resolutions the model accepts on fal.ai, ordered low to high. */
  supportedResolutions: readonly ImageResolution[]
}

/** Per-model fal endpoints, Pika fallback endpoints, and capability support. */
export const IMAGE_MODEL_CONFIGS: Record<ImageModel, ImageModelConfig> = {
  "nano-banana-3": {
    editModelId: "google/nano-banana-3/edit",
    generateModelId: "google/nano-banana-3",
    label: "Nano Banana 3",
    pikaEditPath: "/v1/media/google/gemini-nano-banana-3/image-to-image",
    // Pika documents 1–14 reference images for Nano Banana 3 image-to-image.
    pikaMaxReferenceImages: 14,
    // 8K (~100 MB PNG) is intentionally excluded to stay under upload limits.
    pikaSupportedResolutions: ["1K", "2K", "4K"],
    supportedAspectRatios: NANO_BANANA_3_ASPECT_RATIOS,
    supportedResolutions: ["1K", "2K", "4K"],
  },
  "seedream-5.5": {
    editModelId: "bytedance/seedream/v5.5/edit",
    generateModelId: "bytedance/seedream/v5.5/text-to-image",
    label: "Seedream 5.5",
    pikaEditPath: "/v1/media/bytedance/seedream-5.5/image-to-image",
    // Pika's Seedream 5.5 image-to-image endpoint documents a 10-image cap.
    pikaMaxReferenceImages: 10,
    // Pika's Seedream 5.5 `size` enum accepts 1K, 1.5K, and 2K (no 4K).
    pikaSupportedResolutions: ["1K", "2K"],
    supportedAspectRatios: SEEDREAM_5_5_ASPECT_RATIOS,
    // fal.ai Seedream 5.5 accepts custom image_size up to 8,294,400 px (4K).
    supportedResolutions: ["1K", "2K", "4K"],
  },
}

/**
 * Snaps a resolution Pika does not support for `imageModel` down to Pika's
 * highest supported tier (for example 4K becomes 2K on Seedream 5.5).
 */
export function clampPikaResolution(
  imageModel: ImageModel,
  resolution: ImageResolution
): ImageResolution {
  const { pikaSupportedResolutions } = IMAGE_MODEL_CONFIGS[imageModel]

  return pikaSupportedResolutions.includes(resolution)
    ? resolution
    : pikaSupportedResolutions[pikaSupportedResolutions.length - 1]
}

/**
 * Snaps a resolution the model does not support on fal.ai down to its
 * highest supported tier.
 */
export function clampResolution(
  imageModel: ImageModel,
  resolution: ImageResolution
): ImageResolution {
  const { supportedResolutions } = IMAGE_MODEL_CONFIGS[imageModel]

  return supportedResolutions.includes(resolution)
    ? resolution
    : supportedResolutions[supportedResolutions.length - 1]
}

/** Type guard for values emitted by the Model segmented control. */
export function isImageModel(value: string): value is ImageModel {
  return (IMAGE_MODELS as readonly string[]).includes(value)
}

/** Type guard for values emitted by the Resolution segmented control. */
export function isImageResolution(value: string): value is ImageResolution {
  return (IMAGE_RESOLUTIONS as readonly string[]).includes(value)
}

/** Resolves the fal edit model ID for single-scene image editing. */
export function resolveEditModelId(imageModel: ImageModel): string {
  return IMAGE_MODEL_CONFIGS[imageModel].editModelId
}

/**
 * Resolves the fal model ID for storyboard composite generation.
 * Uses the edit endpoint whenever reference images are attached.
 */
export function resolveImageModelId({
  hasReferenceImages,
  imageModel,
}: {
  hasReferenceImages: boolean
  imageModel: ImageModel
}): string {
  const config = IMAGE_MODEL_CONFIGS[imageModel]

  return hasReferenceImages ? config.editModelId : config.generateModelId
}

/**
 * Resolves the Pika endpoint path used as the fallback provider for a
 * model's image-to-image generation (composite and single-scene edit).
 */
export function resolvePikaEditPath(imageModel: ImageModel): string {
  return IMAGE_MODEL_CONFIGS[imageModel].pikaEditPath
}

/**
 * Resolves the maximum reference images Pika's fallback endpoint accepts
 * for a model, or `undefined` when Pika documents no explicit cap.
 */
export function resolvePikaMaxReferenceImages(
  imageModel: ImageModel
): number | undefined {
  return IMAGE_MODEL_CONFIGS[imageModel].pikaMaxReferenceImages
}

/** Resolves the aspect ratios accepted by `imageModel`. */
export function resolveSupportedAspectRatios(
  imageModel: ImageModel
): readonly ImageAspectRatio[] {
  return IMAGE_MODEL_CONFIGS[imageModel].supportedAspectRatios
}
