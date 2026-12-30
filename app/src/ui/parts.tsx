import { useEffect, useState, type ReactNode } from 'react'
import { Image, ScrollView, ScrollViewContent, View, useKeyboardInset, useSafeAreaInsets, type SymbolSource } from 'nitro-ui-renderer'
import { NativeTextField, Touchable, type FieldProps } from 'app-pulsekit'
import { isDemo } from '../demo'
import { useAppState, useForeground } from '../state/hooks'
import { rgba } from '../theme/themes'
import { Press, TextButton } from './press'
import { Body, Display, Figure } from './text'
import { DOCK_SPACE, GUTTER, useTheme } from './theme'

export type SymbolName = Extract<SymbolSource, { sfSymbol: unknown }>['sfSymbol']

export function Icon({ name, size = 17, color, weight = 'semibold' }: { name: SymbolName; size?: number; color: string; weight?: 'regular' | 'medium' | 'semibold' }) {
  return <Image image={{ sfSymbol: name, weight }} resizeMode="contain" layout={{ width: size, height: size }} style={{ tintColor: color }} />
}

/** A page: title on the left, optional controls on the right, then scrolling content. */
export function Page({ title, onBack, right, children, hasDock = false }: {
  title: string; onBack?: () => void; right?: ReactNode; children: ReactNode; hasDock?: boolean
}) {
  const { p, hairline } = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const isExample = useAppState((s) => isDemo(s.settings?.baseURL))
  const bottom = Math.max(keyboard, insets.bottom) + (hasDock && keyboard === 0 ? DOCK_SPACE : 24)
  return (
    <View layout={{ flex: 1 }} style={{ background: p.bg }}>
      <View layout={{ paddingTop: insets.top + 6, paddingHorizontal: GUTTER, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: insets.top + 56 }}>
        {onBack ? (
          <Press label="Back" onPress={onBack} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1 }}
            style={{ background: p.surface, cornerRadius: 22, borderColor: hairline }}>
            <Icon name="chevron.left" size={15} color={p.dim} />
          </Press>
        ) : undefined}
        <Touchable label={title} role="header" layout={{ flex: 1, flexShrink: 1 }}>
          <Display size={onBack ? 17 : 22}>{title}</Display>
        </Touchable>
        {isExample ? <Figure size={10.5} tone="orange">example data</Figure> : undefined}
        {right}
      </View>
      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }} showsVerticalScrollIndicator={false}>
        <ScrollViewContent layout={{ paddingHorizontal: GUTTER, paddingBottom: bottom, gap: 18 }}>
          {children}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

export function Section({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <View layout={{ gap: 7 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, gap: 8 }}>
        <Touchable label={title} role="header" layout={{ flex: 1 }}><Display size={12} tone="label">{title}</Display></Touchable>
        {detail ? <Figure size={11.5} tone="faint">{detail}</Figure> : undefined}
      </View>
      {children}
    </View>
  )
}

export function Card({ children, padding = 14, gap = 0 }: { children: ReactNode; padding?: number; gap?: number }) {
  const { p, hairline } = useTheme()
  return (
    <View layout={{ padding, gap, borderWidth: 1, overflow: 'hidden' }}
      style={{ background: p.surface, borderColor: hairline, cornerRadius: 16, cornerCurve: 'continuous' }}>
      {children}
    </View>
  )
}

export function Divider() {
  const { divider } = useTheme()
  return <View layout={{ height: 1, marginHorizontal: 14 }} style={{ background: divider }} />
}

export function Row({ title, subtitle, value, valueColor, dot, isSelected, showsChevron = true, onPress }: {
  title: string; subtitle?: string; value?: string; valueColor?: string; dot?: string
  isSelected?: boolean; showsChevron?: boolean; onPress?: () => void
}) {
  const { p } = useTheme()
  const content = (
    <View layout={{ minHeight: 48, paddingHorizontal: 14, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {dot ? <Dot color={dot} /> : undefined}
      <View layout={{ flex: 1, flexShrink: 1, gap: 2 }}>
        <Body weight="medium" lines={2}>{title}</Body>
        {subtitle ? <Body size={12} tone="faint" lines={3}>{subtitle}</Body> : undefined}
      </View>
      {value ? <Figure align="end" color={valueColor ?? p.dim}>{value}</Figure> : undefined}
      {isSelected ? <Icon name="checkmark" size={14} color={p.accentHi} /> : undefined}
      {onPress && showsChevron && !isSelected ? <Icon name="chevron.right" size={11} color={p.faint} /> : undefined}
    </View>
  )
  const label = [title, subtitle, value].filter(Boolean).join(', ')
  if (!onPress) return <Touchable label={label} role="image">{content}</Touchable>
  return <Press label={label} onPress={onPress} {...(isSelected === undefined ? {} : { isSelected })}>{content}</Press>
}

export function Dot({ color, isHollow = false }: { color: string; isHollow?: boolean }) {
  return (
    <View layout={{ width: 8, height: 8, borderWidth: isHollow ? 1.5 : 0 }}
      style={{ cornerRadius: 4, borderColor: color, ...(isHollow ? {} : { background: color }) }} />
  )
}

export function Meter({ percent, color }: { percent: number | undefined; color: string }) {
  const { track } = useTheme()
  const part = percent === undefined || !Number.isFinite(percent) ? 0 : Math.min(Math.max(percent, 0), 100)
  return (
    <View layout={{ height: 5, overflow: 'hidden' }} style={{ background: track, cornerRadius: 2.5 }}>
      <View layout={{ height: 5, width: `${part}%` }} style={{ background: color, cornerRadius: 2.5 }} />
    </View>
  )
}

export function Segmented<T extends string>({ options, value, onChange, isWide = false }: {
  options: readonly { id: T; title: string }[]; value: T; onChange: (id: T) => void; isWide?: boolean
}) {
  const { p, track } = useTheme()
  return (
    <View layout={{ flexDirection: 'row', padding: 2, ...(isWide ? {} : { alignSelf: 'flex-start' }) }} style={{ background: track, cornerRadius: 11 }}>
      {options.map((option) => (
        <Press key={option.id} label={option.title} isSelected={option.id === value} onPress={() => { onChange(option.id) }}
          layout={{ minHeight: 40, minWidth: 44, paddingVertical: 4, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', ...(isWide ? { flex: 1 } : {}) }}
          style={{ cornerRadius: 9, ...(option.id === value ? { background: p.raised } : {}) }}>
          <Body size={12.5} weight="medium" lines={1} tone={option.id === value ? 'text' : 'dim'}>{option.title}</Body>
        </Press>
      ))}
    </View>
  )
}

export function Field(props: Omit<FieldProps, 'textColor' | 'placeholderColor' | 'layout' | 'style' | 'revealed'> & { title?: string; help?: string }) {
  const { p, hairline, textScale } = useTheme()
  const { title, help, onChange, ...field } = props
  const [hasText, setHasText] = useState(Boolean(field.defaultValue))
  const [isRevealed, setRevealed] = useState(false)
  const isForeground = useForeground()
  useEffect(() => { if (!isForeground) setRevealed(false) }, [isForeground])
  const canReveal = field.secret === true && hasText
  return (
    <View layout={{ gap: 6 }}>
      {title ? <Body size={12.5} tone="dim" layout={{ marginLeft: 4 }}>{title}</Body> : undefined}
      <View layout={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: canReveal ? 2 : 12, borderWidth: 1 }} style={{ background: p.surface, cornerRadius: 12, borderColor: hairline }}>
        <NativeTextField {...field} {...(field.secret ? { revealed: isRevealed } : {})} fontSize={15 * textScale} textColor={p.text} placeholderColor={p.faint}
          onChange={(text) => {
            setHasText(text !== '')
            // What is entered into an empty field next starts hidden again.
            if (text === '') setRevealed(false)
            onChange?.(text)
          }}
          layout={{ flex: 1, height: Math.max(46, 34 * textScale) }} />
        {canReveal ? (
          <Press label={`${isRevealed ? 'Hide' : 'Show'} ${field.label}`} onPress={() => { setRevealed(!isRevealed) }}
            layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={isRevealed ? 'eye.slash' : 'eye'} size={18} color={p.dim} />
          </Press>
        ) : undefined}
      </View>
      {help ? <Body size={12} tone="faint" layout={{ marginLeft: 4 }}>{help}</Body> : undefined}
    </View>
  )
}

/** A problem with the connection or a query, at the top of what it affects. */
export function Notice({ message, onRetry, tone = 'orange' }: { message: string; onRetry?: () => void; tone?: 'orange' | 'red' }) {
  const { p } = useTheme()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 4, paddingVertical: onRetry ? 2 : 12 }}
      style={{ background: rgba(p[tone], 0.13), cornerRadius: 12 }}>
      <Body size={13} layout={{ flex: 1, flexShrink: 1 }}>{message}</Body>
      {onRetry ? <TextButton title="Retry" onPress={onRetry} /> : undefined}
    </View>
  )
}

/** Marks something as a favourite. */
export function Star({ isOn, name, onPress }: { isOn: boolean; name: string; onPress: () => void }) {
  const { p } = useTheme()
  return (
    <Press label={isOn ? `Remove ${name} from favourites` : `Add ${name} to favourites`} isSelected={isOn} onPress={onPress}
      layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={isOn ? 'star.fill' : 'star'} size={18} color={isOn ? p.accentHi : p.faint} />
    </Press>
  )
}

export function Empty({ title, message }: { title: string; message: string }) {
  return (
    <View layout={{ alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 8 }}>
      <Display size={17} align="center">{title}</Display>
      <Body tone="dim" size={13.5} align="center">{message}</Body>
    </View>
  )
}
export function Loading({ what }: { what: string }) {
  return <View layout={{ alignItems: 'center', paddingVertical: 48 }}><Display size={12} tone="faint">{`reading ${what}...`}</Display></View>
}
