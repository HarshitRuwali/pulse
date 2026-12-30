// Read-only Grafana client. Every request carries the token as a Bearer header.
// The Transport must not forward that header to another host or from https to
// http on a redirect.

import { sortByName } from './compare'
import { GrafanaError } from './errors'
import { AbortError, isAbort, type HttpRequest, type HttpResponse, type Transport } from './http'
import { isObject, own, parseJson, str } from './json'
import { memoryPercent } from './memory'
import {
  jsonObject, parseAlertRules, parseDashboard, parseDatasourceList, parseFrontendSettings,
  parseLabelValues, parseLoki, parsePromResponse, parseSearch, parseSilences, seriesName,
} from './parsing'
import { buildSilence } from './silence'
import type { AlertInstance, ConnectionSettings, GrafanaAPI, HostSummary, Sample, Silence } from './types'

const TIMEOUT_MS = 15000

type Item = [name: string, value: string]

/** A PromQL or LogQL double-quoted string literal. */
export function promString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Escapes RE2 metacharacters. Wrap the result in promString before use in a query. */
export function regexEscape(s: string): string {
  return s.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&')
}

/** Percent-encodes everything but the unreserved characters. */
function encode(s: string): string {
  // encodeURIComponent throws on a lone surrogate.
  const safe = Array.from(s, (c) => (/^[\ud800-\udfff]$/.test(c) ? '\ufffd' : c)).join('')
  return encodeURIComponent(safe).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

const formEncode = (items: Item[]): string => items.map(([n, v]) => `${encode(n)}=${encode(v)}`).join('&')

const unixSeconds = (ms: number): string => (ms / 1000).toFixed(3)

// Built as text: nanoseconds exceed Number.MAX_SAFE_INTEGER.
function unixNanoseconds(ms: number): string {
  const whole = Math.round(ms)
  return whole === 0 ? '0' : `${whole}000000`
}

/** Rejects on abort or timeout even if the transport ignores its signal. */
async function exchange(
  transport: Transport, request: HttpRequest, signal: AbortSignal | undefined,
): Promise<HttpResponse> {
  if (signal?.aborted) throw new AbortError()
  const controller = new AbortController()
  let fail: (error: Error) => void = () => {}
  const stopped = new Promise<never>((_, reject) => { fail = reject })
  const stop = (error: Error) => {
    fail(error)
    controller.abort()
  }
  const onAbort = () => stop(new AbortError())
  const timer = setTimeout(() => stop(new GrafanaError('transport', 'The request timed out.')), TIMEOUT_MS)
  signal?.addEventListener('abort', onAbort)
  try {
    // stop() rejects `stopped` before it aborts, so this wins over the transport's own rejection.
    const response = await Promise.race([stopped, transport({ ...request, signal: controller.signal })])
    if (signal?.aborted) throw new AbortError()
    return response
  } catch (error) {
    if (signal?.aborted) throw new AbortError()
    if (error instanceof GrafanaError || isAbort(error)) throw error
    throw new GrafanaError('transport', error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export function createGrafanaClient(
  settings: ConnectionSettings, token: string, transport: Transport,
): GrafanaAPI {
  const label = settings.hostLabel

  async function send(
    path: string, method: 'GET' | 'POST' | 'DELETE', query: Item[], form: Item[] | undefined, signal?: AbortSignal, json?: unknown,
  ): Promise<string> {
    const base = settings.baseURL.replace(/[?#].*$/, '').replace(/\/+$/, '')
    if (!/^https?:\/\/[^/]/i.test(base)) throw new GrafanaError('badURL')
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    const request: HttpRequest = {
      method,
      url: base + path + (query.length > 0 ? `?${formEncode(query)}` : ''),
      headers,
    }
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
      request.body = formEncode(form)
    } else if (json !== undefined) {
      headers['Content-Type'] = 'application/json'
      request.body = JSON.stringify(json)
    }
    const response = await exchange(transport, request, signal)
    if (response.status === 401 || response.status === 403) throw new GrafanaError('unauthorized')
    if (response.status < 200 || response.status >= 300) {
      throw new GrafanaError('http', response.body.slice(0, 2000), response.status)
    }
    return response.body
  }

  const get = (path: string, signal?: AbortSignal, query: Item[] = []) =>
    send(path, 'GET', query, undefined, signal)

  /** Datasource queries: a Prometheus error body becomes a query error. */
  async function queryData(
    path: string, method: 'GET' | 'POST', items: Item[], signal?: AbortSignal,
  ): Promise<string> {
    try {
      return method === 'POST'
        ? await send(path, method, [], items, signal)
        : await send(path, method, items, undefined, signal)
    } catch (error) {
      if (!(error instanceof GrafanaError) || error.kind !== 'http') throw error
      const body = parseJson(error.detail)
      if (isObject(body)) {
        const message = str(body['error'])
        if (body['status'] === 'error' && message !== undefined) throw new GrafanaError('query', message)
        // Grafana's own 404 is JSON with a message; one from Prometheus or Loki is not.
        if (error.status === 404 && typeof body['message'] === 'string') {
          throw new GrafanaError('datasourceMissing')
        }
      }
      throw error
    }
  }

  const proxy = (uid: string) => `/api/datasources/proxy/uid/${encode(uid)}`

  function promBase(): string {
    if (!settings.prometheusUID) throw new GrafanaError('query', 'No Prometheus datasource was found.')
    return proxy(settings.prometheusUID)
  }

  async function promInstant(query: string, at?: number, signal?: AbortSignal): Promise<Sample[]> {
    const form: Item[] = [['query', query]]
    if (at !== undefined) form.push(['time', unixSeconds(at)])
    const result = parsePromResponse(
      await queryData(`${promBase()}/api/v1/query`, 'POST', form, signal), label)
    switch (result.type) {
      case 'vector': return result.samples
      case 'scalar': return [result.sample]
      case 'matrix': return result.series.flatMap((line) => {
        const last = line.points[line.points.length - 1]
        return last ? [{ labels: line.labels, value: last.value }] : []
      })
    }
  }

  async function hosts(signal?: AbortSignal): Promise<HostSummary[]> {
    const knownQuery = `max by (${label}) (last_over_time(node_uname_info[30d]))`
    const infoQuery = `max by (${label}, nodename, release, role, os) (max_over_time(node_uname_info[6h]))`
    const presentQuery = `max by (${label}) (node_uname_info)`
    const upQuery = `max by (${label}) (up{${label}!=""})`
    const cpuQuery = `100 * (1 - avg by (${label}) (rate(node_cpu_seconds_total{mode="idle"}[5m])))`
    const memQuery = memoryPercent({ by: label })
    const rootFilter = '{mountpoint="/",fstype!~"tmpfs|overlay"}'
    const diskQuery = `100 * (1 - (max by (${label}) (node_filesystem_avail_bytes${rootFilter}) / max by (${label}) (node_filesystem_size_bytes${rootFilter})))`
    const loadQuery = `max by (${label}) (node_load1)`
    const uptimeQuery = `max by (${label}) (time() - node_boot_time_seconds)`
    const coresQuery = `count by (${label}) (node_cpu_seconds_total{mode="idle"})`

    /** A query whose failure must not fail the caller. Undefined means it failed. */
    const optional = async (query: string): Promise<Sample[] | undefined> => {
      try {
        return await promInstant(query, undefined, signal)
      } catch (error) {
        if (isAbort(error)) throw error
        return undefined
      }
    }
    const byHost = (samples: Sample[] | undefined): Map<string, number> => {
      const result = new Map<string, number>()
      for (const sample of samples ?? []) {
        const name = own(sample.labels, label)
        if (name !== undefined) result.set(name, sample.value)
      }
      return result
    }

    const [known, info, present, ...rest] = await Promise.all([
      promInstant(knownQuery, undefined, signal),
      optional(infoQuery),
      optional(presentQuery),
      optional(upQuery),
      optional(cpuQuery),
      optional(memQuery),
      optional(diskQuery),
      optional(loadQuery),
      optional(uptimeQuery),
      optional(coresQuery),
    ])
    if (signal?.aborted) throw new AbortError()
    const [up, cpu, mem, disk, load, uptime, cores] = rest.map(byHost)
    const presentNames = present ? new Set(byHost(present).keys()) : undefined

    const extras = new Map<string, Record<string, string>>()
    for (const sample of info ?? []) {
      const name = own(sample.labels, label)
      if (name === undefined) continue
      extras.set(name, Object.fromEntries(Object.entries(sample.labels)
        .filter(([key, value]) => value !== '' && key !== label && key !== '__name__')))
    }

    const names = [...byHost(known).keys()].filter((name) => name !== '')
    return sortByName(names.map((name): HostSummary => {
      // node_uname_info present means node_exporter answers. up is the best of
      // the host's targets, so one failed side exporter (cAdvisor, promtail)
      // does not mark the whole host down. If the presence query failed, only
      // an explicit up == 1 counts.
      const isUp = presentNames
        ? presentNames.has(name) && up?.get(name) !== 0
        : up?.get(name) === 1
      const host: HostSummary = { name, isUp, extraLabels: extras.get(name) ?? {}, isRemembered: false }
      const cpuPercent = cpu?.get(name)
      const memoryPercent = mem?.get(name)
      const rootDiskPercent = disk?.get(name)
      const load1 = load?.get(name)
      const uptimeSeconds = uptime?.get(name)
      const cpuCount = cores?.get(name)
      if (cpuPercent !== undefined) host.cpuPercent = cpuPercent
      if (memoryPercent !== undefined) host.memoryPercent = memoryPercent
      if (rootDiskPercent !== undefined) host.rootDiskPercent = rootDiskPercent
      if (load1 !== undefined) host.load1 = load1
      if (uptimeSeconds !== undefined) host.uptimeSeconds = uptimeSeconds
      if (cpuCount !== undefined) host.cpuCount = Math.trunc(cpuCount)
      return host
    }))
  }

  return {
    async checkConnection(signal) {
      const version = str(jsonObject(await get('/api/health', signal))['version']) ?? 'unknown'
      // health needs no auth, so prove the token separately.
      await get('/api/search', signal, [['limit', '1']])
      return version
    },

    async discoverDatasources(signal) {
      try {
        return parseDatasourceList(await get('/api/datasources', signal))
      } catch (error) {
        if (!(error instanceof GrafanaError)) throw error
        return parseFrontendSettings(await get('/api/frontend/settings', signal))
      }
    },

    hosts,
    promInstant,

    async promRange(query, start, end, stepSeconds, signal) {
      const form: Item[] = [
        ['query', query],
        ['start', unixSeconds(start)],
        ['end', unixSeconds(end)],
        ['step', String(Math.max(1, Math.round(stepSeconds)))],
      ]
      const result = parsePromResponse(
        await queryData(`${promBase()}/api/v1/query_range`, 'POST', form, signal), label)
      switch (result.type) {
        case 'matrix': return result.series
        case 'vector': return result.samples.map((s) => ({
          name: seriesName(s.labels, label), labels: s.labels, points: [{ date: end, value: s.value }],
        }))
        case 'scalar': return [{ name: 'value', labels: {}, points: [{ date: end, value: result.sample.value }] }]
      }
    },

    async promLabelValues(name, match, signal) {
      const items: Item[] = match ? [['match[]', match]] : []
      const path = `${promBase()}/api/v1/label/${encode(name)}/values`
      return parseLabelValues(await queryData(path, 'GET', items, signal))
    },

    async lokiRange(query, start, end, limit, signal) {
      if (!settings.lokiUID) throw new GrafanaError('query', 'No Loki datasource was found.')
      const items: Item[] = [
        ['query', query],
        ['start', unixNanoseconds(start)],
        ['end', unixNanoseconds(end)],
        ['limit', String(limit)],
        ['direction', 'backward'],
      ]
      const path = `${proxy(settings.lokiUID)}/loki/api/v1/query_range`
      try {
        return parseLoki(await queryData(path, 'GET', items, signal))
      } catch (error) {
        // Loki reports LogQL mistakes as plain text.
        if (error instanceof GrafanaError && error.kind === 'http' && error.status === 400) {
          throw new GrafanaError('query', error.detail.slice(0, 200))
        }
        throw error
      }
    },

    async alerts(signal) {
      // The plain alerts endpoint also lists every normal instance: over 1 MB for a
      // small fleet. Rules can be asked for by state. A Grafana too old for these
      // filters ignores them and sends everything, which still parses.
      const path = '/api/prometheus/grafana/api/v1/rules'
      const [active, broken] = await Promise.all([
        get(path, signal, ['firing', 'pending', 'recovering', 'error', 'nodata'].map((s): Item => ['state', s])),
        get(path, signal, [['health', 'error'], ['health', 'nodata']]),
      ])
      return parseAlertRules([active, broken])
    },

    async silences(signal) {
      return parseSilences(await get('/api/v1/alertmanager', signal))
    },

    async silence(alert: AlertInstance, endsAt: number, signal?: AbortSignal): Promise<Silence> {
      try {
        const body = await send('/api/v1/alertmanager', 'POST', [], undefined, signal, buildSilence(alert, endsAt, Date.now()))
        return parseSilences(body)[0] ?? { id: '', matchers: [], startsAt: Date.now(), endsAt, comment: 'from Pulse', createdBy: 'Pulse' }
      } catch (error) {
        if (error instanceof GrafanaError && error.kind === 'unauthorized') {
          throw new Error('The Grafana token needs the Editor role to silence alerts. Give the same token Editor, then try again.')
        }
        throw error
      }
    },

    async unsilence(id: string, signal?: AbortSignal): Promise<void> {
      try {
        await send(`/api/v1/alertmanager/${encode(id)}`, 'DELETE', [], undefined, signal)
      } catch (error) {
        if (error instanceof GrafanaError && error.kind === 'unauthorized') {
          throw new Error('The Grafana token needs the Editor role to silence alerts. Give the same token Editor, then try again.')
        }
        throw error
      }
    },

    async searchDashboards(query, signal) {
      const items: Item[] = [['type', 'dash-db'], ['limit', '1000']]
      if (query) items.push(['query', query])
      return parseSearch(await get('/api/search', signal, items))
    },

    async dashboard(uid, signal) {
      const result = parseDashboard(await get(`/api/dashboards/uid/${encode(uid)}`, signal))
      if (result.ref.uid === '') result.ref.uid = uid
      return result
    },
  }
}
