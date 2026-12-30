// What an extension provides. Extensions are compiled in and switched on by
// the user; see docs/PRD.md, "Extensions".

import type { Transport } from '../core/http'
import type { Series } from '../core/types'

export interface ExtensionField {
  key: string
  label: string
  placeholder?: string
  help?: string
  /** Kept in the Keychain, never in plain settings, never shown again. */
  secret: boolean
  required: boolean
  defaultValue?: string
  /** Holds several entries, one a line. What is entered is added to what is saved. */
  isList?: boolean
}

/** Works on the phone's own crypto. Text is taken as UTF-8, and all results are lowercase hex. */
export interface Crypto {
  sha256(text: string): string
  hmacSha256(keyHex: string, text: string): string
  randomHex(bytes: number): string
}

/** One entry of a list field, safe to show. */
export interface ListEntry { id: string; title: string; subtitle: string }

/** normal: one confirmation. disruptive: says what stops. destructive: may lose data. */
export type Risk = 'normal' | 'disruptive' | 'destructive'

/** Something an extension can act on, such as one Proxmox guest. */
export interface Resource {
  id: string
  name: string
  /** The Grafana host it runs on, when the extension knows. Without it, hosts match by `name`. */
  host?: string
  /** The server that carries it, such as a Proxmox node. That may be a Grafana host too. */
  node?: string
  /** Short type for people, such as "VM 104" or "CT 101". */
  detail: string
  status: 'running' | 'stopped' | 'paused' | 'unknown'
  tags: string[]
  /** Actions also need the name typed. */
  isProtected: boolean
  /** The token may look at it but not change it. Its actions are then shown locked. */
  isViewOnly: boolean
  /** The token may take snapshots of it. Unset when that could not be told: Proxmox decides. */
  canSnapshot?: boolean
  /** Only while it runs, and only when the other system reports it. */
  usage?: { cpuPercent: number; memoryPercent: number; uptimeSeconds: number; cores: number }
}

export interface ResourceAction {
  id: string
  title: string
  risk: Risk
  /** One sentence for the confirmation: what will happen. */
  consequence: string
}

/** What can be read about one resource, for its own page. */
export interface Insight {
  /** The time the charts cover, also where they have no values. */
  from: number
  to: number
  charts: { title: string; unit: string; series: Series[] }[]
  facts: [name: string, value: string][]
  snapshots: { name: string; at?: number }[]
  /** Parts that could not be read, in words for people. */
  problems: string[]
}

/** How to let the token act. The change is made on the other system, never by the app. */
export interface Unlock {
  where: string
  /** The narrowest first. `also` is for some setups only, and says for which. */
  commands: { title: string; text: string; also?: { when: string; text: string } }[]
  note: string
}

export type TaskState =
  | { state: 'running' }
  | { state: 'succeeded' }
  | { state: 'failed'; message: string }
  /** It was started, and nobody can say how it ended. */
  | { state: 'unknown'; message: string }

/** A started action. `poll` asks for its real result. */
export interface TaskHandle {
  id: string
  poll(signal?: AbortSignal): Promise<TaskState>
}

export type TriageState =
  /** The other side knows no such conversation. */
  | { state: 'none' }
  | { state: 'working' }
  | { state: 'answered'; text: string }
  /** It needs to know something before it can go on. */
  | { state: 'asks'; text: string }
  | { state: 'failed'; message: string }

/** Answers questions about alerts. An answer may take minutes. */
export interface Assistant {
  /** Sends a question once. May reject while the other side goes on working on it. */
  ask(conversation: string, text: string): Promise<TriageState>
  read(conversation: string, signal?: AbortSignal): Promise<TriageState>
}

export interface ExtensionSession {
  /** Proves the settings; resolves to a line such as "Proxmox VE 9.3.1". */
  check(signal?: AbortSignal): Promise<string>
  resources(signal?: AbortSignal): Promise<Resource[]>
  /** The actions that make sense for its status, also when `isViewOnly` means they are locked. */
  actions(resource: Resource): ResourceAction[]
  /** Refuses a resource that is view only. */
  run(resource: Resource, actionId: string): Promise<TaskHandle>
  /** Takes a snapshot, and follows it like a power action. */
  snapshot?(resource: Resource, name: string): Promise<TaskHandle>
  inspect?(resource: Resource, signal?: AbortSignal): Promise<Insight>
  unlock?(resource?: Resource): Unlock
  /** Only when the extension provides triage. */
  assistant?: Assistant
}

export interface Extension {
  id: string
  name: string
  summary: string
  /** controls: machines and services to act on. triage: an assistant to ask about alerts. */
  provides: 'controls' | 'triage'
  fields: ExtensionField[]
  /** Throws an Error with a message for people when a value is wrong. */
  open(values: Record<string, string>, transport: Transport, crypto: Crypto): ExtensionSession
  /** For a list field: adds or replaces entries. Throws an Error for people when one is wrong. */
  addToList?(saved: string, entered: string): string
  removeFromList?(saved: string, id: string): string
  listEntries?(saved: string): ListEntry[]
}
