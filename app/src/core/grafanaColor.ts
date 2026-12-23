// Maps Grafana colour names and hex strings to CSS hex, using Apple's system
// colour values so both apps look alike.

export type ColorScheme = 'light' | 'dark'

const NAMED = new Map<string, readonly [light: string, dark: string]>([
  ['green', ['#34C759', '#30D158']],
  ['red', ['#FF3B30', '#FF453A']],
  ['yellow', ['#FFCC00', '#FFD60A']],
  ['orange', ['#FF9500', '#FF9F0A']],
  ['blue', ['#007AFF', '#0A84FF']],
  ['purple', ['#AF52DE', '#BF5AF2']],
  ['pink', ['#FF2D55', '#FF375F']],
  ['cyan', ['#32ADE6', '#64D2FF']],
  ['teal', ['#30B0C7', '#40C8E0']],
  ['gray', ['#8E8E93', '#8E8E93']],
  ['grey', ['#8E8E93', '#8E8E93']],
  ['white', ['#FFFFFF', '#FFFFFF']],
  ['black', ['#000000', '#000000']],
  ['text', ['#000000', '#FFFFFF']],
])

/** The system's secondary label colour, for anything unrecognised. */
const SECONDARY: Record<ColorScheme, string> = { light: '#3C3C4399', dark: '#EBEBF599' }

const SHADES: readonly { prefix: string; brightness: number; alpha: string }[] = [
  { prefix: 'super-light-', brightness: 0, alpha: '80' },
  { prefix: 'semi-dark-', brightness: -0.1, alpha: '' },
  { prefix: 'light-', brightness: 0, alpha: 'BF' },
  { prefix: 'dark-', brightness: -0.2, alpha: '' },
]

export function grafanaColor(name: string, scheme: ColorScheme): string {
  const key = name.trim().toLowerCase()
  if (key.startsWith('#')) return hexColor(key.slice(1)) ?? SECONDARY[scheme]
  const shade = SHADES.find((s) => key.startsWith(s.prefix))
  const pair = NAMED.get(shade ? key.slice(shade.prefix.length) : key)
  if (!pair) return SECONDARY[scheme]
  const base = pair[scheme === 'light' ? 0 : 1]
  if (!shade) return base
  return shade.brightness === 0 ? base + shade.alpha : darken(base, shade.brightness)
}

/** Lowers HSB brightness. With hue and saturation fixed, that scales each channel. */
function darken(hex: string, amount: number): string {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const value = Math.max(...channels) / 255
  const factor = value === 0 ? 0 : Math.min(Math.max(value + amount, 0), 1) / value
  return `#${channels.map((c) => Math.round(c * factor).toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

/** Accepts RGB, RRGGBB and RRGGBBAA (without the leading #). */
function hexColor(hex: string): string | undefined {
  const digits = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex
  return /^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(digits) ? `#${digits.toUpperCase()}` : undefined
}
