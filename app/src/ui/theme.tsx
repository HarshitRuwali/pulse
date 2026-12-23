import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Appearance, useColorScheme } from 'nitro-ui-renderer'
import { kit } from '../state/device'
import { useAppState } from '../state/hooks'
import { rgba, themeById, type Palette, type Scheme } from '../theme/themes'

export interface ThemeValue {
  p: Palette
  scheme: Scheme
  /** Edges and fills are the text colour at a low opacity, so they fit every theme. */
  divider: number
  hairline: number
  track: number
  selected: number
  /** Grows with the text size chosen in iOS, up to where pages still work. */
  textScale: number
}

function build(p: Palette, scheme: Scheme, textScale = 1): ThemeValue {
  return {
    p, scheme, textScale,
    divider: rgba(p.text, 0.07), hairline: rgba(p.text, 0.1), track: rgba(p.text, 0.11), selected: rgba(p.text, 0.14),
  }
}
const ThemeContext = createContext<ThemeValue>(build(themeById(undefined).dark, 'dark'))
export const useTheme = () => useContext(ThemeContext)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useAppState((s) => s.theme)
  const appearance = useAppState((s) => s.appearance)
  const scheme = useColorScheme()
  const read = () => Math.min(Math.max(kit.textScale, 0.85), 1.6)
  const [textScale, setTextScale] = useState(read)
  useEffect(() => {
    kit.onTextScaleChanged = () => { setTextScale(read()) }
    return () => { kit.onTextScaleChanged = undefined }
  }, [])
  useEffect(() => { Appearance.setColorScheme(appearance === 'system' ? 'auto' : appearance) }, [appearance])
  return <ThemeContext.Provider value={build(themeById(theme)[scheme], scheme, textScale)}>{children}</ThemeContext.Provider>
}

export const GUTTER = 16
/** Room under the last item, so the dock never covers it. */
export const DOCK_SPACE = 92
