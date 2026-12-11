/**
 * Frame-strip composer and procedural pose-guide rasterizer for multi-frame sprite animation:
 * - "Copy it, then describe each frame": tile an approved base sprite N times into a uniform grid.
 * - "Give motion a pose to follow": compose rough color-coded mannequin pose guides for Nano Banana 3 edit.
 */
import { blitRgba, createRgba, scaleNearestRgba, type RgbaImage } from "./png"
import type { SpriteRect } from "./sprite-slicer"

export interface SheetLayoutResult {
  image: RgbaImage
  rects: SpriteRect[]
  cols: number
  rows: number
  cellWidth: number
  cellHeight: number
}

export interface RepeatedFrameSheetOptions {
  /** Number of columns in the grid (defaults to a balanced rectangle, e.g. 5×2 for 10 frames). */
  cols?: number
  /** Transparent pixel padding around each cell (default `0`). */
  padding?: number
  /** Prefix for generated SpriteRect names (default `"frame"`). */
  namePrefix?: string
}

export interface PoseGuideSheetOptions {
  cols?: number
  cellWidth?: number
  cellHeight?: number
  padding?: number
  namePrefix?: string
}

export const POSE_PRESETS = ["run", "walk", "idle", "attack", "cast"] as const
export type PosePreset = (typeof POSE_PRESETS)[number]

export const POSE_DIRECTIONS = ["s", "se", "e", "ne", "n", "nw", "w", "sw"] as const
export type PoseDirection = (typeof POSE_DIRECTIONS)[number]

export interface StickPoseJoints {
  head: [number, number]
  neck: [number, number]
  hip: [number, number]
  leftShoulder: [number, number]
  leftElbow: [number, number]
  leftHand: [number, number]
  rightShoulder: [number, number]
  rightElbow: [number, number]
  rightHand: [number, number]
  leftKnee: [number, number]
  leftFoot: [number, number]
  rightKnee: [number, number]
  rightFoot: [number, number]
}

export interface PresetPoseOptions {
  frameCount?: number
  direction?: PoseDirection
  cellWidth?: number
  cellHeight?: number
}

export function chooseGridCols(count: number, explicitCols?: number): { cols: number; rows: number } {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`river: frame count must be a positive integer (got ${String(count)})`)
  }
  if (explicitCols !== undefined) {
    if (!Number.isInteger(explicitCols) || explicitCols < 1) {
      throw new Error(`river: cols must be a positive integer (got ${String(explicitCols)})`)
    }
    const cols = Math.min(count, explicitCols)
    return { cols, rows: Math.ceil(count / cols) }
  }
  if (count <= 6) return { cols: count, rows: 1 }
  if (count === 8) return { cols: 4, rows: 2 }
  if (count === 10) return { cols: 5, rows: 2 }
  if (count === 12) return { cols: 4, rows: 3 }
  const cols = Math.ceil(Math.sqrt(count))
  return { cols, rows: Math.ceil(count / cols) }
}

/** Tile a single approved base sprite `count` times into an evenly spaced reference grid. */
export function buildRepeatedFrameSheet(
  frame: RgbaImage,
  count: number,
  opts: RepeatedFrameSheetOptions = {},
): SheetLayoutResult {
  const padding = Math.max(0, Math.round(opts.padding ?? 0))
  const prefix = opts.namePrefix?.trim() || "frame"
  const { cols, rows } = chooseGridCols(count, opts.cols)
  const cellW = frame.width + padding * 2
  const cellH = frame.height + padding * 2
  const sheet = createRgba(cols * cellW, rows * cellH)
  const rects: SpriteRect[] = []

  for (let i = 0; i < count; i++) {
    const c = i % cols
    const r = Math.floor(i / cols)
    const x = c * cellW
    const y = r * cellH
    blitRgba(sheet, frame, x + padding, y + padding)
    rects.push({
      id: `${prefix}_${String(i + 1).padStart(2, "0")}`,
      name: `${prefix}_${String(i + 1).padStart(2, "0")}`,
      x,
      y,
      w: cellW,
      h: cellH,
    })
  }

  return { image: sheet, rects, cols, rows, cellWidth: cellW, cellHeight: cellH }
}

/** Pack an ordered list of individual pose-guide frames into a uniform sprite sheet canvas. */
export function buildPoseGuideSheet(
  frames: readonly RgbaImage[],
  opts: PoseGuideSheetOptions = {},
): SheetLayoutResult {
  if (frames.length === 0) throw new Error("river: buildPoseGuideSheet requires at least one frame")
  const padding = Math.max(0, Math.round(opts.padding ?? 0))
  const prefix = opts.namePrefix?.trim() || "pose"
  const baseW = opts.cellWidth ?? Math.max(...frames.map((f) => f.width))
  const baseH = opts.cellHeight ?? Math.max(...frames.map((f) => f.height))
  const { cols, rows } = chooseGridCols(frames.length, opts.cols)
  const cellW = baseW + padding * 2
  const cellH = baseH + padding * 2
  const sheet = createRgba(cols * cellW, rows * cellH)
  const rects: SpriteRect[] = []

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!
    const fitted = f.width === baseW && f.height === baseH ? f : scaleNearestRgba(f, baseW, baseH)
    const c = i % cols
    const r = Math.floor(i / cols)
    const x = c * cellW
    const y = r * cellH
    blitRgba(sheet, fitted, x + padding, y + padding)
    rects.push({
      id: `${prefix}_${String(i + 1).padStart(2, "0")}`,
      name: `${prefix}_${String(i + 1).padStart(2, "0")}`,
      x,
      y,
      w: cellW,
      h: cellH,
    })
  }

  return { image: sheet, rects, cols, rows, cellWidth: cellW, cellHeight: cellH }
}

function drawDisc(img: RgbaImage, cx: number, cy: number, radius: number, color: readonly [number, number, number, number]): void {
  const r2 = radius * radius
  const x0 = Math.max(0, Math.floor(cx - radius))
  const x1 = Math.min(img.width - 1, Math.ceil(cx + radius))
  const y0 = Math.max(0, Math.floor(cy - radius))
  const y1 = Math.min(img.height - 1, Math.ceil(cy + radius))
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx
      const dy = y - cy
      if (dx * dx + dy * dy <= r2) {
        const off = (y * img.width + x) * 4
        img.data[off] = color[0]
        img.data[off + 1] = color[1]
        img.data[off + 2] = color[2]
        img.data[off + 3] = color[3]
      }
    }
  }
}

function drawCapsule(
  img: RgbaImage,
  p0: readonly [number, number],
  p1: readonly [number, number],
  radius: number,
  color: readonly [number, number, number, number],
): void {
  const dx = p1[0] - p0[0]
  const dy = p1[1] - p0[1]
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 2))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    drawDisc(img, p0[0] + dx * t, p0[1] + dy * t, radius, color)
  }
}

/** Rasterize a color-coded mannequin pose guide (OpenPose-inspired colors) from normalized `[0..1]` joint coordinates. */
export function rasterizeStickPose(joints: StickPoseJoints, width: number, height: number): RgbaImage {
  const img = createRgba(width, height)
  const pt = (p: readonly [number, number]): [number, number] => [p[0] * width, p[1] * height]
  const limbR = Math.max(1.5, Math.min(width, height) * 0.035)
  const headR = Math.max(3, Math.min(width, height) * 0.085)

  // Distinct limb colors so the model can easily separate left/right and front/back limbs.
  const COL_TORSO: readonly [number, number, number, number] = [255, 220, 60, 255]
  const COL_HEAD: readonly [number, number, number, number] = [255, 95, 95, 255]
  const COL_L_ARM: readonly [number, number, number, number] = [60, 220, 120, 255]
  const COL_R_ARM: readonly [number, number, number, number] = [60, 170, 255, 255]
  const COL_L_LEG: readonly [number, number, number, number] = [190, 90, 255, 255]
  const COL_R_LEG: readonly [number, number, number, number] = [255, 135, 50, 255]

  // Legs
  drawCapsule(img, pt(joints.hip), pt(joints.leftKnee), limbR, COL_L_LEG)
  drawCapsule(img, pt(joints.leftKnee), pt(joints.leftFoot), limbR, COL_L_LEG)
  drawCapsule(img, pt(joints.hip), pt(joints.rightKnee), limbR, COL_R_LEG)
  drawCapsule(img, pt(joints.rightKnee), pt(joints.rightFoot), limbR, COL_R_LEG)

  // Torso + shoulders
  drawCapsule(img, pt(joints.neck), pt(joints.hip), limbR * 1.45, COL_TORSO)
  drawCapsule(img, pt(joints.leftShoulder), pt(joints.rightShoulder), limbR, COL_TORSO)

  // Arms
  drawCapsule(img, pt(joints.leftShoulder), pt(joints.leftElbow), limbR, COL_L_ARM)
  drawCapsule(img, pt(joints.leftElbow), pt(joints.leftHand), limbR, COL_L_ARM)
  drawCapsule(img, pt(joints.rightShoulder), pt(joints.rightElbow), limbR, COL_R_ARM)
  drawCapsule(img, pt(joints.rightElbow), pt(joints.rightHand), limbR, COL_R_ARM)

  // Head
  const headCenter = pt(joints.head)
  drawDisc(img, headCenter[0], headCenter[1], headR, COL_HEAD)
  return img
}

function directionYaw(dir: PoseDirection): number {
  switch (dir) {
    case "s":
      return 0
    case "se":
      return Math.PI * 0.25
    case "e":
      return Math.PI * 0.5
    case "ne":
      return Math.PI * 0.75
    case "n":
      return Math.PI
    case "nw":
      return -Math.PI * 0.75
    case "w":
      return -Math.PI * 0.5
    case "sw":
      return -Math.PI * 0.25
  }
}

/** Project a 3D character-space point (x=right, y=up, z=forward) to normalized 2D `[0..1]` canvas coords. */
function project3D(x: number, y: number, z: number, yaw: number): [number, number] {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const rx = x * cos + z * sin
  const rz = -x * sin + z * cos
  // Slight top-down 2.5D isometric tilt (~25 degrees) typical for pixel battle arenas.
  const screenX = 0.5 + rx * 0.32
  const screenY = 0.84 - y * 0.62 + rz * 0.11
  return [Math.max(0.05, Math.min(0.95, screenX)), Math.max(0.05, Math.min(0.95, screenY))]
}

/** Generate procedural color-coded mannequin pose frames for common game animations in any of 8 directions. */
export function buildPresetPoseFrames(preset: PosePreset, opts: PresetPoseOptions = {}): RgbaImage[] {
  const count = opts.frameCount ?? (preset === "idle" ? 4 : preset === "attack" || preset === "cast" ? 6 : 8)
  if (!Number.isInteger(count) || count < 1 || count > 32) {
    throw new Error(`river: preset pose frameCount must be 1..32 (got ${String(count)})`)
  }
  const direction: PoseDirection = opts.direction ?? "se"
  const cellW = opts.cellWidth ?? 128
  const cellH = opts.cellHeight ?? 128
  const yaw = directionYaw(direction)
  const frames: RgbaImage[] = []

  for (let i = 0; i < count; i++) {
    const u = i / count
    const phase = u * Math.PI * 2
    let bob = 0
    let lean = 0
    let lLegSwing = 0
    let rLegSwing = 0
    let lKneeLift = 0
    let rKneeLift = 0
    let lArmSwing = 0
    let rArmSwing = 0
    let rArmLift = 0
    let lArmLift = 0

    switch (preset) {
      case "run": {
        bob = Math.abs(Math.sin(phase)) * 0.08
        lean = 0.16
        lLegSwing = Math.sin(phase) * 0.42
        rLegSwing = -lLegSwing
        lKneeLift = Math.max(0, Math.cos(phase)) * 0.16
        rKneeLift = Math.max(0, -Math.cos(phase)) * 0.16
        lArmSwing = -lLegSwing * 0.9
        rArmSwing = lLegSwing * 0.9
        break
      }
      case "walk": {
        bob = Math.abs(Math.sin(phase)) * 0.035
        lean = 0.05
        lLegSwing = Math.sin(phase) * 0.24
        rLegSwing = -lLegSwing
        lKneeLift = Math.max(0, Math.cos(phase)) * 0.07
        rKneeLift = Math.max(0, -Math.cos(phase)) * 0.07
        lArmSwing = -lLegSwing * 0.7
        rArmSwing = lLegSwing * 0.7
        break
      }
      case "idle": {
        bob = Math.sin(phase) * 0.025
        lArmLift = Math.sin(phase) * 0.04
        rArmLift = -Math.sin(phase) * 0.04
        break
      }
      case "attack": {
        // Anticipation -> strike -> follow-through.
        const strike = Math.sin(u * Math.PI)
        lean = -0.1 + strike * 0.34
        rArmSwing = -0.35 + strike * 0.85
        rArmLift = 0.25 + (1 - u) * 0.15
        lArmSwing = -strike * 0.3
        lLegSwing = strike * 0.22
        rLegSwing = -strike * 0.18
        break
      }
      case "cast": {
        const surge = Math.sin(u * Math.PI)
        bob = surge * 0.06
        lean = -0.08 + surge * 0.18
        lArmLift = 0.25 + surge * 0.4
        rArmLift = 0.25 + surge * 0.4
        lArmSwing = 0.2 + surge * 0.35
        rArmSwing = 0.2 + surge * 0.35
        break
      }
    }

    const hipY = 0.48 + bob
    const neckY = 0.8 + bob
    const headY = 0.94 + bob
    const shoulderW = 0.22
    const hipW = 0.13

    const joints: StickPoseJoints = {
      head: project3D(0, headY, lean * 1.1, yaw),
      neck: project3D(0, neckY, lean, yaw),
      hip: project3D(0, hipY, 0, yaw),
      leftShoulder: project3D(-shoulderW, neckY - 0.03, lean, yaw),
      leftElbow: project3D(-shoulderW * 1.15, neckY - 0.18 + lArmLift * 0.5, lean + lArmSwing * 0.5, yaw),
      leftHand: project3D(-shoulderW * 1.1, neckY - 0.3 + lArmLift, lean + lArmSwing, yaw),
      rightShoulder: project3D(shoulderW, neckY - 0.03, lean, yaw),
      rightElbow: project3D(shoulderW * 1.15, neckY - 0.18 + rArmLift * 0.5, lean + rArmSwing * 0.5, yaw),
      rightHand: project3D(shoulderW * 1.1, neckY - 0.3 + rArmLift, lean + rArmSwing, yaw),
      leftKnee: project3D(-hipW, hipY * 0.52 + lKneeLift, lLegSwing * 0.55, yaw),
      leftFoot: project3D(-hipW, Math.max(0.02, lKneeLift * 0.7), lLegSwing, yaw),
      rightKnee: project3D(hipW, hipY * 0.52 + rKneeLift, rLegSwing * 0.55, yaw),
      rightFoot: project3D(hipW, Math.max(0.02, rKneeLift * 0.7), rLegSwing, yaw),
    }

    frames.push(rasterizeStickPose(joints, cellW, cellH))
  }

  return frames
}
