import type { Track } from './track';
import type { KartState, KartInput, PhysicsParams } from './physics';
import { createKart, forwardSpeed, DEFAULT_PHYSICS } from './physics';
import { steerTowardPoint } from './autopilot';

/**
 * Computer players.
 * Pure: same state in => same input out, so behavior is fully unit-testable.
 * The engine wires these to the shared physics and to per-kart meshes.
 */

export interface OpponentSpec {
  name: string;
  /** chassis color of the opponent's kart */
  color: number;
  /** progress (0..1) along the track where the opponent spawns */
  spawnProgress: number;
  /** preferred lateral offset from the centerline in track units (world units along the
   *  track normal). Exactly half the ribbon is 8; keep inside ±(halfWidth-1.7).
   *  Distinct per opponent so they drive in different lines. */
  preferredLateral: number;
  /** throttle personality multiplier (1 = equal to the player, <1 = slightly slower) */
  speedFactor: number;
}

/**
 * Nine computer players ahead of the player on the start straight.
 * Three-line grid: every kart shares one of three distinct lateral lines
 * (-3.4, 0.0, +3.4) and karts in the same line are staggered at least three
 * grid slots (~17 units) apart, so no two boxes ever touch. Adjacent slots
 * are in different lines (3.4 units apart laterally — safely clear).
 * Distinct chassis colors and mildly-differentised speed factors.
 */
export const DEFAULT_OPPONENTS: readonly OpponentSpec[] = Object.freeze([
  { name: 'Blue', color: 0x2471d3, spawnProgress: 0.038, preferredLateral: -3.4, speedFactor: 1.22 },
  { name: 'Purple', color: 0x9b59b6, spawnProgress: 0.0435, preferredLateral: 0.0, speedFactor: 1.16 },
  { name: 'Teal', color: 0x1abc9c, spawnProgress: 0.049, preferredLateral: 3.4, speedFactor: 1.24 },
  { name: 'Amber', color: 0xe67e22, spawnProgress: 0.0545, preferredLateral: -3.4, speedFactor: 1.14 },
  { name: 'Lime', color: 0x8ac926, spawnProgress: 0.060, preferredLateral: 0.0, speedFactor: 1.10 },
  { name: 'Pink', color: 0xe84393, spawnProgress: 0.0655, preferredLateral: 3.4, speedFactor: 1.20 },
  { name: 'Cyan', color: 0x00b8d4, spawnProgress: 0.071, preferredLateral: -3.4, speedFactor: 1.18 },
  { name: 'Brown', color: 0x8d6e63, spawnProgress: 0.0765, preferredLateral: 0.0, speedFactor: 1.08 },
  { name: 'Grey', color: 0xd7d7d0, spawnProgress: 0.082, preferredLateral: 3.4, speedFactor: 1.12 },
]);

/**
 * Physics for computer players: slightly faster on straights than the player.
 * The cap above the player's maxForwardSpeed is what makes them hard to catch.
 * Computer players keep full lateral grip (no high-speed fade) — the fade is
 * a player-tractability penalty, so the field stays hard to catch.
 */
export const DEFAULT_OPPONENT_PHYSICS: PhysicsParams = Object.freeze({
  ...DEFAULT_PHYSICS,
  maxForwardSpeed: 68,
  speedSensitiveGrip: undefined,
});

/** Absolute top speed the computer players hold on straights (world units/s). */
export const MAX_OPPONENT_SPEED = 64;

/**
 * Rubber-banding: the straight-line target-speed ceiling and physical
 * max-speed ceiling of an opponent rise by this factor once the player is
 * ahead of them, so the field chases down anyone in front. Corner
 * braking is left untouched — the boost only raises the straight ceiling.
 */
export const RUBBER_BAND_MAX_BOOST = 0.35;

/** Gap (world units) at which the full rubber-band boost applies. */
export const RUBBER_BAND_FULL_BOOST_AT = 30;

/**
 * Wrap-safe signed progress of the player relative to a kart, in world
 * units: positive when the player is ahead of the kart, negative when
 * behind, 0 when level. Uses the track's centerline progress, so the race
 * loop wraps correctly at the start/finish line.
 */
export function relativeProgress(track: Track, kart: KartState, player: KartState): number {
  const kartProgress = track.closestPoint(kart.x, kart.z).progress;
  const playerProgress = track.closestPoint(player.x, player.z).progress;
  let d = playerProgress - kartProgress;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d * track.length;
}

/**
 * Rubber-band multiplier for an opponent kart. 1 when the player is not
 * ahead; ramps linearly to 1 + maxBoost (default 1.35) once the player is
 * `fullBoostAt` (default 30) world units ahead. Never below 1 — the field
 * never slows to help anyone stay in front.
 */
export function rubberBandFactor(
  relative: number,
  opts: { maxBoost?: number; fullBoostAt?: number } = {},
): number {
  const maxBoost = opts.maxBoost ?? RUBBER_BAND_MAX_BOOST;
  const fullBoostAt = opts.fullBoostAt ?? RUBBER_BAND_FULL_BOOST_AT;
  if (relative <= 0) return 1;
  return 1 + Math.min(1, relative / fullBoostAt) * maxBoost;
}

/** How many centerline samples ahead to aim at when steering. */
export const LOOKAHEAD_SAMPLES = 26;

/** Margin kept inside the asphalt so karts never ride the very edge. */
export const RIBBON_MARGIN = 1.7;

/** Small gap between two kart geometries when testing overlaps (world units). */
export const DEFAULT_HALF_WIDTH = 0.75;
export const DEFAULT_HALF_LENGTH = 1.35;

/** Build a fresh kart state for the given spec (positioned on the ribbon). */
export function spawnOpponent(track: Track, spec: OpponentSpec): KartState {
  const p = track.pointAt(spec.spawnProgress, spec.preferredLateral);
  const tangent = track.tangentAt(spec.spawnProgress);
  return createKart(p.x, p.z, Math.atan2(tangent.tx, tangent.tz));
}

/** Lateral offset (track left-normal direction, world units) of a point relative to the track. */
export function lateralOffset(track: Track, x: number, z: number): number {
  const n = track.closestPoint(x, z);
  const s = track.getSample(n.index);
  return (x - s.x) * s.nx + (z - s.z) * s.nz;
}

/**
 * The opponent's control input for one frame.
 * Follows its preferred line through corners and straights at full pace —
 * no deliberate distance-keeping from the player; any contact is settled
 * by the physical OBB collision resolution. Throttles back in tight corners
 * and chases past the normal straight-line ceiling when the player is ahead
 * (rubber banding, see `rubberBandFactor`).
 */
export function opponentInput(
  track: Track,
  kart: KartState,
  spec: OpponentSpec,
  opts: { lookahead?: number; rubberBand?: number } = {},
): KartInput {
  const rubberBand = opts.rubberBand ?? 1;
  const n = track.closestPoint(kart.x, kart.z);
  const fwd = forwardSpeed(kart);

  // Aim at a point on the preferred line ahead of the kart. Corner-aware
  // lookahead: shorter in sharp corners so the aim point stays on the ribbon,
  // longer on straights (predictive driving).
  const localRadius = track.radiusAt(n.index);
  const cornerAware = Math.max(0, Math.min(1, 1 - localRadius / 130));
  const lookahead = Math.max(9, Math.round((opts.lookahead ?? LOOKAHEAD_SAMPLES) * (1 - cornerAware * 0.62)));
  const aimSample = track.getSample((n.index + lookahead) % track.samples.length);
  const limit = track.halfWidth - RIBBON_MARGIN;
  const aimLateral = Math.max(-limit, Math.min(limit, spec.preferredLateral));
  const targetX = aimSample.x + aimSample.nx * aimLateral;
  const targetZ = aimSample.z + aimSample.nz * aimLateral;
  const steer = steerTowardPoint(kart, targetX, targetZ);

  // Slowest corner ahead decides the pace: brake when the kart moves faster
  // than the corner can take it (speed-proportional lookahead window).
  const lookaheadN = Math.max(30, Math.min(96, Math.round(fwd * 1.5)));
  let radius = track.radiusAt(n.index);
  for (let i = 4; i <= lookaheadN; i += 4) {
    const r = track.radiusAt((n.index + i) % track.samples.length);
    if (r < radius) radius = r;
  }
  // Rubber band: when the player is ahead of the kart the straight-line
  // ceiling is raised so the chase can actually get going. Corner targets
  // (sqrt-radius limited) are untouched — the kart keeps braking like itself.
  const sqrtSpeed = Number.isFinite(radius) ? 7.2 * Math.sqrt(radius) : Infinity;
  const isStraight = sqrtSpeed >= MAX_OPPONENT_SPEED;
  const targetSpeed = isStraight
    ? MAX_OPPONENT_SPEED * rubberBand
    : Math.max(16, Math.min(MAX_OPPONENT_SPEED, sqrtSpeed));

  let throttle: number;
  if (fwd > targetSpeed + 3) {
    throttle = -0.9;
  } else {
    throttle = Math.abs(steer) > 0.55 ? 0.45 : 1;
    throttle *= spec.speedFactor;
  }

  return { steer, throttle: Math.max(-1, Math.min(1, throttle)), handbrake: false };
}

// ---------------------------------------------------------------------------
// Bounding-box collision (oriented rectangles, aka OBBs)
// ---------------------------------------------------------------------------

/** World-space corners of a kart's bounding box. */
export function kartObbCorners(
  kart: KartState,
  halfWidth: number = DEFAULT_HALF_WIDTH,
  halfLength: number = DEFAULT_HALF_LENGTH,
): Array<{ x: number; z: number }> {
  const fx = Math.sin(kart.heading);
  const fz = Math.cos(kart.heading);
  // right vector (perpendicular to forward in the XZ plane)
  const rx = fz;
  const rz = -fx;
  const pts: Array<{ x: number; z: number }> = [];
  for (const [sFx, sRx] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
    pts.push({
      x: kart.x + rx * halfWidth * sRx + fx * halfLength * sFx,
      z: kart.z + rz * halfWidth * sRx + fz * halfLength * sFx,
    });
  }
  return pts;
}

function projectCorners(
  corners: Array<{ x: number; z: number }>,
  ax: number,
  az: number,
): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const p of corners) {
    const d = p.x * ax + p.z * az;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max];
}

/**
 * Shortest-translation-vector between the bounding boxes of two karts.
 * Returns the vector that pushes `a` out of the overlap (unit axis × depth),
 * or null when the boxes do not intersect.
 * Pure: same states in => same vector out.
 */
export function obbCollision(
  a: KartState,
  b: KartState,
  halfWidth: number = DEFAULT_HALF_WIDTH,
  halfLength: number = DEFAULT_HALF_LENGTH,
): { dx: number; dz: number; depth: number } | null {
  const cornersA = kartObbCorners(a, halfWidth, halfLength);
  const cornersB = kartObbCorners(b, halfWidth, halfLength);

  const axes: Array<{ x: number; z: number }> = [];
  const fwdA = { x: Math.sin(a.heading), z: Math.cos(a.heading) };
  const rightA = { x: Math.cos(a.heading), z: -Math.sin(a.heading) };
  const fwdB = { x: Math.sin(b.heading), z: Math.cos(b.heading) };
  const rightB = { x: Math.cos(b.heading), z: -Math.sin(b.heading) };
  axes.push(rightA, fwdA, rightB, fwdB);

  let bestDepth = Infinity;
  let bestAxis: { x: number; z: number } | null = null;

  for (const axis of axes) {
    const [minA, maxA] = projectCorners(cornersA, axis.x, axis.z);
    const [minB, maxB] = projectCorners(cornersB, axis.x, axis.z);
    const depth = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (depth <= 0) return null; // separating axis found — no overlap
    if (depth < bestDepth) {
      bestDepth = depth;
      bestAxis = axis;
    }
  }

  if (!bestAxis) return null;

  // Orient the axis from B toward A so the vector pushes A away from B.
  const dirX = a.x - b.x;
  const dirZ = a.z - b.z;
  const dot = bestAxis.x * dirX + bestAxis.z * dirZ;
  const s = dot < 0 ? -1 : 1;
  return { dx: bestAxis.x * s * bestDepth, dz: bestAxis.z * s * bestDepth, depth: bestDepth };
}

/**
 * Positional correction (+ a soft velocity response) so `a` leaves `b`'s box.
 * Returns whether a collision was resolved.
 * `shareA`: fraction of positional correction applied to A (0.5 = split).
 */
export function pushApart(
  a: KartState,
  b: KartState,
  shareA: number = 0.5,
  restitution: number = 0.35,
  halfWidth?: number,
  halfLength?: number,
): boolean {
  const mtv = obbCollision(a, b, halfWidth, halfLength);
  if (!mtv) return false;
  const len = Math.hypot(mtv.dx, mtv.dz);
  if (len < 1e-9) return true; // overlapping but no meaningful axis — just report

  // positional correction
  a.x += mtv.dx * shareA;
  a.z += mtv.dz * shareA;
  b.x -= mtv.dx * (1 - shareA);
  b.z -= mtv.dz * (1 - shareA);

  // soft velocity separation along the normal
  const nx = mtv.dx / len;
  const nz = mtv.dz / len;
  const relN = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  if (relN < 0) {
    const j = -(1 + restitution) * relN / 2;
    a.vx += j * nx;
    a.vz += j * nz;
    b.vx -= j * nx;
    b.vz -= j * nz;
  }
  return true;
}

/**
 * Resolve the player's bounding box against every opponent kart.
 * Returns the number of collisions resolved.
 */
export function resolveCollisions(
  player: KartState,
  opponents: KartState[],
  opts: { sharePlayer?: number; restitution?: number; halfWidth?: number; halfLength?: number } = {},
): number {
  const sharePlayer = opts.sharePlayer ?? 0.55;
  const restitution = opts.restitution ?? 0.35;
  let resolved = 0;
  for (const opp of opponents) {
    if (pushApart(player, opp, sharePlayer, restitution, opts.halfWidth, opts.halfLength)) {
      resolved++;
    }
  }
  return resolved;
}
