// A stand-in Proxmox VE for UI tests: `bun tools/fake-proxmox.ts [port]`.
// Loopback only, plain http. State lives in memory; /ctl/log lists the requests,
// /ctl/viewonly?on=1 takes away the right to act.

import { demoProxmox, FAKE_TOKEN_ID, FAKE_TOKEN_SECRET } from '../src/demo/proxmox'
import { json } from '../src/demo/request'
import { serve } from './serve'

export { FAKE_TOKEN_ID, FAKE_TOKEN_SECRET }

export function startFakeProxmox(port = 8006, taskMs = 2000) {
  const { answer, ...control } = demoProxmox(taskMs)
  const server = serve(port, (request) => {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname === '/ctl/viewonly') control.setViewOnly(searchParams.get('on') === '1')
    return pathname.startsWith('/ctl/') ? json(control.log) : answer(request)
  })
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true), ...control }
}

if (import.meta.main) {
  const fake = startFakeProxmox(Number(process.argv[2] ?? 8006))
  console.log(`Fake Proxmox on ${fake.url}\nToken ID: ${FAKE_TOKEN_ID}\nToken secret: ${FAKE_TOKEN_SECRET}`)
}
