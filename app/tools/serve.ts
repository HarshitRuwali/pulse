import type { HttpResponse } from '../src/core/http'
import type { DemoRequest } from '../src/demo/request'

/** Puts a demo service on a loopback port. */
export function serve(port: number, answer: (request: DemoRequest) => HttpResponse) {
  return Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(request) {
      const { status, body } = answer({
        method: (['GET', 'POST', 'DELETE'].includes(request.method) ? request.method : 'GET') as DemoRequest['method'],
        url: request.url,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      })
      return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
    },
  })
}
