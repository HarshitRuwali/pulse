// Actions that were sent, kept apart from the page that sent them: leaving the
// page must not lose track of a reboot, or offer to send it a second time.

import type { TaskHandle } from '../extensions/types'
import { follow, type Outcome } from './follow'

export interface Activity {
  title: string
  stage: 'sending' | 'following' | 'done'
  outcome?: Outcome
}

export class ActivityBoard {
  private items: Readonly<Record<string, Activity>> = {}
  private readonly listeners = new Set<() => void>()

  constructor(private readonly followTask: (task: TaskHandle) => Promise<Outcome> = follow) {}

  getState = (): Readonly<Record<string, Activity>> => this.items
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(key: string, item: Activity | undefined): void {
    const { [key]: _old, ...rest } = this.items
    this.items = item ? { ...rest, [key]: item } : rest
    for (const listener of [...this.listeners]) listener()
  }

  isBusy(key: string): boolean {
    const item = this.items[key]
    return item !== undefined && item.stage !== 'done'
  }

  /** Sends once and follows to the end. Rejects when nothing is known to have been started. */
  async start(key: string, title: string, send: () => Promise<TaskHandle>): Promise<Outcome> {
    if (this.isBusy(key)) throw new Error('Another action for this machine is still running. Nothing was sent.')
    this.set(key, { title, stage: 'sending' })
    let task: TaskHandle
    try {
      task = await send()
    } catch (error) {
      this.set(key, undefined)
      throw error
    }
    this.set(key, { title, stage: 'following' })
    const outcome = await this.followTask(task)
    this.set(key, { title, stage: 'done', outcome })
    return outcome
  }
}

export const activityKey = (extensionId: string, address: string | undefined, resourceId: string): string =>
  `${extensionId}|${address ?? ''}|${resourceId}`
