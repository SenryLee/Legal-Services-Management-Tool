/**
 * Analytical Damped Spring & Liquid Glass Physics Constants
 * Directly faithful to liquidglass.onemorethink.dev (engine.ts / controls/glass/physics.ts)
 * Unconditionally stable at 60 / 120 / 240Hz with strict idle-zero convergence.
 */

export interface SpringConfig {
  /** Angular frequency ω (rad/s) */
  omega: number
  /** Damping ratio ζ (<1 underdamped bounce, 1.0 critical, >1 overdamped) */
  zeta: number
}

export const GLASS_SPRINGS = {
  /** Tactile press feedback — crisp micro-bounce */
  press: { omega: 16, zeta: 0.60 },
  /** Out-of-phase horizontal hover jelly wobble */
  hoverX: { omega: 17, zeta: 0.42 },
  /** Out-of-phase vertical hover jelly wobble (slightly slower & bouncier) */
  hoverY: { omega: 12, zeta: 0.34 },
  /** Sliding magnifying lens for tabs & nav indicators */
  slide: { omega: 14, zeta: 0.75 },
  /** Quick desktop productivity slide (tempo: 'quick') */
  slideQuick: { omega: 20, zeta: 0.78 },
  /** Pointer-following rubber-band drag */
  drag: { omega: 40, zeta: 0.999 },
  /** Spring snap-back after pointer release */
  release: { omega: 15, zeta: 0.48 },
} as const satisfies Record<string, SpringConfig>

export interface SpringState {
  x: number
  v: number
  target: number
}

export function createSpring(initial = 0): SpringState {
  return { x: initial, v: 0, target: initial }
}

/**
 * Exact analytical integration of x'' + 2ζω x' + ω² (x - target) = 0 over dt (seconds).
 * Returns true if still moving, false once settled (idle-zero).
 */
export function stepSpring(state: SpringState, config: SpringConfig, dt: number): boolean {
  const clampedDt = Math.min(Math.max(dt, 0), 0.064)
  const x0 = state.x - state.target
  const v0 = state.v
  const { omega, zeta } = config

  const epsX = 5e-4 * Math.max(1, Math.abs(state.target))
  if (Math.abs(x0) < epsX && Math.abs(v0) < 0.005) {
    state.x = state.target
    state.v = 0
    return false
  }

  let nextX0: number
  let nextV: number

  if (zeta < 1 - 1e-4) {
    // Underdamped
    const wd = omega * Math.sqrt(1 - zeta * zeta)
    const decay = Math.exp(-zeta * omega * clampedDt)
    const cos = Math.cos(wd * clampedDt)
    const sin = Math.sin(wd * clampedDt)
    const c1 = x0
    const c2 = (v0 + zeta * omega * x0) / wd
    nextX0 = decay * (c1 * cos + c2 * sin)
    nextV = decay * ((c2 * wd - c1 * zeta * omega) * cos - (c1 * wd + c2 * zeta * omega) * sin)
  } else if (zeta > 1 + 1e-4) {
    // Overdamped
    const sq = Math.sqrt(zeta * zeta - 1)
    const r1 = -omega * (zeta - sq)
    const r2 = -omega * (zeta + sq)
    const c2 = (v0 - r1 * x0) / (r2 - r1)
    const c1 = x0 - c2
    const e1 = Math.exp(r1 * clampedDt)
    const e2 = Math.exp(r2 * clampedDt)
    nextX0 = c1 * e1 + c2 * e2
    nextV = c1 * r1 * e1 + c2 * r2 * e2
  } else {
    // Critically damped
    const decay = Math.exp(-omega * clampedDt)
    const c1 = x0
    const c2 = v0 + omega * x0
    nextX0 = decay * (c1 + c2 * clampedDt)
    nextV = decay * (c2 - omega * (c1 + c2 * clampedDt))
  }

  state.x = state.target + nextX0
  state.v = nextV

  if (Math.abs(nextX0) < epsX && Math.abs(nextV) < 0.005) {
    state.x = state.target
    state.v = 0
    return false
  }
  return true
}

/**
 * Liquid Glass rubber-band displacement formula (PULL).
 * Provides natural gelatinous resistance when dragging a pressed glass control.
 */
export function rubberBand(offset: number, limit: number, coefficient = 0.55): number {
  if (limit <= 0 || offset === 0) return 0
  const abs = Math.abs(offset)
  return Math.sign(offset) * limit * (1 - 1 / ((abs * coefficient) / limit + 1))
}

/**
 * Area-preserving liquid stretch from displacement vector.
 * When stretched along one axis by factor s, perpendicular axis contracts by 1 / sqrt(s).
 */
export function areaPreservingStretch(dx: number, dy: number, maxStretch: number, limit: number) {
  if (limit <= 0) return { sx: 1, sy: 1 }
  const nx = Math.min(Math.abs(dx) / limit, 1)
  const ny = Math.min(Math.abs(dy) / limit, 1)
  const stretchX = 1 + nx * maxStretch
  const stretchY = 1 + ny * maxStretch
  return {
    sx: stretchX / Math.sqrt(stretchY),
    sy: stretchY / Math.sqrt(stretchX),
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
