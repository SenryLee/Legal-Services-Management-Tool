/**
 * BrandLogo — Original full-color transparent gavel mascot adapted for both
 * pure white (#FFFFFF) and carbon black (#0A0A0A) Apple monochrome surfaces.
 */
import logoUrl from '../assets/logo-transparent.png'

export function BrandLogo({
  size = 'md',
  className = '',
}: {
  size?: 'sm' | 'md' | 'lg' | 'hero'
  className?: string
}) {
  return (
    <span className={`brand-logo brand-logo-${size}${className ? ` ${className}` : ''}`} aria-hidden="true">
      <img src={logoUrl} alt="" draggable={false} />
    </span>
  )
}
