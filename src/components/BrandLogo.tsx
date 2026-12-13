/**
 * BrandLogo — Uses the user's custom mascot artwork (`src/assets/法律工作站logo.png`)
 * wrapped in a precision Liquid Glass optical lens frame.
 */
import logoUrl from '../assets/法律工作站logo.png'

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
