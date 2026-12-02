/**
 * Nunexa KPI / UI icons — rich 3D clay PNG stickers (Raghul language).
 * Prefer the Nunexa-generated transparent set; originals only as backups.
 */

export type KpiIconKey =
  | 'assets'
  | 'assigned'
  | 'stock'
  | 'eol'
  | 'warning'
  | 'clock'
  | 'check'
  | 'laptop'
  | 'box'
  | 'users'
  | 'arrow'
  | 'qr'
  | 'building'
  | 'key'
  | 'webhook'
  | 'drop'
  | 'studio'
  | 'review'
  | 'memory'
  | 'workflow'
  | 'billing'
  | 'docs'
  | 'default'

/** Map semantic keys → /public/raghul_icons PNG filenames (transparent BG) */
const PNG: Record<Exclude<KpiIconKey, 'arrow'>, string> = {
  assets: 'documents.png',
  assigned: 'assigned.png',
  stock: 'pages.png',
  eol: 'failed.png',
  warning: 'warning.png',
  clock: 'clock.png',
  check: 'success.png',
  laptop: 'documents.png',
  box: 'pages.png',
  users: 'users.png',
  qr: 'documents.png',
  building: 'building.png',
  key: 'key.png',
  webhook: 'webhook.png',
  drop: 'drop-cue.png',
  studio: 'drop-cue.png',
  review: 'warning.png',
  memory: 'pages.png',
  workflow: 'webhook.png',
  billing: 'success.png',
  docs: 'documents.png',
  default: 'documents.png',
}

export function iconSrc(icon?: KpiIconKey | null) {
  const key = (icon && icon !== 'arrow' ? icon : 'default') as Exclude<KpiIconKey, 'arrow'>
  return `/raghul_icons/${PNG[key] || PNG.default}`
}

export function KpiIcon({
  icon,
  className,
  size = 56,
  ring,
}: {
  icon?: KpiIconKey | null
  className?: string
  size?: number
  /** Wrap in TMS-inspired spinning hover ring host */
  ring?: boolean
}) {
  const cls = className || 'kpi-ico kpi-ico-png'
  const wantsRing =
    ring ??
    /\bnx-chip-ico\b|\bnx-nav-sticker\b|\bnx-chip-ico-lg\b/.test(cls)

  if (icon === 'arrow') {
    return (
      <svg className={cls} viewBox="0 0 24 24" fill="none" aria-hidden width={size} height={size}>
        <path
          d="M5 12h12.5M13.2 7.2 18.5 12l-5.3 4.8"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  const img = (
    // eslint-disable-next-line @next/next/no-img-element -- static sticker PNGs from /public
    <img
      className={wantsRing ? 'nx-ico-ring-img' : cls}
      src={iconSrc(icon)}
      alt=""
      width={size}
      height={size}
      draggable={false}
    />
  )

  if (!wantsRing) return img

  return (
    <span className={`nx-ico-ring ${cls}`} aria-hidden style={{ width: size, height: size }}>
      <span className="nx-ico-ring-glow" />
      {img}
    </span>
  )
}

/** Large faded sticker watermark for KPI cards */
export function KpiWatermark({ icon }: { icon?: KpiIconKey | null }) {
  if (icon === 'arrow') return null
  return (
    <span className="nx-kpi-watermark" aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="kpi-ico-png" src={iconSrc(icon)} alt="" width={72} height={72} draggable={false} />
    </span>
  )
}

/** @deprecated Prefer KpiWatermark */
export function KpiMarkIcons({ icon }: { icon?: KpiIconKey | null }) {
  return <KpiWatermark icon={icon} />
}
