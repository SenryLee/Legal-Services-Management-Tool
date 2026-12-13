/**
 * Spring-Driven Sliding Magnifying Glass Lens Hook (`Travel` verb — GlassTabs / Nav Indicator).
 *
 * Uses untransformed offset geometry relative to the `.lg-lens-track` container so transforms,
 * press-squash physics, or page-enter animations never distort lens measurements.
 * Always attaches ResizeObserver (including initial mount) so font/layout shifts stay pixel-locked.
 */

import { useEffect, useRef, type RefObject } from 'react'
import { createSpring, GLASS_SPRINGS, prefersReducedMotion, stepSpring } from './physics'

function measureRelative(container: HTMLElement, el: HTMLElement) {
  let x = 0
  let y = 0
  let cur: HTMLElement | null = el
  while (cur && cur !== container) {
    x += cur.offsetLeft
    y += cur.offsetTop
    cur = cur.offsetParent as HTMLElement | null
  }
  if (cur !== container) {
    const cRect = container.getBoundingClientRect()
    const aRect = el.getBoundingClientRect()
    return {
      x: aRect.left - cRect.left + container.scrollLeft,
      y: aRect.top - cRect.top + container.scrollTop,
      w: el.offsetWidth,
      h: el.offsetHeight,
    }
  }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight }
}

export function useSlidingLens(
  containerRef: RefObject<HTMLElement | null>,
  activeSelector: string,
  deps: readonly unknown[],
  orientation: 'horizontal' | 'vertical' = 'horizontal',
) {
  const lensRef = useRef<HTMLDivElement>(null)
  const initialized = useRef(false)
  const springs = useRef({
    x: createSpring(0),
    y: createSpring(0),
    w: createSpring(0),
    h: createSpring(0),
  })

  useEffect(() => {
    const container = containerRef.current
    const lens = lensRef.current
    if (!container || !lens) {
      initialized.current = false
      return
    }

    let rafId = 0
    let lastTime = 0
    let settleTimer = 0

    const measure = () => {
      const active = container.querySelector<HTMLElement>(activeSelector)
      if (!active || active.offsetWidth === 0 || active.offsetHeight === 0) {
        lens.style.opacity = '0'
        return null
      }
      return { active, ...measureRelative(container, active) }
    }

    const applyInstant = (m: { x: number; y: number; w: number; h: number }) => {
      const s = springs.current
      s.x.x = s.x.target = m.x
      s.y.x = s.y.target = m.y
      s.w.x = s.w.target = m.w
      s.h.x = s.h.target = m.h
      s.x.v = s.y.v = s.w.v = s.h.v = 0
      lens.style.opacity = '1'
      lens.style.transform = `translate3d(${m.x.toFixed(2)}px, ${m.y.toFixed(2)}px, 0)`
      lens.style.width = `${m.w.toFixed(2)}px`
      lens.style.height = `${m.h.toFixed(2)}px`
    }

    const m = measure()

    const ro = new ResizeObserver(() => {
      const next = measure()
      if (next && !rafId) applyInstant(next)
    })
    ro.observe(container)
    if (m?.active) ro.observe(m.active)

    if (!m) {
      return () => ro.disconnect()
    }

    if (!initialized.current || prefersReducedMotion()) {
      initialized.current = true
      applyInstant(m)
      return () => ro.disconnect()
    }

    const s = springs.current
    s.x.target = m.x
    s.y.target = m.y
    s.w.target = m.w
    s.h.target = m.h
    lens.style.opacity = '1'
    lens.setAttribute('data-traveling', 'true')

    const tick = (now: number) => {
      rafId = 0
      const dt = lastTime ? (now - lastTime) / 1000 : 1 / 60
      lastTime = now

      const cfg = GLASS_SPRINGS.slideQuick
      const mx = stepSpring(s.x, cfg, dt)
      const my = stepSpring(s.y, cfg, dt)
      const mw = stepSpring(s.w, cfg, dt)
      const mh = stepSpring(s.h, cfg, dt)

      const vel = orientation === 'horizontal' ? Math.abs(s.x.v) : Math.abs(s.y.v)
      const stretch = Math.min(vel / 4200, 0.08)
      const sx = orientation === 'horizontal' ? 1 + stretch : 1 / Math.sqrt(1 + stretch)
      const sy = orientation === 'vertical' ? 1 + stretch : 1 / Math.sqrt(1 + stretch)

      lens.style.transform = `translate3d(${s.x.x.toFixed(2)}px, ${s.y.x.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
      lens.style.width = `${Math.max(0, s.w.x).toFixed(2)}px`
      lens.style.height = `${Math.max(0, s.h.x).toFixed(2)}px`

      if (mx || my || mw || mh) {
        rafId = requestAnimationFrame(tick)
      } else {
        lens.style.transform = `translate3d(${s.x.target.toFixed(2)}px, ${s.y.target.toFixed(2)}px, 0)`
        lens.removeAttribute('data-traveling')
        lens.setAttribute('data-settled', 'true')
        settleTimer = window.setTimeout(() => lens.removeAttribute('data-settled'), 320)
      }
    }

    lastTime = performance.now()
    rafId = requestAnimationFrame(tick)

    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      if (settleTimer) window.clearTimeout(settleTimer)
      ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return lensRef
}
