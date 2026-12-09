import { fal } from "@ai-sdk/fal"
import { openai } from "@ai-sdk/openai"
import { generateImage, generateText, Output } from "ai"
import { readFile } from "fs/promises"
import path from "path"

import { resolveFalApiKey, resolvePikaApiKey } from "@/lib/api-route-config"
import { extractHandlesFromSheets } from "@/lib/board-composer"
import { type CharacterMode } from "@/lib/character-mode-settings"
import { DEPTH_MAP_STYLE_PROMPT } from "@/lib/depth-map-style-settings"
import { buildCompositeFalProviderOptions } from "@/lib/fal-image-options.server"
import {
  foldMissingHandlesIntoScenes,
  layoutForSceneCount,
  missingCharacterHandles,
  storyboardGenerationRequestSchema,
  storyboardGenerationResponseSchema,
  type StoryboardLayout,
  type StoryboardPlan,
  storyboardPlanSchema,
} from "@/lib/generation"
import {
  type ImageModel,
  type ImageResolution,
  resolveImageModelId,
  resolvePikaMaxReferenceImages,
} from "@/lib/image-models"
import { generateCompositeWithPika } from "@/lib/pika-image.server"
import { runWithProviderFallback } from "@/lib/provider-fallback"
import { type ShotMode } from "@/lib/shot-mode-settings"
import { provisionalBoardTitle } from "@/lib/storyboard"
import {
  buildCompositePrompt,
  normalizeAndSliceComposite,
} from "@/lib/storyboard-generation.server"
import {
  buildFixedCountPlanSchema,
  extractFixedCountPlan,
  type GeneratedLayoutKey,
  type GeneratedSceneCount,
  isValidGeneratedSceneCount,
  normalizeStoryboardPlanDraft,
  resolveTargetSceneCount,
  SCENE_COUNT_LAYOUT_LABELS,
  type StoryboardPlanDraft,
  storyboardPlanWireSchema,
} from "@/lib/storyboard-plan"

/** Long-running media generation allowance for supported Next.js hosts. */
export const maxDuration = 300

/** Ensures sharp and the provider SDK run in a full Node.js environment. */
export const runtime = "nodejs"

/**
 * Director persona and the craft rules that hold in every shot mode.
 * The cast-composition bullets flip between allowing several named
 * characters in one beat and isolating exactly one per beat.
 */
function buildDirectorCraftRules(characterMode: CharacterMode): string {
  const soloSubjectRule =
    characterMode === "isolated"
      ? "The primary subject is the only named character in the frame — never add a second named character to the same beat; give any other character their own separate scene."
      : "Other named characters may be present in the frame (over-the-shoulder, opposite, background) when the story requires them, named by @handle."
  const bindOtherCharacters =
    characterMode === "isolated"
      ? ""
      : " Name any other characters in the frame by @handle too."

  return `You are a veteran storyboard director. Your boards are judged on followability, not completeness: a reader must grasp the story from the frames alone, in order, at a glance.

Craft rules, applied to every plan:
- One beat per scene. Each action is a single concise clause with exactly one primary subject performing one action that ends on a visible state (where people, props, and the camera sit when the beat completes). ${soloSubjectRule} No compound actions, no montage descriptions.
- Compose deliberately. At most 2 scenes in the whole board may place the subject dead-center. Spread the rest across rule-of-thirds placements, negative space, foreground occlusion, over-the-shoulder framings, and low or high angles.
- Pace with intent. The whole board totals 4 to 30 seconds so it can play as one Seedance 2.5 clip. Scene durations form a rhythm: longer establishing and emotional beats, shorter action and reaction beats.
- Cover the full cast. When character material exists, every named @handle appears in at least one scene; they all play a part in the story. Do not drop a character because they have fewer beats.
- Bind characters by @handle. When character material exists, actions name the primary subject with their @handle (e.g. @XYZ) and re-bind them with concrete identifiers (wardrobe, hair, silhouette), never bare pronouns.${bindOtherCharacters}
- Bind locations by @handle. When environment material exists, stage the beats inside those locations and name them with their @handle (e.g. @XYZ), re-binding with concrete identifiers (architecture, materials, set dressing) rather than a vague place noun. Say which part of the location each beat occupies — a specific corner, threshold, elevation, or approach — so consecutive beats set in one @handle never all describe the same view of it.
- Respect visual style. When a written style and/or style reference images are declared, plan lighting, mood, and action language that fit that medium. Do not assume photoreal live-action when the style is illustration, animation, painterly, or any other non-photoreal treatment.`
}

/** Cut grammar rules that only apply to the selected shot mode. */
const DIRECTOR_SHOT_MODE_RULES: Record<ShotMode, string> = {
  continuous: `Shot mode — ONE CONTINUOUS SHOT. The whole board is a single unbroken take: the scenes are successive framings the camera travels through, never separate shots joined by an edit.
- Never plan a cut, dissolve, or transition. Consecutive scenes stay in one continuous space and time — no location jumps, no time skips, and no reveal that only an edit could deliver.
- Every framing change must be physically reachable from the previous one through camera travel or subject blocking. Plan shot sizes as a progression the camera moves through (a WS that pushes to MS, then to MCU as the subject turns in), not as alternating cut sizes.
- Keep the camera working. Each scene names the movement that carries the take from the previous framing into this one; Static is reserved for a deliberate held moment the camera settles into before moving on.
- One rig for the whole take: every scene names the same camera body, and the lens stays the same unless the move is a zoom the operator could pull mid-shot.
- Lighting evolves continuously. Adjacent scenes share the same lighting condition unless the camera physically travels into a differently lit area, and mood shifts come from that travel rather than from an edit.
- Every beat still advances the story and changes what the frame shows. Repeated information reads as dead screen time in a take that cannot be trimmed.`,
  "multi-shot": `Shot mode — MULTI-SHOT SEQUENCE. The board is a cut-based edit and each scene is its own shot.
- Every scene must be visually distinct from its neighbours and must advance the story. Cut anything that repeats information.
- Choose shot sizes for narrative function: WS to establish geography, MS for interaction, MCU for reaction, CU for decision or detail. Alternate sizes so no three consecutive scenes share one.
- Keep a coherent lighting grammar. Light follows the story's time and mood arc; adjacent scenes in the same location and moment share the same lighting condition, and lighting changes mark story turns.`,
  voyeuristic: `Shot mode — ONE CONTINUOUS VOYEURISTIC SHOT. The whole board is a single unbroken take filmed by an unseen observer watching people who do not know they are being watched.
- Never plan a cut, dissolve, or transition. Consecutive scenes stay in one continuous space and time — no location jumps, no time skips, and no reveal that only an edit could deliver.
- Every framing is the watcher's own vantage, taken from concealment: through a window, a part-open doorway, gaps in blinds or curtains, foliage, a stairwell, a parked car, or from across the street. Say in the action which concealment the frame is watching from, and keep foreground obstruction cropping part of the view.
- The subjects are unaware. They never look into the lens, never address it, and the camera never joins the action — it stays outside, at a distance the watcher could physically hold.
- Zoom cycle, mandatory for every location the take visits: one scene sets the wide watching frame, a later scene uses movement "Zoom in" to tighten onto the subject or a telling detail, and the location's final scene before the camera leaves uses movement "Zoom out" to return to the wide watching frame. Never leave a location on a tight framing.
- Because each location needs at least the zoom-in and zoom-out beats, visit few locations and give each of them room rather than sampling many.
- Between locations the camera drifts on unseen — Handheld or Steadicam creeping to the next vantage, Static for a held moment of watching. The travel itself is never a cut.
- Prefer long glass for the watching frames (Cooke S7 75mm, Signature 75mm, or Zeiss Supreme 50mm), and keep the same camera body for the whole take.
- Lighting evolves continuously. Adjacent scenes share the same lighting condition unless the camera physically travels into a differently lit area, and mood shifts come from that travel rather than from an edit.`,
}

/** Per-scene field briefs whose wording depends on the shot mode. */
const PLANNING_FIELD_GUIDANCE: Record<ShotMode, PlanningFieldGuidance> = {
  continuous: {
    movement:
      "movement: the camera movement that carries the take out of the previous framing and into this one, Static only for a deliberate held moment",
    shot: "shot: one of WS, MS, MCU, or CU, reachable from the previous scene's framing through camera travel or subject blocking",
    timeSeconds:
      "timeSeconds: the planned duration in whole seconds (1 to 60), paced so the scenes read as one unbroken take and the board totals 4 to 30 seconds",
  },
  "multi-shot": {
    movement:
      "movement: the camera movement that serves the beat, Static when stillness is stronger",
    shot: "shot: one of WS, MS, MCU, or CU, chosen for narrative function",
    timeSeconds:
      "timeSeconds: the planned duration in whole seconds (1 to 60), paced for rhythm so the board totals 4 to 30 seconds",
  },
  voyeuristic: {
    movement:
      "movement: Zoom in when the lens tightens onto the subject from the watching frame, Zoom out when it returns to the wide watching frame before the camera leaves the location, otherwise the drift that carries the unseen camera on — Handheld or Steadicam to creep to the next vantage, Static for a held moment of watching",
    shot: "shot: one of WS, MS, MCU, or CU, where WS is the concealed watching frame and the tighter sizes are what the zoom reaches, always reachable from the previous framing without a cut",
    timeSeconds:
      "timeSeconds: the planned duration in whole seconds (1 to 60), paced as one unbroken observation with lingering watching beats so the board totals 4 to 30 seconds",
  },
}

/** Deliverable framing that opens the planning brief for each shot mode. */
const PLANNING_SHOT_MODE_BRIEFS: Record<ShotMode, string> = {
  continuous:
    "Plan a cinematic storyboard from this story material as ONE continuous shot — the scenes are successive framings of a single unbroken take, not shots joined by cuts.",
  "multi-shot":
    "Plan a cinematic storyboard from this story material as a multi-shot sequence — each scene is its own cut shot.",
  voyeuristic:
    "Plan a cinematic storyboard from this story material as ONE continuous voyeuristic shot — a single unbroken take filmed by an unseen observer who watches each location from concealment, zooms in on the telling detail, and zooms back out to the wide watching frame before drifting on to the next vantage.",
}

/**
 * Generates the composite storyboard contact sheet, preferring fal when
 * configured (with a Pika fallback on infrastructure failure) and using
 * Pika directly when fal has no key at all. Skips the Pika fallback when
 * the reference-image count exceeds that model's documented Pika cap,
 * surfacing the original fal error instead of silently dropping trailing
 * references and desyncing the prompt's REFERENCE IMAGE MAP. At least one
 * of `falKey` / `pikaKey` is defined — the caller gates on that before
 * parsing the request.
 */
async function generateComposite({
  allReferenceImages,
  compositePrompt,
  falKey,
  imageModel,
  layout,
  pikaKey,
  resolution,
}: {
  allReferenceImages: string[]
  compositePrompt: string
  falKey: string | undefined
  imageModel: ImageModel
  layout: StoryboardLayout
  pikaKey: string | undefined
  resolution: ImageResolution
}): Promise<Uint8Array> {
  const generateWithPika = (apiKey: string) =>
    generateCompositeWithPika({
      apiKey,
      imageModel,
      layout,
      prompt: compositePrompt,
      referenceImages: allReferenceImages,
      resolution,
    })

  if (falKey === undefined) {
    if (pikaKey === undefined) {
      throw new Error("Storyboard generation is not configured.")
    }

    return generateWithPika(pikaKey)
  }

  const pikaMaxReferenceImages = resolvePikaMaxReferenceImages(imageModel)
  const exceedsPikaReferenceBudget =
    pikaMaxReferenceImages !== undefined &&
    allReferenceImages.length > pikaMaxReferenceImages

  return runWithProviderFallback({
    fallback:
      pikaKey === undefined || exceedsPikaReferenceBudget
        ? undefined
        : () => generateWithPika(pikaKey),
    label: "storyboard composite generation",
    primary: async () => {
      // Always use the edit endpoint so the layout placeholder is accepted.
      const modelId = resolveImageModelId({
        hasReferenceImages: true,
        imageModel,
      })
      const { image } = await generateImage({
        model: fal.image(modelId),
        n: 1,
        prompt: { images: allReferenceImages, text: compositePrompt },
        providerOptions: {
          fal: buildCompositeFalProviderOptions({
            imageModel,
            layout,
            referenceImageCount: allReferenceImages.length,
            resolution,
          }),
        },
      })

      return image.uint8Array
    },
  })
}

/**
 * Plans a storyline, generates one contact sheet with the selected image
 * model, then returns its server-sliced scene frames.
 */
export async function POST(request: Request): Promise<Response> {
  const falKey = resolveFalApiKey()
  const pikaKey = resolvePikaApiKey()

  if (
    process.env.OPENAI_API_KEY === undefined ||
    (falKey === undefined && pikaKey === undefined)
  ) {
    return Response.json(
      { error: "Storyboard generation is not configured." },
      { status: 503 }
    )
  }

  try {
    const parsedRequest = storyboardGenerationRequestSchema.safeParse(
      await request.json()
    )

    if (!parsedRequest.success) {
      return Response.json(
        { error: "Check the storyline and attached reference files." },
        { status: 400 }
      )
    }

    const {
      characterImageRefs,
      characterMode,
      characterSheets,
      depthMapStyle,
      environmentImageRefs,
      environmentSheets,
      imageModel,
      prompt,
      resolution,
      shotMode,
      styleImageRefs,
      visualStyle,
    } = parsedRequest.data
    const effectiveStyleImageRefs = depthMapStyle ? [] : styleImageRefs
    const effectiveVisualStyle = depthMapStyle ? "" : visualStyle
    // Order must match `buildReferenceDirections`: characters, environments,
    // then styles. Style refs stay trailing as their instruction asserts.
    const referenceImages = [
      ...characterImageRefs,
      ...environmentImageRefs,
      ...effectiveStyleImageRefs,
    ]
    const characterHandles = extractHandlesFromSheets(characterSheets)
    const directorSystemPrompt = buildDirectorSystemPrompt(
      characterMode,
      shotMode
    )
    const fallbackTitle = provisionalBoardTitle(prompt)
    const planningPrompt = buildPlanningPrompt({
      characterImageCount: characterImageRefs.length,
      characterMode,
      characterSheets,
      depthMapStyle,
      environmentImageCount: environmentImageRefs.length,
      environmentSheets,
      shotMode,
      storyline: prompt,
      styleImageCount: effectiveStyleImageRefs.length,
      visualStyle: effectiveVisualStyle,
    })
    const { output: planned } = await generateText({
      maxRetries: 1,
      model: openai("gpt-5.4-mini"),
      output: Output.object({
        description:
          "A concise cinematic storyboard plan with a chosen grid layout (2x2, 3x2, 3x3, or 4x3) and ordered scenes filling that exact grid.",
        name: "storyboard_plan",
        schema: storyboardPlanWireSchema,
      }),
      prompt: planningPrompt,
      system: directorSystemPrompt,
    })

    if (planned === undefined) {
      throw new Error("The planner returned no structured storyboard plan.")
    }

    const normalizedDraft = normalizeStoryboardPlanDraft(planned, fallbackTitle)
    const gridFilledPlan = await ensurePlanFillsGrid({
      characterHandles,
      characterMode,
      declaredLayout: planned.layout,
      directorSystemPrompt,
      draft: normalizedDraft,
      fallbackTitle,
      planningPrompt,
    })
    const coveredPlan = await ensurePlanCoversCharacters({
      characterHandles,
      characterMode,
      fallbackTitle,
      plan: gridFilledPlan,
    })
    const plan = storyboardPlanSchema.parse(coveredPlan)

    const layout = layoutForSceneCount(plan.scenes.length)
    const layoutPlaceholder = await readLayoutPlaceholder(layout)
    // Layout placeholder is always image 1; user reference images follow.
    const allReferenceImages = [layoutPlaceholder, ...referenceImages]
    const compositePrompt = buildCompositePrompt({
      characterImageCount: characterImageRefs.length,
      characterMode,
      characterSheets,
      columns: layout.columns,
      depthMapStyle,
      environmentImageCount: environmentImageRefs.length,
      environmentSheets,
      layoutPlaceholderColumns: layout.columns,
      layoutPlaceholderRows: layout.rows,
      rows: layout.rows,
      scenes: plan.scenes,
      shotMode,
      storyline: prompt,
      styleImageCount: effectiveStyleImageRefs.length,
      visualStyle: effectiveVisualStyle,
    })
    const compositeBytes = await generateComposite({
      allReferenceImages,
      compositePrompt,
      falKey,
      imageModel,
      layout,
      pikaKey,
      resolution,
    })
    const frames = await normalizeAndSliceComposite(
      compositeBytes,
      layout,
      plan.scenes.length
    )
    const response = storyboardGenerationResponseSchema.parse({
      ...layout,
      scenes: plan.scenes.map((scene, index) => ({
        ...scene,
        image: `data:image/png;base64,${frames[index].toString("base64")}`,
      })),
      title: plan.title,
    })

    return Response.json(response)
  } catch (error) {
    console.error("Storyboard generation failed:", error)

    return Response.json(
      { error: "The storyboard could not be generated. Please try again." },
      { status: 500 }
    )
  }
}

interface PlanningFieldGuidance {
  /** Brief for the per-scene `movement` field. */
  movement: string
  /** Brief for the per-scene `shot` field. */
  shot: string
  /** Brief for the per-scene `timeSeconds` field. */
  timeSeconds: string
}

interface PlanningPromptOptions {
  /** Number of character reference images supplied for the renderer. */
  characterImageCount: number
  /** Whether scenes may name several characters or only one. */
  characterMode: CharacterMode
  /** Written character continuity sheets. */
  characterSheets: string[]
  /** When true, plan framing for a depth-map contact sheet. */
  depthMapStyle: boolean
  /** Number of environment reference images supplied for the renderer. */
  environmentImageCount: number
  /** Written environment continuity sheets. */
  environmentSheets: string[]
  /** Whether the scenes form a cut sequence or one unbroken take. */
  shotMode: ShotMode
  /** Original logline or full story material. */
  storyline: string
  /** Number of visual-style reference images supplied for the renderer. */
  styleImageCount: number
  /** Optional textual visual-style description. */
  visualStyle: string
}

/**
 * Prompt that asks the planner to revise actions so omitted `@handles`
 * appear across the exact fixed scene slots (`scene01`..`sceneNN`).
 */
function buildCastRepairPrompt(
  characterMode: CharacterMode,
  missingHandles: string[],
  plan: StoryboardPlan
): string {
  const sharingInstruction =
    characterMode === "isolated"
      ? "Every scene must keep exactly one named character. Reassign an existing scene to a missing character rather than adding them beside that scene's current subject."
      : "Other named characters may share a frame with the primary subject."

  return `The following storyboard plan omitted named characters that must appear in at least one scene action: ${missingHandles.join(", ")}.

Revise only scene actions (and dialogue if needed) so each omitted @handle appears in at least one action. Populate all ${plan.scenes.length} ordered scene slots (scene01 through scene${String(plan.scenes.length).padStart(2, "0")}), keeping the same title and every craft field (shot, camera, lens, movement, lighting, timeSeconds). Each action stays at most 140 characters. ${sharingInstruction}

Current plan:
${JSON.stringify(plan)}`
}

/**
 * Prompt that asks the director to expand or tighten an off-grid draft so it
 * fills an exact grid-filling scene count without losing narrative quality.
 */
function buildGridCountRepairPrompt({
  characterMode,
  draft,
  missingHandles,
  planningPrompt,
  targetCount,
}: {
  characterMode: CharacterMode
  draft: StoryboardPlanDraft
  missingHandles: string[]
  planningPrompt: string
  targetCount: GeneratedSceneCount
}): string {
  const layoutLabel = SCENE_COUNT_LAYOUT_LABELS[targetCount]
  const lastSlot = `scene${String(targetCount).padStart(2, "0")}`

  if (draft.scenes.length === 0) {
    return `${planningPrompt}

Populate all ${targetCount} ordered scene slots (scene01 through ${lastSlot}) to completely fill the ${layoutLabel} grid.`
  }

  const delta = targetCount - draft.scenes.length
  const adjustmentInstruction =
    delta > 0
      ? `Expand this ${draft.scenes.length}-scene draft to exactly ${targetCount} scenes to fill the ${layoutLabel} grid by adding ${delta} purposeful establishing, transition, or reaction beat${delta === 1 ? "" : "s"} where ${delta === 1 ? "it strengthens" : "they strengthen"} pacing. Preserve all existing key story beats and the ending.`
      : `Tighten this ${draft.scenes.length}-scene draft to exactly ${targetCount} scenes to fill the ${layoutLabel} grid by merging or removing ${Math.abs(delta)} redundant beat${Math.abs(delta) === 1 ? "" : "s"}. Preserve the full story arc, ending, and every named character.`
  const castInstruction =
    missingHandles.length === 0
      ? ""
      : `\n\nAlso include these omitted named characters in at least one scene action (${characterMode === "isolated" ? "each in their own solo scene" : "naming them by @handle"}): ${missingHandles.join(", ")}.`

  return `${adjustmentInstruction}

Populate all ${targetCount} ordered scene slots (scene01 through ${lastSlot}) and keep the concise title (60 characters maximum). Keep each action a single drawable beat (140 characters maximum), and pace timeSeconds so the board totals 4 to 30 seconds.${castInstruction}

Current draft:
${JSON.stringify(draft)}`
}

/** Combines the shared director persona with the selected shot mode's rules. */
function buildDirectorSystemPrompt(
  characterMode: CharacterMode,
  shotMode: ShotMode
): string {
  return `${buildDirectorCraftRules(characterMode)}

${DIRECTOR_SHOT_MODE_RULES[shotMode]}`
}

/** Builds the structured scene-planning brief sent to OpenAI. */
function buildPlanningPrompt({
  characterImageCount,
  characterMode,
  characterSheets,
  depthMapStyle,
  environmentImageCount,
  environmentSheets,
  shotMode,
  storyline,
  styleImageCount,
  visualStyle,
}: PlanningPromptOptions): string {
  const characterHandles = extractHandlesFromSheets(characterSheets)
  const writtenCharacterContext = buildWrittenCharacterContext(
    characterHandles,
    characterMode,
    characterSheets
  )
  const visualCharacterContext =
    characterImageCount === 0
      ? "No character reference images were supplied."
      : `${characterImageCount} character reference image${characterImageCount === 1 ? " was" : "s were"} supplied for the renderer. Depict every supplied character in at least one beat. Use @handles and concrete identifiers available in the story or written sheets; do not invent unseen visual details solely to describe those images.`
  const writtenEnvironmentContext =
    environmentSheets.length === 0
      ? "No separate environment sheets were supplied."
      : `Environment sheets — stage the beats inside these locations and name each one with its matching @handle (e.g. @XYZ) in the action, re-binding it with concrete identifiers (architecture, materials, set dressing) rather than a vague place noun:\n${environmentSheets.join(
          "\n\n---\n\n"
        )}`
  const visualEnvironmentContext =
    environmentImageCount === 0
      ? "No environment reference images were supplied."
      : `${environmentImageCount} environment reference image${environmentImageCount === 1 ? " was" : "s were"} supplied for the renderer. Use @handles and concrete identifiers available in the story or written sheets; do not invent unseen location details solely to describe those images.`
  const trimmedVisualStyle = visualStyle.trim()
  const visualStyleContext = buildPlanningVisualStyleContext(
    depthMapStyle,
    styleImageCount,
    trimmedVisualStyle
  )
  const fieldGuidance = PLANNING_FIELD_GUIDANCE[shotMode]
  const castCountGuidance =
    characterMode === "isolated"
      ? "Because isolate mode gives each character their own dedicated scene, choose a count at least as large as the named cast, capped at 12."
      : "Prefer a count at least as large as the named cast so each character can play a part, capped at 12."
  const actionSharingClause =
    characterMode === "isolated"
      ? " No other named character may share the frame; give them their own scene."
      : " Other named characters may share the frame when the story requires them."

  return `${PLANNING_SHOT_MODE_BRIEFS[shotMode]}

First set layout to a grid that fits the story — "2x2" (4 scenes), "3x2" (6 scenes), "3x3" (9 scenes), or "4x3" (12 scenes) — then write that exact number of scenes. A short logline should use "2x2" (4) or "3x2" (6) beats; a full storyline should use "3x3" (9) or "4x3" (12). ${castCountGuidance} Every cell is a story beat — do not leave unused cells. Pace the whole board so the sum of timeSeconds is between 4 and 30.

For every scene:
- action: one concise, drawable visual beat with exactly one primary subject action that ends on a visible state (140 characters maximum).${actionSharingClause}
- dialogue: only essential spoken context, otherwise an empty string
- ${fieldGuidance.shot}
- camera: the camera body whose character suits the beat
- lens: the focal length that produces the intended framing and compression
- ${fieldGuidance.movement}
- lighting: the lighting condition continuing the board's light-and-mood arc
- ${fieldGuidance.timeSeconds}

Create a concise board title (60 characters maximum).

${writtenCharacterContext}

${visualCharacterContext}

${writtenEnvironmentContext}

${visualEnvironmentContext}

${visualStyleContext}

Story material:
${storyline}`
}

/**
 * Reads the static layout-placeholder PNG for `layout` from `public/images`
 * and returns it as a base64 PNG data URL.
 *
 * @throws If the file cannot be read (should never happen for a valid preset).
 */
async function readLayoutPlaceholder(layout: {
  columns: number
  rows: number
}): Promise<string> {
  const filePath = path.join(
    process.cwd(),
    "public/images",
    `storyboards-${layout.columns}x${layout.rows}.png`
  )
  const buffer = await readFile(filePath)

  return `data:image/png;base64,${buffer.toString("base64")}`
}

/** Describes declared visual style for the planner when present. */
function buildPlanningVisualStyleContext(
  depthMapStyle: boolean,
  styleImageCount: number,
  visualStyle: string
): string {
  if (depthMapStyle) {
    return [
      "Visual style — the renderer will output a clean grayscale linear depth map of each beat. Plan framing, staging, and silhouette readability for depth geometry; do not plan colour, texture, lighting mood, or surface treatment.",
      `Written style: ${DEPTH_MAP_STYLE_PROMPT}`,
    ].join("\n")
  }

  if (visualStyle === "" && styleImageCount === 0) {
    return "No visual style was declared. Plan for photoreal live-action cinematography."
  }

  const parts = [
    "Visual style — plan lighting, mood, and drawable action language that fit this medium. Do not assume photoreal live-action if the style is non-photoreal:",
  ]

  if (visualStyle !== "") {
    parts.push(`Written style: ${visualStyle}`)
  }

  if (styleImageCount > 0) {
    parts.push(
      `${styleImageCount} visual-style reference image${styleImageCount === 1 ? " was" : "s were"} supplied for the renderer. Treat them as the authoritative look for medium, palette, and treatment.`
    )
  }

  return parts.join("\n")
}

/**
 * Written character-sheet brief for the planner, including full-cast coverage
 * when named `@handles` are present.
 */
function buildWrittenCharacterContext(
  characterHandles: string[],
  characterMode: CharacterMode,
  characterSheets: string[]
): string {
  if (characterSheets.length === 0) {
    return "No separate character sheets were supplied."
  }

  const coverage =
    characterHandles.length === 0
      ? "every described character plays a part in the story and must appear in at least one scene"
      : `every named character plays a part in the story and must appear in at least one scene (${characterHandles.join(", ")})`
  const otherCharactersInstruction =
    characterMode === "isolated"
      ? ""
      : " Name any other characters in the same frame by @handle too."

  return `Character sheets — ${coverage}. Name the primary subject of each beat with their matching @handle (e.g. @XYZ) and re-bind them with concrete identifiers (wardrobe, hair, silhouette), never pronouns.${otherCharactersInstruction}\n${characterSheets.join(
    "\n\n---\n\n"
  )}`
}

/**
 * Repairs a plan that dropped named characters using a grammar-locked
 * fixed-count schema, then folds any remaining `@handles` into scene actions
 * so generation cannot fail on cast coverage or schema validation.
 */
async function ensurePlanCoversCharacters({
  characterHandles,
  characterMode,
  fallbackTitle,
  plan,
}: {
  characterHandles: string[]
  characterMode: CharacterMode
  fallbackTitle: string
  plan: StoryboardPlan
}): Promise<StoryboardPlan> {
  const missingHandles = missingCharacterHandles(plan.scenes, characterHandles)

  if (missingHandles.length === 0) {
    return plan
  }

  let nextPlan = plan
  const sceneCount = plan.scenes.length

  if (isValidGeneratedSceneCount(sceneCount)) {
    try {
      const { output: repaired } = await generateText({
        maxRetries: 1,
        model: openai("gpt-5.4-mini"),
        output: Output.object({
          description: `The same ${sceneCount}-scene storyboard plan with revised actions that name every omitted character.`,
          name: "storyboard_plan_cast_repair",
          schema: buildFixedCountPlanSchema(sceneCount),
        }),
        prompt: buildCastRepairPrompt(characterMode, missingHandles, plan),
        system:
          "You are a storyboard director repairing a plan so every named character appears.",
      })

      if (repaired !== undefined) {
        nextPlan = normalizeStoryboardPlanDraft(
          extractFixedCountPlan(repaired),
          fallbackTitle
        )
      }
    } catch (error) {
      console.error("Cast-coverage repair failed:", error)
    }
  }

  return {
    ...nextPlan,
    scenes: foldMissingHandlesIntoScenes(
      nextPlan.scenes,
      characterHandles,
      characterMode
    ),
  }
}

/**
 * Ensures the normalized draft fills an exact storyboard grid (4, 6, 9, or 12
 * scenes). When the first pass drifts off-grid (for example, 8 scenes instead
 * of 9), runs one director pass against a fixed-slot schema whose grammar
 * guarantees the exact target scene count.
 */
async function ensurePlanFillsGrid({
  characterHandles,
  characterMode,
  declaredLayout,
  directorSystemPrompt,
  draft,
  fallbackTitle,
  planningPrompt,
}: {
  characterHandles: string[]
  characterMode: CharacterMode
  declaredLayout: GeneratedLayoutKey
  directorSystemPrompt: string
  draft: StoryboardPlanDraft
  fallbackTitle: string
  planningPrompt: string
}): Promise<StoryboardPlan> {
  if (isValidGeneratedSceneCount(draft.scenes.length)) {
    return draft
  }

  const targetCount = resolveTargetSceneCount(
    draft.scenes.length,
    declaredLayout
  )
  const missingHandles = missingCharacterHandles(draft.scenes, characterHandles)
  const { output: repaired } = await generateText({
    maxRetries: 1,
    model: openai("gpt-5.4-mini"),
    output: Output.object({
      description: `A storyboard plan filling the exact ${SCENE_COUNT_LAYOUT_LABELS[targetCount]} grid with ${targetCount} ordered scenes.`,
      name: "storyboard_plan_fixed_grid",
      schema: buildFixedCountPlanSchema(targetCount),
    }),
    prompt: buildGridCountRepairPrompt({
      characterMode,
      draft,
      missingHandles,
      planningPrompt,
      targetCount,
    }),
    system: directorSystemPrompt,
  })

  if (repaired === undefined) {
    throw new Error("The planner returned no grid-aligned storyboard plan.")
  }

  return normalizeStoryboardPlanDraft(
    extractFixedCountPlan(repaired),
    fallbackTitle
  )
}
