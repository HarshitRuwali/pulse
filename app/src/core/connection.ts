// Checks on what the user typed. URLs are taken apart by hand because React
// Native's URL implements only part of the standard.

import { GrafanaError } from './errors'
import type { DatasourceRef } from './types'

const URL_PARTS = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/
const AUTHORITY = /^(\[[0-9A-Fa-f:.]+(?:%[^\]]+)?\]|[^\s:[\]<>"\\^`{|}]+)(?::(\d*))?$/

function split(url: string): { scheme: string; host: string; port: string | undefined; path: string } | undefined {
  const parts = URL_PARTS.exec(url)
  if (!parts) return undefined
  const authority = parts[2] ?? ''
  const match = AUTHORITY.exec(authority.slice(authority.lastIndexOf('@') + 1))
  if (!match) return undefined
  return { scheme: (parts[1] ?? '').toLowerCase(), host: match[1] ?? '', port: match[2], path: parts[3] ?? '' }
}

/** Adds https when no scheme was typed, drops trailing slashes, query, fragment and userinfo. */
export function normalizeURL(input: string): string {
  let text = input.trim()
  if (!text.includes('://')) text = `https://${text}`
  const url = split(text)
  if (!url || (url.scheme !== 'http' && url.scheme !== 'https') || Number(url.port ?? 0) > 65535) {
    throw new GrafanaError('badURL')
  }
  // Encodes spaces and the like, leaving existing escapes alone.
  const path = url.path
    .replace(/[^A-Za-z0-9\-._~!$&'()*+,;=:@/%]+/g, (run) =>
      // A lone surrogate would make encodeURI throw.
      encodeURI(Array.from(run, (c) => (/^[\ud800-\udfff]$/.test(c) ? '\ufffd' : c)).join('')))
    .replace(/\[/g, '%5B')
    .replace(/\]/g, '%5D')
    .replace(/\/+$/, '')
  return `${url.scheme}://${url.host}${url.port ? `:${url.port}` : ''}${path}`
}

/** The host name of a URL, IPv6 brackets included; empty when there is none. */
export function urlHost(url: string): string {
  return split(url)?.host ?? ''
}

/**
 * Hosts App Transport Security lets the app reach over plain http, given
 * NSAllowsLocalNetworking: IP addresses, unqualified names and .local names.
 * Any other name needs https.
 */
export function allowsPlainHTTP(host: string): boolean {
  let name = host.toLowerCase()
  if (name.startsWith('[') && name.endsWith(']')) name = name.slice(1, -1)
  if (name.endsWith('.')) name = name.slice(0, -1)
  if (name === '') return false
  if (isIPv4(name) || isIPv6(name)) return true
  return !name.includes('.') || name.endsWith('.local')
}

/** 100.64.0.0/10 and Tailscale's own IPv6 range. Encrypted, but only while Tailscale is on. */
export function isTailscaleAddress(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (name.startsWith('fd7a:115c:a1e0:')) return true
  // A leading zero makes some parsers read an octal number, and so another address.
  const parts = name.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return false
  return parts[0] === '100' && Number(parts[1]) >= 64 && Number(parts[1]) <= 127
}

function isIPv4(name: string): boolean {
  const octets = name.split('.')
  return octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)
}

function isIPv6(name: string): boolean {
  const address = name.replace(/%.*$/, '')
  if (!address.includes(':')) return false
  const tail = address.slice(address.lastIndexOf(':') + 1)
  if (tail.includes('.') && !isIPv4(tail)) return false
  return /^[0-9a-f:]+$/.test(tail.includes('.') ? address.slice(0, -tail.length) : address)
}

export function isValidLabelName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
}

/** The saved UID when Grafana still lists it, else the first of that type. */
export function pickDatasource(
  saved: string | undefined, type: string, found: readonly DatasourceRef[],
): string | undefined {
  const ofType = found.filter((d) => d.type === type)
  return ofType.some((d) => d.uid === saved) ? saved : ofType[0]?.uid
}
