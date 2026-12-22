// Small stand-ins for what a web server has and Hermes does not.

import type { HttpRequest, HttpResponse } from '../core/http'

/** Header names are lower case. */
export type DemoRequest = Pick<HttpRequest, 'method' | 'url' | 'headers' | 'body'>

export function json(value: unknown, status = 200): HttpResponse {
  return { status, body: JSON.stringify(value) }
}

const decode = (text: string) => decodeURIComponent(text.replace(/\+/g, ' '))

export function parseForm(text: string): Map<string, string> {
  const form = new Map<string, string>()
  for (const pair of text.split('&')) {
    if (pair === '') continue
    const at = pair.indexOf('=')
    const key = decode(at < 0 ? pair : pair.slice(0, at))
    // The first wins, as with URLSearchParams.get.
    if (!form.has(key)) form.set(key, at < 0 ? '' : decode(pair.slice(at + 1)))
  }
  return form
}

export function splitURL(url: string): { path: string; rawPath: string; query: Map<string, string> } {
  const [address = '', search = ''] = url.split('?')
  const rawPath = address.replace(/^[a-z]+:\/\/[^/]*/i, '') || '/'
  return { path: decodeURIComponent(rawPath), rawPath, query: parseForm(search) }
}
