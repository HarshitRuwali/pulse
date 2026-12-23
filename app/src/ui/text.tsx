import { Text, type FontWeight } from 'nitro-ui-renderer'
import type { LayoutLength } from 'nitro-ui-renderer'
import departure from '../assets/fonts/DepartureMono-Regular.otf'
import geistMono from '../assets/fonts/GeistMono-Medium.ttf'
import { useTheme } from './theme'

type Tone = 'text' | 'dim' | 'faint' | 'label' | 'accentHi' | 'green' | 'yellow' | 'orange' | 'red' | 'onAccent'
interface Props {
  children: string
  tone?: Tone
  color?: string
  size?: number
  align?: 'start' | 'center' | 'end'
  lines?: number
  weight?: FontWeight
  layout?: { flex?: number; flexShrink?: number; marginTop?: number; marginBottom?: number; marginLeft?: LayoutLength; marginRight?: number }
}

/** Titles, section headers and the dock. Always lowercase. `isFixed` is for the dock, where there is no room to grow. */
export function Display({ children, tone = 'text', color, size = 22, align, lines = 1, layout, isFixed = false }: Props & { isFixed?: boolean }) {
  const { p, textScale } = useTheme()
  return (
    <Text font={departure} fontSize={isFixed ? size : size * Math.min(textScale, 1.35)} color={color ?? p[tone]} numberOfLines={lines}
      {...(align ? { textAlign: align } : {})} {...(layout ? { layout } : {})}>
      {children.toLowerCase()}
    </Text>
  )
}
/** Names and sentences. */
export function Body({ children, tone = 'text', color, size = 14, align, lines = 0, weight, layout }: Props) {
  const { p, textScale } = useTheme()
  return (
    <Text fontSize={size * textScale} color={color ?? p[tone]} numberOfLines={lines} fontWeight={weight ?? 'regular'}
      {...(align ? { textAlign: align } : {})} {...(layout ? { layout } : {})}>
      {children}
    </Text>
  )
}
/** Figures and status. */
export function Figure({ children, tone = 'text', color, size = 12.5, align, lines = 1, layout }: Props) {
  const { p, textScale } = useTheme()
  return (
    <Text font={geistMono} fontSize={size * textScale} color={color ?? p[tone]} numberOfLines={lines}
      {...(align ? { textAlign: align } : {})} {...(layout ? { layout } : {})}>
      {children}
    </Text>
  )
}
