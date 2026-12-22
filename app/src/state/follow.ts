import { isAbort } from '../core/http'
import type { TaskHandle } from '../extensions/types'

export type Outcome =
  | { kind: 'succeeded' }
  | { kind: 'failed'; message: string }
  /** Still running, or its result could not be read, when the wait ended. */
  | { kind: 'unknown'; message: string }

/** Follows a started action to its real result. A failed poll is retried: it says nothing about the task. */
export async function follow(
  task: TaskHandle,
  options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Outcome> {
  const { timeoutMs = 180_000, intervalMs = 1500, signal } = options
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) }))
  let lastError: string | undefined
  for (let waited = 0; waited < timeoutMs; waited += intervalMs) {
    await sleep(intervalMs)
    if (signal?.aborted) break
    try {
      const state = await task.poll(signal)
      if (state.state === 'succeeded') return { kind: 'succeeded' }
      if (state.state === 'failed') return { kind: 'failed', message: state.message }
      if (state.state === 'unknown') return { kind: 'unknown', message: state.message }
      lastError = undefined
    } catch (error) {
      if (isAbort(error)) break
      lastError = error instanceof Error ? error.message : String(error)
    }
  }
  return {
    kind: 'unknown',
    message: lastError ?? 'It is still running. Check its status before trying again.',
  }
}
