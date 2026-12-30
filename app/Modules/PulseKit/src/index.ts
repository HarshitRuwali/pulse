import {
  processColor, registerView, viewPropsSetters, type ColorValue, type SharedViewProps,
} from 'nitro-ui-renderer'
import { NativeChart, type ChartLine, type ChartRule } from './specs/NativeChart.nitro'
import { NativeField } from './specs/NativeField.nitro'
import { NativeTouchable } from './specs/NativeTouchable.nitro'

export { PulseKit, type AuthResult, type HapticKind, type NotificationPermission } from './specs/PulseKit.nitro'
export type { NativeField as FieldRef } from './specs/NativeField.nitro'
export type { ChartLine, ChartRule }

export interface TouchableProps extends SharedViewProps {
  label: string
  hint?: string
  role?: 'button' | 'header' | 'image' | 'none'
  isSelected?: boolean
  isEnabled?: boolean
  onActivate?: () => void
}
export interface FieldProps extends Omit<SharedViewProps, 'children'> {
  label: string
  placeholder?: string
  secret?: boolean
  revealed?: boolean
  keyboard?: 'text' | 'url'
  returnKey?: 'next' | 'go' | 'done' | 'search'
  fontSize?: number
  textColor: ColorValue
  placeholderColor: ColorValue
  /** Read once, when the field mounts. */
  defaultValue?: string
  onChange?: (text: string) => void
  onSubmit?: () => void
}
export interface ChartViewProps extends Omit<SharedViewProps, 'children'> {
  lines: ChartLine[]
  rules?: ChartRule[]
  lineWidth?: number
  label: string
  cursorColor?: ColorValue
  onScrub?: (x: number | undefined) => void
}

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    PulseTouchable: { view: NativeTouchable; props: TouchableProps }
    PulseField: { view: NativeField; props: FieldProps }
    PulseChart: { view: NativeChart; props: ChartViewProps }
  }
}

export const Touchable = registerView('PulseTouchable', () => new NativeTouchable(), {
  ...viewPropsSetters,
  label: (view, value) => { view.label = value },
  hint: (view, value) => { view.hint = value },
  role: (view, value) => { view.role = value ?? 'button' },
  isSelected: (view, value) => { view.isSelected = value ?? false },
  isEnabled: (view, value) => { view.isEnabled = value ?? true },
  onActivate: (view, value) => { view.onActivate = value },
})

export const NativeTextField = registerView('PulseField', (props) => {
  const view = new NativeField()
  if (props.defaultValue) view.setText(props.defaultValue)
  return view
}, {
  ...viewPropsSetters,
  label: (view, value) => { view.label = value },
  placeholder: (view, value) => { view.placeholder = value ?? '' },
  secret: (view, value) => { view.secret = value ?? false },
  revealed: (view, value) => { view.revealed = value ?? false },
  keyboard: (view, value) => { view.keyboard = value ?? 'text' },
  returnKey: (view, value) => { view.returnKey = value ?? 'done' },
  fontSize: (view, value) => { view.fontSize = value ?? 15 },
  textColor: (view, value) => { view.textColor = processColor(value) },
  placeholderColor: (view, value) => { view.placeholderColor = processColor(value) },
  onChange: (view, value) => { view.onChange = value },
  onSubmit: (view, value) => { view.onSubmit = value },
})

export const ChartView = registerView('PulseChart', () => new NativeChart(), {
  ...viewPropsSetters,
  lines: (view, value) => { view.lines = value },
  rules: (view, value) => { view.rules = value ?? [] },
  lineWidth: (view, value) => { view.lineWidth = value ?? 1.75 },
  cursorColor: (view, value) => { view.cursorColor = value === undefined ? 0x808080ff : processColor(value) },
  onScrub: (view, value) => { view.onScrub = value },
  label: (view, value) => { view.label = value },
})
