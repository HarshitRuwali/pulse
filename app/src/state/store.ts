// App state. Everything that touches the phone is passed in, so this file runs
// in tests without one.

import { allowsPlainHTTP, isValidLabelName, normalizeURL, pickDatasource, urlHost } from '../core/connection'
import { GrafanaError } from '../core/errors'
import { createGrafanaClient } from '../core/grafanaClient'
import { AbortError, type Transport } from '../core/http'
import { merge, scope } from '../core/knownHosts'
import type { ConnectionSettings, DatasourceRef, GrafanaAPI, HostSummary } from '../core/types'
import { extensionById, extensions } from '../extensions/registry'
import type { ExtensionSession } from '../extensions/types'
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
export interface Device { storage: Storage; secrets: Secrets; transport: Transport }

export type Appearance = 'system' | 'light' | 'dark'
export interface ExtensionConfig {
  /** Secrets are not here; they are in the Keychain. */
  values: Record<string, string>
  /** Host name to resource id chosen by hand. An empty string means none. */
  links: Record<string, string>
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
}

const TOKEN = 'grafana-token'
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
    this.current = { ...this.current, settings }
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
    for (const key of ['settings', 'knownHosts', 'extensions']) storage.remove(key)
    this.sessions.clear()
    this.token = ''
    const { settings: _removed, ...rest } = this.current
    this.current = rest
    this.rebuildClient()
    this.update({ connectionID: this.current.connectionID + 1, extensions: {} })
  }

  // Remembered hosts

  private readKnown(): Record<string, string[]> {
    const all: Record<string, string[]> = {}
    for (const [key, names] of Object.entries(record(readJSON(this.device.storage, 'knownHosts')))) {
      if (Array.isArray(names)) all[key] = names.filter((n): n is string => typeof n === 'string')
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
    const saved = this.current.extensions[id]
    const values: Record<string, string> = {}
    for (const field of extension.fields) values[field.key] = (entered[field.key] ?? '').trim()
    const sameServer = saved !== undefined && saved.values['baseURL'] === values['baseURL']
    for (const field of extension.fields) {
      if (field.secret && values[field.key] === '' && sameServer) {
        values[field.key] = this.device.secrets.get(secretKey(id, field.key)) ?? ''
      }
      if (field.required && values[field.key] === '') throw new Error(`${field.label} is missing.`)
    }
    const mine = ++this.attempt
    const session = extension.open(values, this.device.transport)
    const summary = await session.check()
    if (mine !== this.attempt) throw new AbortError()

    const open: Record<string, string> = {}
    for (const field of extension.fields) {
      const value = values[field.key] ?? ''
      if (field.secret) this.device.secrets.set(secretKey(id, field.key), value)
      else open[field.key] = value
    }
    this.sessions.set(id, session)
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
      const session = extension.open(values, this.device.transport)
      this.sessions.set(id, session)
      return session
    } catch {
      return undefined
    }
  }

  removeExtension(id: string): void {
    this.attempt++
    this.deleteExtensionSecrets(id)
    this.sessions.delete(id)
    const { [id]: _removed, ...rest } = this.current.extensions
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
