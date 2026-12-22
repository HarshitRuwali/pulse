// App state. Everything that touches the phone is passed in, so this file runs
// in tests without one.

import { allowsPlainHTTP, isValidLabelName, normalizeURL, pickDatasource, urlHost } from '../core/connection'
import { GrafanaError } from '../core/errors'
import { createGrafanaClient } from '../core/grafanaClient'
import { AbortError, type Transport } from '../core/http'
import { merge, scope } from '../core/knownHosts'
import type { ConnectionSettings, DatasourceRef, GrafanaAPI, HostSummary } from '../core/types'
import { extensionById, extensions } from '../extensions/registry'
import type { Crypto, ExtensionSession, ListEntry } from '../extensions/types'
import { DEMO, isDemo } from '../demo'
import { themeById, type ThemeId } from '../theme/themes'

export interface Storage {
  getString(key: string): string | undefined
  set(key: string, value: string): void
  remove(key: string): void
}
export interface Secrets {
  /** Throws when the phone will not say, such as before its first unlock after a restart. */
  get(key: string): string | undefined
  set(key: string, value: string): void
  delete(key: string): void
}
export interface Device { storage: Storage; secrets: Secrets; transport: Transport; crypto: Crypto }

export type Appearance = 'system' | 'light' | 'dark'
export interface ExtensionConfig {
  /** Secrets are not here; they are in the Keychain. */
  values: Record<string, string>
  /** Host name to resource id chosen by hand. An empty string means none. */
  links: Record<string, string>
}
export interface Favourites { hosts: string[]; boards: string[] }
/** One thing done from this phone. */
export interface HistoryEntry {
  id: number
  at: number
  /** What it was done with, such as "Proxmox VE". */
  via: string
  target: string
  action: string
  /** `refused` means nothing was sent. */
  result: 'started' | 'succeeded' | 'failed' | 'unknown' | 'refused'
  message?: string
}
/** One question about an alert, and its answer. */
export interface TriageRecord {
  conversation: string
  askedAt: number
  endedAt?: number
  status: 'working' | 'answered' | 'asks' | 'failed'
  /** The answer, the question back, or why there is none. */
  text?: string
  /** The answer could not be fetched, but it may exist. */
  isLost?: boolean
  /** When the alert it is about began. The same alert can fire again. */
  firing?: number
}
export interface AppState {
  /** The phone's secrets could not be read yet, so nothing else here can be trusted. */
  isLocked: boolean
  settings?: ConnectionSettings
  /** Grows whenever the server, token or datasource changes. Loads key on it. */
  connectionID: number
  theme: ThemeId
  appearance: Appearance
  refreshSeconds: number
  /** Check for alerts in the background and notify. */
  notifies: boolean
  extensions: Record<string, ExtensionConfig>
  /** Of the current server. */
  favourites: Favourites
  /** Newest first. */
  history: HistoryEntry[]
  /** By server and alert. */
  triage: Record<string, TriageRecord>
}

const TOKEN = 'grafana-token'
const HISTORY_LIMIT = 200
const TRIAGE_LIMIT = 40
const REFRESH = { min: 10, max: 300, initial: 30 }
const secretKey = (extension: string, field: string) => `extension.${extension}.${field}`

function readJSON(storage: Storage, key: string): unknown {
  const text = storage.getString(key)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
function strings(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record(value)).filter((e): e is [string, string] => typeof e[1] === 'string'))
}

function readSettings(storage: Storage): ConnectionSettings | undefined {
  const saved = record(readJSON(storage, 'settings'))
  const { baseURL, hostLabel, prometheusUID, lokiUID } = saved
  if (typeof baseURL !== 'string' || typeof hostLabel !== 'string') return undefined
  return {
    baseURL,
    hostLabel,
    ...(typeof prometheusUID === 'string' ? { prometheusUID } : {}),
    ...(typeof lokiUID === 'string' ? { lokiUID } : {}),
  }
}
function readExtensions(storage: Storage): Record<string, ExtensionConfig> {
  const result: Record<string, ExtensionConfig> = {}
  for (const [id, saved] of Object.entries(record(readJSON(storage, 'extensions')))) {
    if (!extensionById(id)) continue
    result[id] = { values: strings(record(saved)['values']), links: strings(record(saved)['links']) }
  }
  return result
}

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((n): n is string => typeof n === 'string') : [])

function readHistory(storage: Storage): HistoryEntry[] {
  const saved = readJSON(storage, 'history')
  if (!Array.isArray(saved)) return []
  return (saved as HistoryEntry[]).filter((e) => typeof e?.at === 'number' && typeof e.target === 'string' && typeof e.action === 'string')
    // The app was closed while this one ran.
    .map((e) => (e.result === 'started' ? { ...e, result: 'unknown', message: 'Pulse was closed before the result was known.' } : e))
}

const TRIAGE_STATUS = ['working', 'answered', 'asks', 'failed']
function readTriage(storage: Storage): Record<string, TriageRecord> {
  return Object.fromEntries(Object.entries(record(readJSON(storage, 'triage'))).filter((pair): pair is [string, TriageRecord] => {
    const { conversation, askedAt, status, text } = record(pair[1])
    return typeof conversation === 'string' && typeof askedAt === 'number' && TRIAGE_STATUS.includes(status as string) && (text === undefined || typeof text === 'string')
  }))
}

export class AppStore {
  private current: AppState
  private token: string
  private client: GrafanaAPI | undefined
  private readonly sessions = new Map<string, ExtensionSession>()
  private readonly listeners = new Set<() => void>()
  /** A connect whose number is no longer current when its calls return saves nothing. */
  private attempt = 0

  constructor(private readonly device: Device) {
    this.token = ''
    this.current = this.read()
    this.rebuildClient()
  }

  /** Reads everything again, once a locked phone has been unlocked. */
  reload(): void {
    this.sessions.clear()
    const { connectionID } = this.current
    this.current = this.read()
    this.rebuildClient()
    this.update({ connectionID: connectionID + 1 })
  }

  private read(): AppState {
    const { storage, secrets } = this.device
    let isLocked = false
    try {
      // The Keychain outlives the app. A fresh install must not find an old one's tokens.
      if (storage.getString('installed') === undefined) {
        secrets.get(TOKEN)
        this.deleteAllSecrets()
        storage.set('installed', 'yes')
      }
      this.token = secrets.get(TOKEN) ?? ''
    } catch {
      isLocked = true
      this.token = ''
    }
    const settings = this.token === '' ? undefined : readSettings(storage)
    const appearance = storage.getString('appearance')
    const refresh = Number(storage.getString('refreshSeconds'))
    return {
      isLocked,
      ...(settings ? { settings } : {}),
      connectionID: 1,
      theme: themeById(storage.getString('theme')).id,
      appearance: appearance === 'light' || appearance === 'dark' ? appearance : 'system',
      refreshSeconds: refresh >= REFRESH.min && refresh <= REFRESH.max ? refresh : REFRESH.initial,
      notifies: storage.getString('notifies') === 'yes',
      extensions: readExtensions(storage),
      favourites: this.readFavourites(settings),
      history: readHistory(storage),
      triage: readTriage(storage),
    }
  }

  getState = (): AppState => this.current
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(change: Partial<AppState>): void {
    this.current = { ...this.current, ...change }
    for (const listener of [...this.listeners]) listener()
  }

  // Grafana

  get api(): GrafanaAPI {
    if (!this.client) throw new GrafanaError('notConfigured')
    return this.client
  }
  private rebuildClient(): void {
    const { settings } = this.current
    this.client = settings && this.token !== ''
      ? createGrafanaClient(settings, this.token, this.device.transport)
      : undefined
  }

  /**
   * Checks the address and token, finds the datasources, then saves. An empty
   * token reuses the saved one, but only for the same address. Resolves to the
   * Grafana version.
   */
  async connect(address: string, token: string, hostLabel: string): Promise<string> {
    const mine = ++this.attempt
    const checkCurrent = () => { if (mine !== this.attempt) throw new AbortError() }
    const baseURL = normalizeURL(address)
    if (baseURL.startsWith('http:') && !allowsPlainHTTP(urlHost(baseURL))) throw new GrafanaError('insecureHost')
    const saved = this.current.settings
    const sameServer = saved?.baseURL === baseURL
    const newToken = token.trim() || (sameServer ? this.token : '')
    if (newToken === '') throw new GrafanaError('unauthorized')
    const label = hostLabel.trim() || 'host'
    if (!isValidLabelName(label)) {
      throw new GrafanaError('query', 'The host label may only use letters, digits and underscores.')
    }

    const probe = createGrafanaClient({ baseURL, hostLabel: label }, newToken, this.device.transport)
    const version = await probe.checkConnection()
    checkCurrent()
    let prometheusUID = sameServer ? saved?.prometheusUID : undefined
    let lokiUID = sameServer ? saved?.lokiUID : undefined
    try {
      // A saved choice is kept only while Grafana still lists it.
      const found = await probe.discoverDatasources()
      prometheusUID = pickDatasource(prometheusUID, 'prometheus', found)
      lokiUID = pickDatasource(lokiUID, 'loki', found)
    } catch (error) {
      if (!(error instanceof GrafanaError) || prometheusUID === undefined) throw error
    }
    checkCurrent()

    // Example machines must not stay beside real ones: their actions look the same.
    if (saved && isDemo(saved.baseURL) !== isDemo(baseURL)) this.signOut()
    this.device.secrets.set(TOKEN, newToken)
    this.token = newToken
    this.saveSettings({
      baseURL,
      hostLabel: label,
      ...(prometheusUID === undefined ? {} : { prometheusUID }),
      ...(lokiUID === undefined ? {} : { lokiUID }),
    })
    return version
  }

  private saveSettings(settings: ConnectionSettings): void {
    this.device.storage.set('settings', JSON.stringify(settings))
    this.current = { ...this.current, settings, favourites: this.readFavourites(settings) }
    this.rebuildClient()
    this.update({ connectionID: this.current.connectionID + 1 })
  }

  chooseDatasource(source: DatasourceRef): void {
    const { settings } = this.current
    if (!settings) return
    if (source.type === 'prometheus') this.saveSettings({ ...settings, prometheusUID: source.uid })
    if (source.type === 'loki') this.saveSettings({ ...settings, lokiUID: source.uid })
  }

  /** Removes the address, every token, remembered hosts and extension settings. */
  signOut(): void {
    this.attempt++
    const { storage } = this.device
    this.deleteAllSecrets()
    for (const key of ['settings', 'knownHosts', 'extensions', 'favourites', 'history', 'snapshots', 'triage']) storage.remove(key)
    this.sessions.clear()
    this.token = ''
    const { settings: _removed, ...rest } = this.current
    this.current = rest
    this.rebuildClient()
    this.update({ connectionID: this.current.connectionID + 1, extensions: {}, favourites: { hosts: [], boards: [] }, history: [], triage: {} })
  }

  /** Example data with no server. Leaving it is signing out. */
  async startDemo(): Promise<void> {
    await this.connect(DEMO.grafana.address, DEMO.grafana.token, 'host')
    await this.saveExtension('proxmox', DEMO.proxmox)
  }

  // Favourites

  private readFavourites(settings: ConnectionSettings | undefined): Favourites {
    const saved = settings ? record(record(readJSON(this.device.storage, 'favourites'))[settings.baseURL]) : {}
    return { hosts: names(saved['hosts']), boards: names(saved['boards']) }
  }
  toggleFavourite(kind: keyof Favourites, id: string): void {
    const { settings, favourites } = this.current
    if (!settings) return
    const list = favourites[kind]
    const next = { ...favourites, [kind]: list.includes(id) ? list.filter((n) => n !== id) : [...list, id] }
    const all = record(readJSON(this.device.storage, 'favourites'))
    this.device.storage.set('favourites', JSON.stringify({ ...all, [settings.baseURL]: next }))
    this.update({ favourites: next })
  }

  // The last good answers, for when the server cannot be reached

  /** Another datasource is another set of machines, even on the same server. */
  private snapshotScope(settings: ConnectionSettings): string {
    return [scope(settings), settings.prometheusUID ?? '', settings.lokiUID ?? ''].join('|')
  }
  saveSnapshot(name: string, data: unknown, at: number): void {
    const { settings } = this.current
    if (!settings) return
    const saved = record(readJSON(this.device.storage, 'snapshots'))
    // One server at a time: another one's data must never be shown for this one.
    const wanted = this.snapshotScope(settings)
    const mine = saved['scope'] === wanted ? saved : { scope: wanted }
    this.device.storage.set('snapshots', JSON.stringify({ ...mine, [name]: { at, data } }))
  }
  readSnapshot(name: string): { data: unknown; at: number } | undefined {
    const { settings } = this.current
    const saved = record(readJSON(this.device.storage, 'snapshots'))
    if (!settings || saved['scope'] !== this.snapshotScope(settings)) return undefined
    const { at, data } = record(saved[name])
    return typeof at === 'number' && data !== undefined ? { at, data } : undefined
  }

  // What was done from this phone

  recordAction(entry: Pick<HistoryEntry, 'via' | 'target' | 'action'>): number {
    // Never used again, also after signing out: a late result must not land on another entry.
    const id = Date.now() * 1000 + Math.floor(Math.random() * 1000)
    this.writeHistory([{ ...entry, id, at: Date.now(), result: 'started' as const }, ...this.current.history].slice(0, HISTORY_LIMIT))
    return id
  }
  finishAction(id: number, result: HistoryEntry['result'], message?: string): void {
    this.writeHistory(this.current.history.map((e) => (e.id === id ? { ...e, result, ...(message ? { message } : {}) } : e)))
  }
  private writeHistory(history: HistoryEntry[]): void {
    // Signed out meanwhile: what was cleared stays cleared.
    if (!this.current.settings) return
    this.device.storage.set('history', JSON.stringify(history))
    this.update({ history })
  }

  // Questions about alerts

  setTriage(key: string, entry: TriageRecord): void {
    // Signed out meanwhile: what was cleared stays cleared.
    if (!this.current.settings) return
    const all = Object.entries({ ...this.current.triage, [key]: entry })
    this.writeTriage(Object.fromEntries(all.sort(([, a], [, b]) => b.askedAt - a.askedAt).slice(0, TRIAGE_LIMIT)))
  }
  private writeTriage(triage: Record<string, TriageRecord>): void {
    this.device.storage.set('triage', JSON.stringify(triage))
    this.update({ triage })
  }

  // Remembered hosts

  private readKnown(): Record<string, string[]> {
    const all: Record<string, string[]> = {}
    for (const [key, list] of Object.entries(record(readJSON(this.device.storage, 'knownHosts')))) {
      if (Array.isArray(list)) all[key] = names(list)
    }
    return all
  }

  /**
   * Remembers the fetched names and adds remembered hosts that are missing as
   * down. For hosts fetched from another server nothing is remembered.
   */
  withKnownHosts(fetched: HostSummary[], source: ConnectionSettings | undefined): HostSummary[] {
    const { settings } = this.current
    if (!settings || !source || scope(settings) !== scope(source)) return fetched
    const all = this.readKnown()
    const known = new Set(all[scope(settings)] ?? [])
    const before = known.size
    for (const host of fetched) known.add(host.name)
    if (known.size !== before) this.writeKnown(all, settings, known)
    return merge(fetched, known)
  }
  forgetHost(name: string): void {
    const { settings } = this.current
    if (!settings) return
    const all = this.readKnown()
    const known = new Set(all[scope(settings)] ?? [])
    if (known.delete(name)) this.writeKnown(all, settings, known)
  }
  private writeKnown(all: Record<string, string[]>, settings: ConnectionSettings, known: Set<string>): void {
    this.device.storage.set('knownHosts', JSON.stringify({ ...all, [scope(settings)]: [...known].sort() }))
  }

  // Extensions

  /**
   * Checks the settings with the other system, then saves them. A blank secret
   * keeps the saved one, but only while the address is unchanged, so a secret is
   * never sent to a server it was not entered for.
   */
  async saveExtension(id: string, entered: Record<string, string>): Promise<string> {
    const extension = extensionById(id)
    if (!extension) throw new Error('This extension is not in the app.')
    if (isDemo(this.current.settings?.baseURL) && entered !== DEMO.proxmox) {
      throw new Error('This is example data. Sign out first, then connect your own systems.')
    }
    const saved = this.current.extensions[id]
    const values: Record<string, string> = {}
    for (const field of extension.fields) values[field.key] = (entered[field.key] ?? '').trim()
    const sameServer = saved !== undefined && saved.values['baseURL'] === values['baseURL']
    for (const field of extension.fields) {
      const saved = field.secret && sameServer ? this.device.secrets.get(secretKey(id, field.key)) ?? '' : ''
      const entered = values[field.key] ?? ''
      if (field.isList && extension.addToList) values[field.key] = entered === '' ? saved : extension.addToList(saved, entered)
      else if (field.secret && entered === '') values[field.key] = saved
      if (field.required && values[field.key] === '') throw new Error(`${field.label} is missing.`)
    }
    const mine = ++this.attempt
    const session = extension.open(values, this.device.transport, this.device.crypto)
    const summary = await session.check()
    if (mine !== this.attempt) throw new AbortError()

    const open: Record<string, string> = {}
    for (const field of extension.fields) {
      const value = values[field.key] ?? ''
      if (field.secret) this.device.secrets.set(secretKey(id, field.key), value)
      else open[field.key] = value
    }
    this.sessions.set(id, session)
    // Another assistant knows nothing of the questions to the last one.
    if (extension.provides === 'triage' && !sameServer) this.writeTriage({})
    this.writeExtensions({
      ...this.current.extensions,
      // Read now, not before the check: the user may have corrected a link meanwhile.
      [id]: { values: open, links: sameServer ? this.current.extensions[id]?.links ?? {} : {} },
    })
    return summary
  }

  /** Undefined when the extension is off or its settings no longer work. */
  session(id: string): ExtensionSession | undefined {
    const open = this.sessions.get(id)
    if (open) return open
    const extension = extensionById(id)
    const config = this.current.extensions[id]
    if (!extension || !config) return undefined
    const values = { ...config.values }
    for (const field of extension.fields) {
      if (field.secret) values[field.key] = this.device.secrets.get(secretKey(id, field.key)) ?? ''
    }
    try {
      const session = extension.open(values, this.device.transport, this.device.crypto)
      this.sessions.set(id, session)
      return session
    } catch {
      return undefined
    }
  }

  /** What a list field holds, without its secrets. */
  listEntries(id: string, field: string): ListEntry[] {
    if (!this.current.extensions[id]) return []
    try {
      return extensionById(id)?.listEntries?.(this.device.secrets.get(secretKey(id, field)) ?? '') ?? []
    } catch {
      return []
    }
  }
  removeListEntry(id: string, field: string, entry: string): void {
    const extension = extensionById(id)
    if (!extension?.removeFromList || !this.current.extensions[id]) return
    const left = extension.removeFromList(this.device.secrets.get(secretKey(id, field)) ?? '', entry)
    if (left.trim() === '') { this.removeExtension(id); return }
    this.attempt++
    this.device.secrets.set(secretKey(id, field), left)
    this.sessions.delete(id)
    const config = this.current.extensions[id]
    // A new object, so screens that show the list see that it changed.
    this.writeExtensions({ ...this.current.extensions, ...(config ? { [id]: { ...config } } : {}) })
  }

  removeExtension(id: string): void {
    this.attempt++
    this.deleteExtensionSecrets(id)
    this.sessions.delete(id)
    const { [id]: _removed, ...rest } = this.current.extensions
    if (extensionById(id)?.provides === 'triage') this.writeTriage({})
    this.writeExtensions(rest)
  }

  /** `resourceId` '' means "none of them"; undefined goes back to matching by name. */
  linkHost(id: string, host: string, resourceId: string | undefined): void {
    const config = this.current.extensions[id]
    if (!config) return
    const { [host]: _old, ...links } = config.links
    if (resourceId !== undefined) links[host] = resourceId
    this.writeExtensions({ ...this.current.extensions, [id]: { ...config, links } })
  }

  private deleteAllSecrets(): void {
    this.device.secrets.delete(TOKEN)
    for (const extension of extensions) this.deleteExtensionSecrets(extension.id)
  }
  private deleteExtensionSecrets(id: string): void {
    for (const field of extensionById(id)?.fields ?? []) {
      if (field.secret) this.device.secrets.delete(secretKey(id, field.key))
    }
  }
  private writeExtensions(extensions: Record<string, ExtensionConfig>): void {
    this.device.storage.set('extensions', JSON.stringify(extensions))
    this.update({ extensions })
  }

  // Preferences

  setTheme(theme: ThemeId): void {
    this.device.storage.set('theme', theme)
    this.update({ theme })
  }
  setAppearance(appearance: Appearance): void {
    this.device.storage.set('appearance', appearance)
    this.update({ appearance })
  }
  setNotifies(notifies: boolean): void {
    this.device.storage.set('notifies', notifies ? 'yes' : 'no')
    this.update({ notifies })
  }
  setRefreshSeconds(seconds: number): void {
    const refreshSeconds = Math.min(Math.max(Math.round(seconds), REFRESH.min), REFRESH.max)
    this.device.storage.set('refreshSeconds', String(refreshSeconds))
    this.update({ refreshSeconds })
  }
}
