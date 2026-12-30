// A stand-in Grafana for UI tests and screenshots: `bun tools/fake-grafana.ts [port]`.
// Loopback only, plain http. /ctl/set?host=host-b&up=0 changes a machine;
// /ctl/alert?name=X adds an alert; /ctl/log lists the requests.

import { demoGrafana, FAKE_GRAFANA_TOKEN } from '../src/demo/grafana'
import { serve } from './serve'

export { FAKE_GRAFANA_TOKEN }

export function startFakeGrafana(port = 3000) {
  return serve(port, demoGrafana().answer)
}

if (import.meta.main) {
  const server = startFakeGrafana(Number(process.argv[2] ?? 3000))
  console.log(`fake Grafana on http://localhost:${server.port}, token ${FAKE_GRAFANA_TOKEN}`)
}
