/**
 * Pika fallback for composite storyboard generation and single-scene image
 * editing, used when fal is unconfigured or fails for an infrastructure
 * reason. Mirrors the request shapes of `app/api/generate-storyboard` and
 * `app/api/edit-scene-image`, both driven by the model registry in
 * `lib/image-models.ts`.
 */

import { z } from "zod"

import { chooseCompositeAspectRatio } from "@/lib/fal-image-options.server"
import { type StoryboardLayout } from "@/lib/generation"
import {
  clampPikaResolution,
  type ImageAspectRatio,
  type ImageModel,
  type ImageResolution,
  resolvePikaEditPath,
} from "@/lib/image-models"
import {
  awaitPikaJob,
  fetchPikaFileBytes,
  submitPikaJob,
  uploadPikaImage,
} from "@/lib/pika-client.server"

/** Aspect ratio Pika receives for a single-scene edit: always one 16:9 frame. */
const SCENE_EDIT_ASPECT_RATIO: ImageAspectRatio = "16:9"

/**
 * Poll budget for an image job, kept below the image routes' 300s
 * `maxDuration` to leave room for a prior fal attempt and uploads.
 */
const PIKA_IMAGE_JOB_TIMEOUT_MS = 180_000

const pikaImageOutputSchema = z.object({
  images: z.array(z.object({ url: z.string().url() })).min(1),
})

/** Input for {@link buildPikaImageRequestBody}. */
export interface PikaImageRequestBodyInput {
  /** Target aspect ratio accepted by the selected Pika model. */
  aspectRatio: ImageAspectRatio
  /** Selected image model whose Pika schema determines the payload shape. */
  imageModel: ImageModel
  /** Uploaded Pika reference image URLs. */
  imageUrls: string[]
  /** Text generation or editing prompt. */
  prompt: string
  /** Preferred output resolution; clamped to Pika's supported tiers. */
  resolution: ImageResolution
}

/**
 * Builds the model-specific Pika request body. Nano Banana 3 accepts
 * `resolution` (up to 4K here); Seedream 5.5 accepts `size` (clamped to
 * 1K/2K on Pika) alongside `aspect_ratio` and `output_format`.
 */
export function buildPikaImageRequestBody({
  aspectRatio,
  imageModel,
  imageUrls,
  prompt,
  resolution,
}: PikaImageRequestBodyInput): Record<string, unknown> {
  const clampedResolution = clampPikaResolution(imageModel, resolution)
  const sharedFields = {
    aspect_ratio: aspectRatio,
    image_urls: imageUrls,
    num_images: 1,
    output_format: "png",
    prompt,
  }

  switch (imageModel) {
    case "nano-banana-3":
      return {
        ...sharedFields,
        resolution: clampedResolution,
      }
    case "seedream-5.5":
      return {
        ...sharedFields,
        size: clampedResolution,
      }
    default: {
      const exhaustiveCheck: never = imageModel
      throw new Error(`Unsupported image model: ${String(exhaustiveCheck)}`)
    }
  }
}

/**
 * Edits one stored scene image via Pika, applying the same instruction
 * prompt the fal route sends.
 */
export async function editSceneImageWithPika({
  apiKey,
  imageModel,
  prompt,
  resolution,
  sourceImage,
}: {
  apiKey: string
  imageModel: ImageModel
  prompt: string
  resolution: ImageResolution
  sourceImage: string
}): Promise<Uint8Array> {
  const imageUrls = [await uploadPikaImage(sourceImage, apiKey)]

  return submitAndDownloadPikaImage({
    apiKey,
    body: buildPikaImageRequestBody({
      aspectRatio: SCENE_EDIT_ASPECT_RATIO,
      imageModel,
      imageUrls,
      prompt,
      resolution,
    }),
    imageModel,
  })
}

/**
 * Generates a storyboard composite contact sheet via Pika, from the same
 * reference images and prompt the fal route composites.
 */
export async function generateCompositeWithPika({
  apiKey,
  imageModel,
  layout,
  prompt,
  referenceImages,
  resolution,
}: {
  apiKey: string
  imageModel: ImageModel
  layout: StoryboardLayout
  prompt: string
  referenceImages: string[]
  resolution: ImageResolution
}): Promise<Uint8Array> {
  const imageUrls = await Promise.all(
    referenceImages.map((dataUrl) => uploadPikaImage(dataUrl, apiKey))
  )

  return submitAndDownloadPikaImage({
    apiKey,
    body: buildPikaImageRequestBody({
      aspectRatio: chooseCompositeAspectRatio(layout, imageModel),
      imageModel,
      imageUrls,
      prompt,
      resolution,
    }),
    imageModel,
  })
}

/** Submits an image job, awaits completion, and downloads the result bytes. */
async function submitAndDownloadPikaImage({
  apiKey,
  body,
  imageModel,
}: {
  apiKey: string
  body: Record<string, unknown>
  imageModel: ImageModel
}): Promise<Uint8Array> {
  const jobId = await submitPikaJob(
    resolvePikaEditPath(imageModel),
    apiKey,
    body
  )
  const output = await awaitPikaJob(jobId, apiKey, {
    timeoutMs: PIKA_IMAGE_JOB_TIMEOUT_MS,
  })
  const { images } = pikaImageOutputSchema.parse(output)

  return fetchPikaFileBytes(images[0].url)
}
