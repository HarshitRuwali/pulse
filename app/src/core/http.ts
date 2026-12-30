// The one way the app talks HTTP. Clients take a Transport, so tests and
// previews can answer without a network.

export interface HttpRequest {
  method: 'GET' | 'POST' | 'DELETE'
  url: string
  headers: Record<string, string>
  body?: string
  signal?: AbortSignal
}
export interface HttpResponse { status: number; body: string }
/** Rejects with NetworkError when there is no answer, AbortError when aborted. */
export type Transport = (request: HttpRequest) => Promise<HttpResponse>

export class NetworkError extends Error {
  override readonly name = 'NetworkError'
}
export class AbortError extends Error {
  override readonly name = 'AbortError'
  constructor() { super('Cancelled') }
}
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}
