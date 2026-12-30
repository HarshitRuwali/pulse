// Every colour in the app. Colour means a state: green up, orange warning, red
// failed. The accent marks what is selected or can be pressed.

export type Scheme = 'light' | 'dark'

export interface Palette {
  bg: string
  /** Cards and the dock. */
  surface: string
  /** Buttons and the selected segment. */
  raised: string
  text: string
  dim: string
  faint: string
  /** Section headers and the second chart line. */
  label: string
  accent: string
  onAccent: string
  /** First chart line, meters and links. */
  accentHi: string
  /** Third chart line. */
  extra: string
  green: string
  yellow: string
  orange: string
  red: string
}

export type ThemeId = 'orchid' | 'signal' | 'ember' | 'graphite'
export interface Theme { id: ThemeId; name: string; light: Palette; dark: Palette }

const lightStates = { green: '#047857', yellow: '#9A4506', orange: '#B0390A', red: '#C81E1E' }
const darkStates = { green: '#34D399', yellow: '#FBBF24', orange: '#FB923C', red: '#F87171' }

export const THEMES: readonly Theme[] = [
  {
    id: 'orchid', name: 'orchid',
    light: {
      bg: '#FDF7FD', surface: '#F5E9F6', raised: '#ECCFE3', text: '#4A1550', dim: '#70317A', faint: '#84578A',
      label: '#A3145F', accent: '#C81E6A', onAccent: '#FFFFFF', accentHi: '#C81E6A', extra: '#673C8B', ...lightStates,
    },
    dark: {
      bg: '#1C1722', surface: '#28212E', raised: '#382D41', text: '#F9F6FB', dim: '#D4C7E1', faint: '#9D93A8',
      label: '#E9CFDF', accent: '#A8064F', onAccent: '#FFE0F0', accentHi: '#F0559B', extra: '#C4A8E8', ...darkStates,
    },
  },
  {
    id: 'signal', name: 'signal',
    light: {
      bg: '#F4FAF9', surface: '#E5F1F0', raised: '#CBE3E1', text: '#0B3440', dim: '#2B5865', faint: '#486A74',
      label: '#0B6B63', accent: '#0C7A70', onAccent: '#FFFFFF', accentHi: '#0C7A70', extra: '#3B5BA9', ...lightStates,
    },
    dark: {
      bg: '#0A171D', surface: '#12242C', raised: '#1D3640', text: '#EEF8F7', dim: '#B4D0D3', faint: '#7F9DA3',
      label: '#9FE3D4', accent: '#0B6E66', onAccent: '#DFFFF8', accentHi: '#46E08C', extra: '#8FB6FF', ...darkStates,
    },
  },
  {
    id: 'ember', name: 'ember',
    light: {
      bg: '#FFF9F2', surface: '#FBEEDF', raised: '#F4D9BC', text: '#43220F', dim: '#6E4327', faint: '#87603F',
      label: '#9A3A0B', accent: '#B4430C', onAccent: '#FFFFFF', accentHi: '#B4430C', extra: '#8A2F5B', ...lightStates,
    },
    dark: {
      bg: '#1B130E', surface: '#291D15', raised: '#3C2A1E', text: '#FFF6EC', dim: '#E3CBB4', faint: '#A8917D',
      label: '#FFD3A3', accent: '#A23A08', onAccent: '#FFEBD8', accentHi: '#FF9A4D', extra: '#F29CC0', ...darkStates,
    },
  },
  {
    id: 'graphite', name: 'graphite',
    light: {
      bg: '#FAFAFA', surface: '#EFEFF1', raised: '#DDDDE1', text: '#18181B', dim: '#3F3F46', faint: '#66666F',
      label: '#3F3F46', accent: '#27272A', onAccent: '#FFFFFF', accentHi: '#27272A', extra: '#6D28D9', ...lightStates,
    },
    dark: {
      bg: '#000000', surface: '#141416', raised: '#27272A', text: '#FAFAFA', dim: '#D4D4D8', faint: '#8E8E99',
      label: '#E4E4E7', accent: '#E4E4E7', onAccent: '#18181B', accentHi: '#FAFAFA', extra: '#A78BFA', ...darkStates,
    },
  },
]

export function themeById(id: string | undefined): Theme {
  return THEMES.find((theme) => theme.id === id) ?? (THEMES[0] as Theme)
}

/** `#RRGGBB` as the 0xRRGGBBAA number native views take. */
export function rgba(hex: string, alpha = 1): number {
  return parseInt(hex.slice(1), 16) * 256 + Math.round(Math.min(Math.max(alpha, 0), 1) * 255)
}

/** How much is used: normal, from 75% a warning, from 90% critical. */
export function loadColor(percent: number | undefined, p: Palette): string {
  if (percent === undefined || !Number.isFinite(percent)) return p.faint
  if (percent >= 90) return p.red
  return percent >= 75 ? p.orange : p.accentHi
}
