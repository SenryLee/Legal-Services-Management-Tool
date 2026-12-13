/**
 * Global Liquid Glass Interaction Engine & SVG Edge-Refraction Provider.
 *
 * Implements:
 * 1. Exact analytical damped-spring jelly deformation on press & release (SPRINGS.press / hoverX / hoverY).
 * 2. Area-preserving rubber-band pointer pull while holding down glass controls (PULL).
 * 3. Strict Lighting Discipline: NO idle hover cursor glow; color-preserving press-point flash (LIGHT + GLOW).
 * 4. Idle-zero rAF loop: stops ticking immediately once all springs converge.
 * 5. Automatic prefers-reduced-motion degradation.
 */

import { useEffect, useMemo } from 'react'
import {
  areaPreservingStretch,
  createSpring,
  GLASS_SPRINGS,
  prefersReducedMotion,
  rubberBand,
  stepSpring,
  type SpringState,
} from './physics'
import { createRefractionMap } from './refractionMap'

const INTERACTIVE_SELECTOR = [
  'button:not(:disabled):not(.ledger-title):not(.ledger-reference):not(.reference-chip):not(.agenda-row):not(.record-line):not(.invoice-link):not(.note-card):not(.draft-select):not(.calendar-day):not(.search-result):not(.project-row):not(.tree-add):not(.file-row)',
  '.ledger-export > summary',
  '.brand-emblem-btn',
].join(',')

const ROW_PRESS_SELECTOR = [
  '.agenda-row',
  '.record-line',
  '.invoice-link',
  '.note-card',
  '.draft-select',
  '.calendar-day:not(.empty)',
  '.search-result',
  '.project-row',
].join(',')

interface ControlBody {
  el: HTMLElement
  sx: SpringState
  sy: SpringState
  tx: SpringState
  ty: SpringState
  glow: SpringState
  isSmall: boolean
  pressed: boolean
  pointerId: number | null
  downX: number
  downY: number
  width: number
  height: number
  glowTimer: number | null
}

function getOrCreateBody(map: Map<HTMLElement, ControlBody>, el: HTMLElement): ControlBody {
  let body = map.get(el)
  if (body) return body
  const rect = el.getBoundingClientRect()
  const maxSide = Math.max(rect.width, rect.height)
  body = {
    el,
    sx: createSpring(1),
    sy: createSpring(1),
    tx: createSpring(0),
    ty: createSpring(0),
    glow: createSpring(0),
    isSmall: maxSide <= 72,
    pressed: false,
    pointerId: null,
    downX: 0,
    downY: 0,
    width: rect.width || 40,
    height: rect.height || 40,
    glowTimer: null,
  }
  map.set(el, body)
  return body
}

function setPressOrigin(el: HTMLElement, clientX: number, clientY: number) {
  const rect = el.getBoundingClientRect()
  const x = rect.width > 0 ? ((clientX - rect.left) / rect.width) * 100 : 50
  const y = rect.height > 0 ? ((clientY - rect.top) / rect.height) * 100 : 50
  el.style.setProperty('--lg-px', `${Math.max(0, Math.min(100, x)).toFixed(1)}%`)
  el.style.setProperty('--lg-py', `${Math.max(0, Math.min(100, y)).toFixed(1)}%`)
}

export function LiquidGlassProvider() {
  const maps = useMemo(() => {
    const pill = createRefractionMap('rounded', 128, 44, 22, 0.055)
    const card = createRefractionMap('rounded', 140, 96, 26, 0.04)
    return { pill, card }
  }, [])

  useEffect(() => {
    const bodies = new Map<HTMLElement, ControlBody>()
    let activeBody: ControlBody | null = null
    let rafId = 0
    let lastTime = 0

    const clearStyle = (el: HTMLElement) => {
      el.style.removeProperty('--lg-sx')
      el.style.removeProperty('--lg-sy')
      el.style.removeProperty('--lg-tx')
      el.style.removeProperty('--lg-ty')
      el.style.removeProperty('--lg-glow')
      el.removeAttribute('data-lg-pressed')
    }

    const tick = (now: number) => {
      rafId = 0
      const dt = lastTime ? (now - lastTime) / 1000 : 1 / 60
      lastTime = now

      let anyMoving = false

      for (const [el, b] of bodies) {
        if (!el.isConnected) {
          if (b.glowTimer) window.clearTimeout(b.glowTimer)
          bodies.delete(el)
          continue
        }

        const sxCfg = b.pressed ? GLASS_SPRINGS.press : GLASS_SPRINGS.hoverX
        const syCfg = b.pressed ? GLASS_SPRINGS.press : GLASS_SPRINGS.hoverY
        const tCfg = b.pressed ? GLASS_SPRINGS.drag : GLASS_SPRINGS.release

        const m1 = stepSpring(b.sx, sxCfg, dt)
        const m2 = stepSpring(b.sy, syCfg, dt)
        const m3 = stepSpring(b.tx, tCfg, dt)
        const m4 = stepSpring(b.ty, tCfg, dt)
        const m5 = stepSpring(b.glow, { omega: b.pressed ? 24 : 9, zeta: 0.92 }, dt)

        const moving = m1 || m2 || m3 || m4 || m5
        if (moving) {
          anyMoving = true
          el.style.setProperty('--lg-sx', b.sx.x.toFixed(4))
          el.style.setProperty('--lg-sy', b.sy.x.toFixed(4))
          el.style.setProperty('--lg-tx', `${b.tx.x.toFixed(2)}px`)
          el.style.setProperty('--lg-ty', `${b.ty.x.toFixed(2)}px`)
          el.style.setProperty('--lg-glow', Math.max(0, Math.min(1, b.glow.x)).toFixed(3))
        } else if (!b.pressed) {
          clearStyle(el)
          bodies.delete(el)
        }
      }

      if (anyMoving) {
        rafId = requestAnimationFrame(tick)
      } else {
        lastTime = 0
      }
    }

    const wake = () => {
      if (!rafId) {
        lastTime = performance.now()
        rafId = requestAnimationFrame(tick)
      }
    }

    const releaseBody = (b: ControlBody) => {
      if (!b.pressed) return
      b.pressed = false
      b.pointerId = null
      b.el.removeAttribute('data-lg-pressed')
      // Crisp elastic rebound impulse (out-of-phase X/Y liquid settle)
      b.sx.target = 1
      b.sy.target = 1
      b.tx.target = 0
      b.ty.target = 0
      b.sx.v += 0.42
      b.sy.v -= 0.24
      // Let glow linger briefly (GLOW dwell ~120ms) then smoothly fade
      if (b.glowTimer) window.clearTimeout(b.glowTimer)
      b.glowTimer = window.setTimeout(() => {
        b.glow.target = 0
        b.glowTimer = null
        wake()
      }, 95)
      wake()
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return
      if (prefersReducedMotion()) return
      const target = e.target as HTMLElement | null
      if (!target) return

      const rowEl = target.closest<HTMLElement>(ROW_PRESS_SELECTOR)
      if (rowEl && !target.closest(INTERACTIVE_SELECTOR)) {
        setPressOrigin(rowEl, e.clientX, e.clientY)
        rowEl.setAttribute('data-lg-row-pressed', 'true')
        const clearRow = () => {
          rowEl.removeAttribute('data-lg-row-pressed')
          window.removeEventListener('pointerup', clearRow)
          window.removeEventListener('pointercancel', clearRow)
        }
        window.addEventListener('pointerup', clearRow, { once: true })
        window.addEventListener('pointercancel', clearRow, { once: true })
        return
      }

      const el = target.closest<HTMLElement>(INTERACTIVE_SELECTOR)
      if (!el || el.matches(':disabled')) return

      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return

      const body = getOrCreateBody(bodies, el)
      if (body.glowTimer) {
        window.clearTimeout(body.glowTimer)
        body.glowTimer = null
      }
      body.width = rect.width
      body.height = rect.height
      body.isSmall = Math.max(rect.width, rect.height) <= 72
      body.pressed = true
      body.pointerId = e.pointerId
      body.downX = e.clientX
      body.downY = e.clientY

      setPressOrigin(el, e.clientX, e.clientY)
      el.setAttribute('data-lg-pressed', 'true')

      // Liquid Glass press physics: tactile slight inward compression with subtle horizontal gel spread
      body.sx.target = body.isSmall ? 0.96 : 0.985
      body.sy.target = body.isSmall ? 0.95 : 0.975
      body.glow.target = 1
      activeBody = body
      wake()
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!activeBody || !activeBody.pressed || activeBody.pointerId !== e.pointerId) return
      if (prefersReducedMotion()) return

      const b = activeBody
      const rawDx = e.clientX - b.downX
      const rawDy = e.clientY - b.downY
      const size = Math.max(b.width, b.height)

      // PULL constants from liquid-glass-optics:
      // Small (<=72px): immediate follow, limit 4 + 0.15*size (clamped for desktop restraint), stretch up to 10%
      // Large (>72px): limit min(3 + 0.04*size, 8), stretch up to 5%
      const limit = b.isSmall ? Math.min(4 + 0.1 * size, 8) : Math.min(3 + 0.03 * size, 6.5)
      const maxStretch = b.isSmall ? 0.09 : 0.045

      const tx = rubberBand(rawDx, limit, 0.55)
      const ty = rubberBand(rawDy, limit, 0.55)
      const { sx, sy } = areaPreservingStretch(tx, ty, maxStretch, limit)

      b.tx.target = tx
      b.ty.target = ty
      const basePress = b.isSmall ? 0.965 : 0.985
      b.sx.target = basePress * sx
      b.sy.target = basePress * sy
      setPressOrigin(b.el, e.clientX, e.clientY)
      wake()
    }

    const onPointerUpOrCancel = (e: PointerEvent) => {
      if (activeBody && (activeBody.pointerId === e.pointerId || activeBody.pointerId === null)) {
        const b = activeBody
        activeBody = null
        releaseBody(b)
      }
    }

    // Subtle out-of-phase jelly micro-impulse when hovering pill/primary/glass controls
    // Strictly NO light/glow on hover (Lighting Discipline)!
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || prefersReducedMotion()) return
      const target = e.target as HTMLElement | null
      if (!target) return
      const el = target.closest<HTMLElement>(
        'button.primary, .search-trigger, .home-shortcuts button, .stat-strip button, .work-actions button',
      )
      if (!el || el.matches(':disabled')) return
      const related = e.relatedTarget as Node | null
      if (related && el.contains(related)) return

      const body = getOrCreateBody(bodies, el)
      if (body.pressed) return
      // Gentle asynchronous X/Y jelly kiss (barely perceptible, ultra-refined)
      body.sx.v += 0.24
      body.sy.v -= 0.16
      wake()
    }

    // macOS Command-Period (⌘ + .) closes open native <dialog> (Apple HIG Alerts)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === '.') {
        const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]')
        const top = dialogs[dialogs.length - 1]
        if (top) {
          e.preventDefault()
          const cancelEvent = new Event('cancel', { cancelable: true })
          if (top.dispatchEvent(cancelEvent)) {
            top.close()
          }
        }
      }
    }

    document.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', onPointerUpOrCancel, { passive: true })
    window.addEventListener('pointercancel', onPointerUpOrCancel, { passive: true })
    document.addEventListener('pointerover', onPointerOver, { passive: true })
    window.addEventListener('keydown', onKeyDown)

    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      for (const [el, b] of bodies) {
        if (b.glowTimer) window.clearTimeout(b.glowTimer)
        clearStyle(el)
      }
      bodies.clear()
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUpOrCancel)
      window.removeEventListener('pointercancel', onPointerUpOrCancel)
      document.removeEventListener('pointerover', onPointerOver)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  if (!maps.pill && !maps.card) return null

  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      style={{ position: 'fixed', width: 0, height: 0, pointerEvents: 'none', overflow: 'hidden' }}
    >
      <defs>
        {maps.pill && (
          <filter id="lg-refract-pill" colorInterpolationFilters="sRGB">
            <feImage href={maps.pill.href} result="map" preserveAspectRatio="none" />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              scale={maps.pill.scale}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        )}
        {maps.card && (
          <filter id="lg-refract-card" colorInterpolationFilters="sRGB">
            <feImage href={maps.card.href} result="map" preserveAspectRatio="none" />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              scale={maps.card.scale}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        )}
      </defs>
    </svg>
  )
}
