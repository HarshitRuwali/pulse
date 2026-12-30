// Questions to an assistant, followed apart from the page that asked: an answer takes
// minutes, and meanwhile the page is left, the phone locked or the app closed.

import { isAbort } from '../core/http'
import { RefusedError } from '../extensions/hermes'
import type { Assistant, TriageState } from '../extensions/types'
import type { TriageRecord } from './store'

/** What the desk needs from the store. */
export interface TriageBook {
  get(key: string): TriageRecord | undefined
  set(key: string, record: TriageRecord): void
  assistant(): Assistant | undefined
}

/** Hermes allows 60 requests a minute, for all open questions together. */
const pause = (reads: number) => (reads < 15 ? 4000 : 10_000)
const BUSY_MS = 30_000
// Counted in tries, not by the clock: a locked phone stands still while the time goes on.
const UNKNOWN_TRIES = 8
const REFUSED_TRIES = 8
const LOST_TRIES = 60
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

export class TriageDesk {
  private readonly followed = new Set<string>()
  /** Questions whose request has not ended yet, so Hermes may still be about to get them. */
  private readonly sending = new Set<string>()

  constructor(
    private readonly book: TriageBook,
    private readonly newId: () => string,
    private readonly sleep: (ms: number) => Promise<void> = wait,
    private readonly now: () => number = Date.now,
  ) {}

  /** Sends the question once. It is never sent again by itself. `firing` is when the alert began. */
  ask(key: string, question: string, firing?: number): void {
    const assistant = this.book.assistant()
    if (!assistant || this.book.get(key)?.status === 'working') return
    const conversation = `pulse-${this.newId()}`
    this.book.set(key, { conversation, askedAt: this.now(), status: 'working', ...(firing === undefined ? {} : { firing }) })
    this.sending.add(conversation)
    void assistant.ask(conversation, question).then(
      (state) => { this.settle(key, conversation, state) },
      (error: unknown) => {
        if (error instanceof RefusedError) this.settle(key, conversation, { state: 'failed', message: error.message })
        // A cut connection says nothing about the question. Following it finds out.
      },
    ).finally(() => { this.sending.delete(conversation) })
    void this.follow(key)
  }

  /** Looks again for an answer that could not be fetched. Sends no new question. */
  checkAgain(key: string): void {
    const record = this.book.get(key)
    if (!record?.isLost) return
    const { isLost: _lost, text: _text, endedAt: _ended, ...open } = record
    this.book.set(key, { ...open, status: 'working' })
    void this.follow(key)
  }

  /** Follows a question that is still open, also one from before the app was closed. */
  async follow(key: string): Promise<void> {
    const conversation = this.book.get(key)?.conversation
    if (conversation === undefined || this.followed.has(conversation)) return
    this.followed.add(conversation)
    let reads = 0
    let unknown = 0
    let refused = 0
    let lost = 0
    let isBusy = false
    try {
      for (;;) {
        await this.sleep(isBusy ? BUSY_MS : pause(reads++))
        isBusy = false
        const record = this.book.get(key)
        if (record?.conversation !== conversation || record.status !== 'working') return
        const assistant = this.book.assistant()
        if (!assistant) return
        try {
          const state = await assistant.read(conversation)
          refused = lost = 0
          if (state.state !== 'none') unknown = 0
          else if (!this.sending.has(conversation)) unknown++
          if (unknown >= UNKNOWN_TRIES) {
            this.settle(key, conversation, { state: 'failed', message: 'Hermes has no record of this question. It did not arrive, or Hermes was restarted meanwhile.' })
          } else this.settle(key, conversation, state)
        } catch (error) {
          if (error instanceof RefusedError && error.isBusy) isBusy = true
          else if (error instanceof RefusedError) refused++
          else lost++
          if (refused >= REFUSED_TRIES || lost >= LOST_TRIES) {
            this.settle(key, conversation, { state: 'failed', message: `The answer could not be fetched. ${messageOf(error)}` }, true)
          }
        }
      }
    } finally {
      this.followed.delete(conversation)
    }
  }

  /** Only for the question it belongs to, and only once. `isLost`: Hermes may still have the answer. */
  private settle(key: string, conversation: string, state: TriageState, isLost = false): void {
    const record = this.book.get(key)
    if (record?.conversation !== conversation || record.status !== 'working') return
    if (state.state === 'working' || state.state === 'none') return
    this.book.set(key, {
      ...record, status: state.state, text: state.state === 'failed' ? state.message : state.text, endedAt: this.now(), ...(isLost ? { isLost } : {}),
    })
  }
}
