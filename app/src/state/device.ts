import { PulseKit } from 'app-pulsekit'
import { MMKV } from 'nitro-mmkv'
import { isTailscaleAddress, urlHost } from '../core/connection'
import { AbortError, NetworkError, type Transport } from '../core/http'
import { withDemo } from '../demo'
import { AppStore } from './store'

export const kit = new PulseKit()
const mmkv = new MMKV({ id: 'pulse' })

/** A lost answer must end sometime: Proxmox and Grafana both answer well within this. */
const TIMEOUT_MS = 20_000

// NitroUI's fetch drops Authorization when a redirect leaves the origin, which
// the clients rely on. Cookies are off: every request carries its own token.
const network: Transport = async (request) => {
  // A Tailscale address belongs to whoever answers on it once Tailscale is off, such as a
  // stranger's Wi-Fi, and over http they would be handed the token.
  if (request.url.startsWith('http://') && isTailscaleAddress(urlHost(request.url)) && !kit.hasTailnetAddress()) {
    throw new NetworkError('Tailscale is off, so nothing was sent.')
  }
  const controller = new AbortController()
  const cancel = () => { controller.abort() }
  if (request.signal?.aborted) throw new AbortError()
  request.signal?.addEventListener('abort', cancel)
  const timer = setTimeout(cancel, TIMEOUT_MS)
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: { ...request.headers, 'Cache-Control': 'no-cache' },
      ...(request.body === undefined ? {} : { body: request.body }),
      credentials: 'omit',
      signal: controller.signal,
    })
    return { status: response.status, body: await response.text() }
  } catch (error) {
    if (request.signal?.aborted) throw new AbortError()
    if (controller.signal.aborted) throw new NetworkError('The server took too long to answer.')
    throw new NetworkError(error instanceof Error ? error.message : 'Could not reach the server.')
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', cancel)
  }
}

export const store = new AppStore({
  storage: {
    getString: (key) => mmkv.getString(key),
    set: (key, value) => { mmkv.set(key, value) },
    remove: (key) => { mmkv.remove(key) },
  },
  secrets: {
    get: (key) => kit.getSecret(key),
    set: (key, value) => { kit.setSecret(key, value) },
    delete: (key) => { kit.deleteSecret(key) },
  },
  transport: withDemo(network),
  crypto: {
    sha256: (text) => kit.sha256(text),
    hmacSha256: (key, text) => kit.hmacSha256(key, text),
    randomHex: (bytes) => kit.randomHex(bytes),
  },
})
