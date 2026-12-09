import { type Schema, zodSchema } from "ai"
import { z } from "zod"

import {
  GENERATED_SCENE_COUNTS,
  generatedCameraSchema,
  generatedLensSchema,
  generatedLightingSchema,
  generatedMovementSchema,
  generatedShotSchema,
  MIN_GENERATED_SCENES,
  type StoryboardPlan,
} from "@/lib/generation"
import { SCENE_TIME_LIMITS, UNTITLED_BOARD_TITLE } from "@/lib/storyboard"
import {
  clampInteger,
  MAX_NOTE_LENGTH,
  MAX_TITLE_LENGTH,
} from "@/lib/validation"

/** Valid full-grid scene counts supported by the storyboard planner. */
export type GeneratedSceneCount = (typeof GENERATED_SCENE_COUNTS)[number]

/** Valid layout labels matching {@link GENERATED_SCENE_COUNTS}. */
export const GENERATED_LAYOUT_KEYS = ["2x2", "3x2", "3x3", "4x3"] as const

/** Grid layout label emitted upfront by the storyboard planner. */
export type GeneratedLayoutKey = (typeof GENERATED_LAYOUT_KEYS)[number]

/** Maps each generated layout label to its exact grid-filling scene count. */
export const GENERATED_LAYOUT_SCENE_COUNTS: Record<
  GeneratedLayoutKey,
  GeneratedSceneCount
> = {
  "2x2": 4,
  "3x2": 6,
  "3x3": 9,
  "4x3": 12,
}

/** Maps each generated scene count back to its grid layout label. */
export const SCENE_COUNT_LAYOUT_LABELS: Record<
  GeneratedSceneCount,
  GeneratedLayoutKey
> = {
  4: "2x2",
  6: "3x2",
  9: "3x3",
  12: "4x3",
}

/**
 * Fallback action substituted only if a model returns an empty or
 * whitespace-only scene action after trimming.
 */
const FALLBACK_SCENE_ACTION =
  "Quiet establishing beat holding on the primary subject."

/**
 * Maximum scene-count drift from a model's declared `layout` for which we
 * still honor that declared layout during grid-count repair.
 */
const MAX_DECLARED_LAYOUT_DRIFT = 2

/**
 * Minimum fraction of the length budget kept when snapping an oversize string
 * back to a word boundary, preventing one long token from collapsing the copy.
 */
const WORD_BOUNDARY_FLOOR_RATIO = 0.6

/**
 * Structural wire schema for one planned scene.
 *
 * Intentionally omits string length bounds (`minLength` / `maxLength`) and
 * numeric range bounds (`minimum` / `maximum`) because OpenAI Structured
 * Outputs does not guarantee them at token-decoding time; those domain limits
 * are normalized deterministically after parsing.
 */
export const storyboardPlanWireSceneSchema = z.object({
  action: z
    .string()
    .describe(
      `One concise, drawable visual beat (${MAX_NOTE_LENGTH} characters maximum).`
    ),
  camera: generatedCameraSchema,
  dialogue: z
    .string()
    .describe(
      `Essential spoken context or empty string (${MAX_NOTE_LENGTH} characters maximum).`
    ),
  lens: generatedLensSchema,
  lighting: generatedLightingSchema,
  movement: generatedMovementSchema,
  shot: generatedShotSchema,
  timeSeconds: z
    .number()
    .int()
    .describe(
      `Planned whole-second duration between ${SCENE_TIME_LIMITS.min} and ${SCENE_TIME_LIMITS.max}.`
    ),
})

/** Unnormalized single scene parsed from the planner wire response. */
export type StoryboardPlanWireScene = z.infer<
  typeof storyboardPlanWireSceneSchema
>

/**
 * Structural wire schema for initial storyboard planning.
 *
 * `layout` appears first alphabetically so the model commits to a valid grid
 * size (`2x2`, `3x2`, `3x3`, or `4x3`) before generating `scenes`. Array-length
 * and custom `.refine()` checks are deliberately excluded here because OpenAI
 * Structured Outputs does not enforce them in constrained decoding; off-grid
 * scene counts are instead repaired cleanly via {@link buildFixedCountPlanSchema}.
 */
export const storyboardPlanWireSchema = z.object({
  layout: z
    .enum(GENERATED_LAYOUT_KEYS)
    .describe(
      "Grid layout to fill completely: 2x2 (4 scenes), 3x2 (6 scenes), 3x3 (9 scenes), or 4x3 (12 scenes)."
    ),
  scenes: z
    .array(storyboardPlanWireSceneSchema)
    .describe(
      "Ordered scenes whose exact length matches the chosen layout (4, 6, 9, or 12)."
    ),
  title: z
    .string()
    .describe(
      `Concise storyboard title (${MAX_TITLE_LENGTH} characters maximum).`
    ),
})

/** Unnormalized initial response parsed from the storyboard planner. */
export type StoryboardPlanWire = z.infer<typeof storyboardPlanWireSchema>

/** Normalized scene type matching {@link StoryboardPlan}. */
export type StoryboardPlanScene = StoryboardPlan["scenes"][number]

/** Normalized draft plan before final grid-count verification. */
export interface StoryboardPlanDraft {
  /** Normalized ordered scenes. */
  scenes: StoryboardPlanScene[]
  /** Normalized non-empty board title within {@link MAX_TITLE_LENGTH}. */
  title: string
}

const wireTitleSchema = z
  .string()
  .describe(
    `Concise storyboard title (${MAX_TITLE_LENGTH} characters maximum).`
  )

const fixedFourScenePlanSchema = z.object({
  scene01: storyboardPlanWireSceneSchema,
  scene02: storyboardPlanWireSceneSchema,
  scene03: storyboardPlanWireSceneSchema,
  scene04: storyboardPlanWireSceneSchema,
  title: wireTitleSchema,
})

const fixedSixScenePlanSchema = z.object({
  scene01: storyboardPlanWireSceneSchema,
  scene02: storyboardPlanWireSceneSchema,
  scene03: storyboardPlanWireSceneSchema,
  scene04: storyboardPlanWireSceneSchema,
  scene05: storyboardPlanWireSceneSchema,
  scene06: storyboardPlanWireSceneSchema,
  title: wireTitleSchema,
})

const fixedNineScenePlanSchema = z.object({
  scene01: storyboardPlanWireSceneSchema,
  scene02: storyboardPlanWireSceneSchema,
  scene03: storyboardPlanWireSceneSchema,
  scene04: storyboardPlanWireSceneSchema,
  scene05: storyboardPlanWireSceneSchema,
  scene06: storyboardPlanWireSceneSchema,
  scene07: storyboardPlanWireSceneSchema,
  scene08: storyboardPlanWireSceneSchema,
  scene09: storyboardPlanWireSceneSchema,
  title: wireTitleSchema,
})

const fixedTwelveScenePlanSchema = z.object({
  scene01: storyboardPlanWireSceneSchema,
  scene02: storyboardPlanWireSceneSchema,
  scene03: storyboardPlanWireSceneSchema,
  scene04: storyboardPlanWireSceneSchema,
  scene05: storyboardPlanWireSceneSchema,
  scene06: storyboardPlanWireSceneSchema,
  scene07: storyboardPlanWireSceneSchema,
  scene08: storyboardPlanWireSceneSchema,
  scene09: storyboardPlanWireSceneSchema,
  scene10: storyboardPlanWireSceneSchema,
  scene11: storyboardPlanWireSceneSchema,
  scene12: storyboardPlanWireSceneSchema,
  title: wireTitleSchema,
})

/** Fixed-slot wire response returned by {@link buildFixedCountPlanSchema}. */
export type FixedCountPlanWire =
  | z.infer<typeof fixedFourScenePlanSchema>
  | z.infer<typeof fixedSixScenePlanSchema>
  | z.infer<typeof fixedNineScenePlanSchema>
  | z.infer<typeof fixedTwelveScenePlanSchema>

const FIXED_COUNT_PLAN_SCHEMAS: Record<
  GeneratedSceneCount,
  Schema<FixedCountPlanWire>
> = {
  4: zodSchema(fixedFourScenePlanSchema, { useReferences: true }),
  6: zodSchema(fixedSixScenePlanSchema, { useReferences: true }),
  9: zodSchema(fixedNineScenePlanSchema, { useReferences: true }),
  12: zodSchema(fixedTwelveScenePlanSchema, { useReferences: true }),
}

/**
 * Returns an AI SDK schema with exactly `sceneCount` required scene slots
 * (`scene01`..`sceneNN`) plus `title`, sharing one `$ref` definition.
 *
 * Because every slot is a required object property with `additionalProperties:
 * false`, OpenAI Structured Outputs' constrained decoder guarantees the model
 * emits exactly `sceneCount` scenes without relying on `minItems`, `maxItems`,
 * or `anyOf`.
 */
export function buildFixedCountPlanSchema(
  sceneCount: GeneratedSceneCount
): Schema<FixedCountPlanWire> {
  return FIXED_COUNT_PLAN_SCHEMAS[sceneCount]
}

/**
 * Trims control characters and outer whitespace, capping text to `maxLength`
 * at a clean word boundary when possible so minor LLM overflows never crash
 * schema validation or chop words in half.
 */
export function capTextAtWordBoundary(
  value: string,
  maxLength: number
): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  if (cleaned.length <= maxLength) {
    return cleaned
  }

  const sliced = cleaned.slice(0, maxLength)
  const lastSpace = sliced.lastIndexOf(" ")
  const minBoundary = Math.floor(maxLength * WORD_BOUNDARY_FLOOR_RATIO)
  const candidate =
    lastSpace >= minBoundary ? sliced.slice(0, lastSpace) : sliced

  return candidate.replace(/[\s,;:\-–—]+$/u, "").trim()
}

/**
 * Extracts ordered scenes and title from a fixed-slot repair response produced
 * by {@link buildFixedCountPlanSchema}.
 */
export function extractFixedCountPlan(wire: FixedCountPlanWire): {
  scenes: StoryboardPlanWireScene[]
  title: string
} {
  const scenes: StoryboardPlanWireScene[] = [
    wire.scene01,
    wire.scene02,
    wire.scene03,
    wire.scene04,
  ]

  if ("scene05" in wire) {
    scenes.push(wire.scene05, wire.scene06)
  }

  if ("scene07" in wire) {
    scenes.push(wire.scene07, wire.scene08, wire.scene09)
  }

  if ("scene10" in wire) {
    scenes.push(wire.scene10, wire.scene11, wire.scene12)
  }

  return {
    scenes,
    title: wire.title,
  }
}

/** Whether `count` fills one of the supported storyboard generation grids. */
export function isValidGeneratedSceneCount(
  count: number
): count is GeneratedSceneCount {
  return (GENERATED_SCENE_COUNTS as readonly number[]).includes(count)
}

/**
 * Normalizes a raw planner draft so every scene's strings and duration satisfy
 * domain constraints without rejecting minor LLM overflows.
 */
export function normalizeStoryboardPlanDraft(
  raw: { scenes: StoryboardPlanWireScene[]; title: string },
  fallbackTitle: string
): StoryboardPlanDraft {
  const normalizedFallback =
    capTextAtWordBoundary(fallbackTitle, MAX_TITLE_LENGTH) ||
    UNTITLED_BOARD_TITLE
  const title =
    capTextAtWordBoundary(raw.title, MAX_TITLE_LENGTH) || normalizedFallback

  return {
    scenes: raw.scenes.map(normalizeWireScene),
    title,
  }
}

/**
 * Chooses the best grid-filling target scene count for an off-grid draft.
 *
 * Honors the model's declared `layout` when `actualCount` is within
 * {@link MAX_DECLARED_LAYOUT_DRIFT} scenes (for example, 8 scenes under a
 * declared `3x3` layout targets 9 rather than dropping beats). Otherwise snaps
 * to the nearest valid count in {@link GENERATED_SCENE_COUNTS}, breaking ties
 * upward so story beats are preserved instead of cut.
 */
export function resolveTargetSceneCount(
  actualCount: number,
  declaredLayout?: GeneratedLayoutKey
): GeneratedSceneCount {
  if (actualCount <= 0) {
    return declaredLayout === undefined
      ? MIN_GENERATED_SCENES
      : GENERATED_LAYOUT_SCENE_COUNTS[declaredLayout]
  }

  if (isValidGeneratedSceneCount(actualCount)) {
    return actualCount
  }

  if (declaredLayout !== undefined) {
    const declaredCount = GENERATED_LAYOUT_SCENE_COUNTS[declaredLayout]

    if (Math.abs(declaredCount - actualCount) <= MAX_DECLARED_LAYOUT_DRIFT) {
      return declaredCount
    }
  }

  let best: GeneratedSceneCount = GENERATED_SCENE_COUNTS[0]
  let bestDistance = Math.abs(best - actualCount)

  for (const candidate of GENERATED_SCENE_COUNTS.slice(1)) {
    const distance = Math.abs(candidate - actualCount)

    if (distance <= bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }

  return best
}

/** Normalizes one raw scene from the planner wire payload. */
function normalizeWireScene(
  scene: StoryboardPlanWireScene
): StoryboardPlanScene {
  return {
    action:
      capTextAtWordBoundary(scene.action, MAX_NOTE_LENGTH) ||
      FALLBACK_SCENE_ACTION,
    camera: scene.camera,
    dialogue: capTextAtWordBoundary(scene.dialogue, MAX_NOTE_LENGTH),
    lens: scene.lens,
    lighting: scene.lighting,
    movement: scene.movement,
    shot: scene.shot,
    timeSeconds: clampInteger(scene.timeSeconds, SCENE_TIME_LIMITS),
  }
}
