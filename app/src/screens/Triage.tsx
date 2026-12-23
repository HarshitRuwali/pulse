import { useEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { clock } from '../core/clock'
import { alertKey } from '../core/parsing'
import { triageQuestion } from '../core/triage'
import type { AlertInstance } from '../core/types'
import { isDemo } from '../demo'
import { extensions } from '../extensions/registry'
import { kit, store } from '../state/device'
import { useAppState } from '../state/hooks'
import { TriageDesk } from '../state/triage'
import { Button, TextButton } from '../ui/press'
import { Card, Section } from '../ui/parts'
import { Body, Display } from '../ui/text'
import { useNav } from './routes'

const assistantOf = () => extensions.find((e) => e.provides === 'triage')
const desk = new TriageDesk({
  get: (key) => store.getState().triage[key],
  set: (key, record) => { store.setTriage(key, record) },
  assistant: () => { const id = assistantOf()?.id; return id === undefined ? undefined : store.session(id)?.assistant },
}, () => kit.randomHex(16))

/** On an alert's page: ask the assistant what is wrong, and its answer. */
export function Triage({ alert }: { alert: AlertInstance }) {
  const nav = useNav()
  const extension = assistantOf()
  const address = useAppState((s) => s.settings?.baseURL)
  const enabled = useAppState((s) => s.extensions)
  // The same alert on another Grafana is another alert.
  const key = `${address ?? ''}|${alertKey(alert.name, alert.labels)}`
  const record = useAppState((s) => s.triage[key])
  const isWorking = record?.status === 'working'
  const isOn = extension !== undefined && enabled[extension.id] !== undefined
  const [, tick] = useState(0)
  useEffect(() => {
    if (!isWorking || !isOn) return
    void desk.follow(key)
    const timer = setInterval(() => { tick((n) => n + 1) }, 5000)
    return () => { clearInterval(timer) }
  }, [isWorking, isOn, key])
  if (!extension || isDemo(address)) return undefined
  if (!isOn) {
    return (
      <View layout={{ alignItems: 'center' }}>
        <TextButton title={`Let ${extension.name} look into alerts`} onPress={() => { nav.push('Extension', { id: extension.id }) }} />
      </View>
    )
  }
  const ask = () => {
    const can = extensions.filter((e) => e.provides === 'controls' && enabled[e.id] !== undefined).map((e) => e.name)
    desk.ask(key, triageQuestion(alert, can), alert.activeSince)
  }
  if (!record) {
    return (
      <View layout={{ gap: 8 }}>
        <Button title={`Ask ${extension.name} to look into it`} isPrimary onPress={ask} />
        <Body size={12.5} tone="faint" align="center">It gets this alert and is told to change nothing.</Body>
      </View>
    )
  }
  const minutes = Math.floor((Date.now() - record.askedAt) / 60_000)
  const isEarlier = record.firing !== undefined && alert.activeSince !== undefined && Math.abs(record.firing - alert.activeSince) > 60_000
  const title = { working: 'looking into it...', answered: 'what it found', asks: 'it has a question', failed: 'no answer' }[record.status]
  return (
    <Section title={extension.name} detail={clock(record.endedAt ?? record.askedAt, Date.now() - record.askedAt)}>
      <Card gap={10}>
        <Display size={17} tone={record.status === 'failed' ? 'orange' : 'text'}>{title}</Display>
        {isEarlier ? <Body size={13} tone="orange">This is about an earlier time this alert fired. Ask again for this one.</Body> : undefined}
        {isWorking
          ? <Body size={13.5} tone="dim">{`${minutes > 0 ? `${minutes} min so far. ` : ''}This can take a few minutes. You can leave this page or lock the phone.`}</Body>
          : <Body>{record.text ?? ''}</Body>}
        {record.status === 'asks' ? <Body size={13} tone="dim">Pulse cannot reply yet. Answer it where you usually talk to it.</Body> : undefined}
      </Card>
      {isWorking ? undefined : (
        <View layout={{ alignItems: 'center' }}>
          {record.isLost ? <TextButton title="Check again" onPress={() => { desk.checkAgain(key) }} /> : undefined}
          <TextButton title="Ask again" onPress={ask} />
        </View>
      )}
    </Section>
  )
}
