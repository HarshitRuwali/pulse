import { View } from 'nitro-ui-renderer'
import { format } from '../core/units'
import { loadColor } from '../theme/themes'
import { Card, Meter } from './parts'
import { Body, Figure } from './text'
import { useTheme } from './theme'

/** Meters with a row of facts below, the top of any machine's page. */
export function VitalsCard({ meters, facts }: { meters: [string, number | undefined][]; facts: [string, string][] }) {
  const { p } = useTheme()
  return (
    <Card gap={14}>
      {meters.map(([title, value]) => (
        <View key={title} layout={{ gap: 6 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
            <Body size={13} tone="dim" layout={{ flex: 1 }}>{title}</Body>
            <Figure size={13} color={loadColor(value, p)}>{value === undefined ? '-' : format(value, 'percent', 0)}</Figure>
          </View>
          <Meter percent={value} color={loadColor(value, p)} />
        </View>
      ))}
      <View layout={{ flexDirection: 'row' }}>
        {facts.map(([title, value]) => (
          <View key={title} layout={{ flex: 1, gap: 2 }}>
            <Figure size={15}>{value}</Figure>
            <Body size={12} tone="faint">{title}</Body>
          </View>
        ))}
      </View>
    </Card>
  )
}
