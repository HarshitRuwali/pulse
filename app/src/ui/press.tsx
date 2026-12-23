import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AnimationCurve, GestureRecognizerState, LongPressGestureRecognizer, TapGestureRecognizer, View,
  type SharedViewProps, type ViewRef,
} from 'nitro-ui-renderer'
import { Touchable, type TouchableProps } from 'app-pulsekit'
import { kit } from '../state/device'
import { rgba } from '../theme/themes'
import { Body, Display } from './text'
import { useTheme } from './theme'

interface PressProps extends Pick<SharedViewProps, 'layout' | 'style'> {
  label: string
  hint?: string
  role?: TouchableProps['role']
  isSelected?: boolean
  isEnabled?: boolean
  haptic?: boolean
  onPress: () => void
  children: ReactNode
}

/** Anything that can be tapped. Shrinks a little while pressed. */
export function Press({ label, hint, role, isSelected, isEnabled = true, haptic = true, onPress, children, layout, style }: PressProps) {
  const action = useRef({ onPress, isEnabled, haptic })
  action.current = { onPress, isEnabled, haptic }
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = () => {
      if (!action.current.isEnabled) return
      if (action.current.haptic) kit.haptic('light')
      action.current.onPress()
    }
    const press = new LongPressGestureRecognizer()
    // A short wait, so a scroll that starts here does not flash the row.
    press.minimumPressDuration = 0.06
    press.shouldRecognizeSimultaneouslyWith = () => true
    press.onLongPress = ({ state }, view) => {
      const isDown = state === GestureRecognizerState.Began
      const isUp = state === GestureRecognizerState.Ended || state === GestureRecognizerState.Cancelled
      if ((!isDown && !isUp) || kit.reduceMotion || !action.current.isEnabled) return
      const scale = isDown ? 0.97 : 1
      view.animate(isDown ? 0.06 : 0.18, AnimationCurve.EaseOut, () => { view.setScale(scale, scale, 1) }).startAnimation()
    }
    return [tap, press]
  }, [])
  return (
    <Touchable label={label} role={role ?? 'button'} isEnabled={isEnabled} gestureRecognizers={gestures}
      onActivate={() => { action.current.onPress() }}
      {...(hint ? { hint } : {})} {...(isSelected === undefined ? {} : { isSelected })}
      {...(layout ? { layout } : {})} style={{ ...style, opacity: isEnabled ? 1 : 0.45 }}>
      {children}
    </Touchable>
  )
}

export function Button({ title, onPress, isEnabled = true, isPrimary = false, isBusy = false }: {
  title: string; onPress: () => void; isEnabled?: boolean; isPrimary?: boolean; isBusy?: boolean
}) {
  const { p, hairline } = useTheme()
  return (
    <Press label={isBusy ? `${title}, working` : title} onPress={onPress} isEnabled={isEnabled && !isBusy}
      layout={{ minHeight: 46, paddingHorizontal: 18, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', borderWidth: isPrimary ? 0 : 1 }}
      style={{ background: isPrimary ? p.accent : p.raised, cornerRadius: 23, borderColor: hairline }}>
      <Body size={15} weight="semibold" tone={isPrimary ? 'onAccent' : 'text'} lines={1}>{isBusy ? 'Working…' : title}</Body>
    </Press>
  )
}

/** A small text button, such as retry. */
export function TextButton({ title, onPress, tone = 'accentHi' }: { title: string; onPress: () => void; tone?: 'accentHi' | 'red' | 'dim' }) {
  return (
    <Press label={title} onPress={onPress} layout={{ minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' }}>
      <Body size={14} weight="medium" tone={tone} lines={1}>{title}</Body>
    </Press>
  )
}

const HOLD_SECONDS = 1.1

/** Fills while held and acts only when full. Letting go early does nothing. */
export function HoldButton({ title, tone, isEnabled, onConfirm }: {
  title: string; tone: 'red' | 'orange' | 'green'; isEnabled: boolean; onConfirm: () => void
}) {
  const { p, hairline } = useTheme()
  const fill = useRef<ViewRef>(null)
  const [isHolding, setHolding] = useState(false)
  const action = useRef({ onConfirm, isEnabled })
  action.current = { onConfirm, isEnabled }

  // The recognizer is detached when the page goes away, so it never says "cancelled".
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => { clearTimeout(timer.current) }, [])

  const gestures = useMemo(() => {
    const place = (part: number) => {
      const view = fill.current
      if (!view) return
      const { width } = view.getFrame()
      // Scaling works from the centre, so shift it to grow from the left edge.
      view.setScale(Math.max(part, 0.0001), 1, 1)
      view.setTranslation((-width * (1 - part)) / 2, 0, 0)
    }
    const move = (part: number, seconds: number) => {
      const view = fill.current
      if (view) view.animate(seconds, AnimationCurve.Linear, () => { place(part) }).startAnimation()
    }
    const hold = new LongPressGestureRecognizer()
    hold.minimumPressDuration = 0.05
    hold.onLongPress = ({ state }) => {
      if (state === GestureRecognizerState.Began && action.current.isEnabled) {
        kit.haptic('light')
        setHolding(true)
        fill.current?.setHidden(false)
        place(0)
        move(1, HOLD_SECONDS)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          setHolding(false)
          kit.haptic('warning')
          action.current.onConfirm()
        }, HOLD_SECONDS * 1000)
      } else if (state === GestureRecognizerState.Ended || state === GestureRecognizerState.Cancelled) {
        clearTimeout(timer.current)
        setHolding(false)
        move(0, 0.15)
      }
    }
    return [hold]
  }, [])

  return (
    <Touchable label={title} hint="Double tap to go on. You are asked for Face ID before anything happens."
      isEnabled={isEnabled} gestureRecognizers={gestures}
      onActivate={() => { if (action.current.isEnabled) action.current.onConfirm() }}
      layout={{ minHeight: 56, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 1 }}
      style={{ background: rgba(p[tone], 0.14), cornerRadius: 28, borderColor: hairline, opacity: isEnabled ? 1 : 0.4 }}>
      <View ref={fill} isUserInteractionEnabled={false}
        layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
        style={{ background: rgba(p[tone], 0.45), scaleX: 0.0001 }} />
      <Display size={15} color={p.text}>{isHolding ? 'keep holding' : title}</Display>
    </Touchable>
  )
}
