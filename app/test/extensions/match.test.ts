import { expect, test } from 'bun:test'
import { isSameName, matchResource } from '../../src/extensions/match'
import { extensionById } from '../../src/extensions/registry'
import type { Resource } from '../../src/extensions/types'

const r = (name: string, id = name): Resource => ({ id, name, detail: '', status: 'running', tags: [], isProtected: false })
const match = (host: string, names: string[], overrides: Record<string, string | null> = {}) =>
  matchResource(host, names.map((n, i) => r(n, `${n}#${i}`)), overrides)?.name

test('exact name ignoring case, before the first label', () => {
  expect(match('Host-A', ['host-a', 'host-a.example.com'])).toBe('host-a')
  expect(match('host-a.example.com', ['host-a'])).toBe('host-a')
  expect(match('host-a', ['HOST-A.example.com'])).toBe('HOST-A.example.com')
  expect(match('host-a', ['host-ab'])).toBeUndefined()
})

test('ambiguity is no match', () => {
  expect(match('host-a', ['host-a', 'Host-A'])).toBeUndefined()
  expect(match('host-a', ['host-a.example.com', 'host-a.example.org'])).toBeUndefined()
  expect(match('host-a.example.com', ['host-a.example.org'])).toBeUndefined()
})

test('addresses are not split into labels', () => {
  expect(match('192.0.2.1', ['192'])).toBeUndefined()
  expect(match('192.0.2.1:9100', ['192'])).toBeUndefined()
  expect(match('', [''])).toBeUndefined()
})

test('an override wins, and may mean no match', () => {
  const list = [r('host-a', 'node-a/qemu/100'), r('host-b', 'node-a/qemu/101')]
  expect(matchResource('host-a', list, { 'host-a': 'node-a/qemu/101' })?.name).toBe('host-b')
  for (const value of ['', null, 'node-a/qemu/999']) {
    expect(matchResource('host-a', list, { 'host-a': value })).toBeUndefined()
  }
  expect(matchResource('constructor', [r('constructor')], {})?.name).toBe('constructor')
})

test('registry', () => {
  expect(extensionById('proxmox')?.name).toBe('Proxmox VE')
  expect(extensionById('nope')).toBeUndefined()
})

test('the same machine under a short and a full name, but never a guess', () => {
  expect(isSameName('Node-A', 'node-a')).toBe(true)
  expect(isSameName('node-a.example.com', 'node-a')).toBe(true)
  for (const [a, b] of [['node-a.example.com', 'node-a.example.org'], ['node-a', 'node-b'], ['', ''], ['10.0', '10.1']] as const) expect(isSameName(a, b)).toBe(false)
})
