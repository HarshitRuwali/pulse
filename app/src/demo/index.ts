// Demo mode: the whole app on invented data, with no server and no network.

import type { HttpRequest, HttpResponse, Transport } from '../core/http'
import { demoGrafana, FAKE_GRAFANA_TOKEN } from './grafana'
import { demoProxmox, FAKE_TOKEN_ID, FAKE_TOKEN_SECRET } from './proxmox'

// .invalid can never be a real name, so a request that slipped through would go nowhere.
const GRAFANA = 'https://grafana.demo.invalid'
const PROXMOX = 'https://proxmox.demo.invalid'

export const DEMO = {
  grafana: { address: GRAFANA, token: FAKE_GRAFANA_TOKEN },
  proxmox: { baseURL: PROXMOX, tokenId: FAKE_TOKEN_ID, tokenSecret: FAKE_TOKEN_SECRET, protectedTags: 'critical' },
}
export const isDemo = (address: string | undefined): boolean => address === GRAFANA

/** Sends everything to `real`, except what is addressed to the demo. */
export function withDemo(real: Transport): Transport {
  let services: { grafana: ReturnType<typeof demoGrafana>; proxmox: ReturnType<typeof demoProxmox> } | undefined
  return async (request: HttpRequest): Promise<HttpResponse> => {
    const isGrafana = request.url.startsWith(`${GRAFANA}/`)
    if (!isGrafana && !request.url.startsWith(`${PROXMOX}/`)) return real(request)
    if (!services) {
      const grafana = demoGrafana()
      services = { grafana, proxmox: demoProxmox(3000, grafana.setUp) }
    }
    const headers = Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]))
    return (isGrafana ? services.grafana : services.proxmox).answer({ ...request, headers })
  }
}
