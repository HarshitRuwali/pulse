import { describe, expect, test } from 'bun:test'
import { legend, parseLabelValuesQuery, substitute, validSelection } from '../../src/core/templateEngine'
import type { TemplateVariable } from '../../src/core/types'

const variable = (name: string, current: string[], options = ['host-a', 'host-b']): TemplateVariable =>
  ({ name, options, current, includeAll: true, multi: true })
const sub = (expr: string, variables: TemplateVariable[], step = 15) => substitute(expr, variables, '1h', step)

describe('template engine', () => {
  test('all three syntaxes', () => {
    expect(sub('$host ${host} [[host]] ${host:regex}', [variable('host', ['host-a'])]))
      .toBe('host-a host-a host-a host-a')
  })
  test('a longer name is not cut short', () => {
    expect(sub('$hostname', [variable('host', ['host-a'])])).toBe('$hostname')
  })
  test('multiple values become an alternation', () => {
    expect(sub('d=~"$disk"', [variable('disk', ['a.b', 'c'], ['a.b', 'c', 'd'])])).toBe('d=~"(a\\\\.b|c)"')
  })
  test('a multi-select variable with one value stays unescaped unless :regex', () => {
    const variables = [variable('disk', ['a.b'], ['a.b', 'c'])]
    expect(sub('$disk', variables)).toBe('a.b')
    expect(sub('${disk:regex}', variables)).toBe('a\\\\.b')
  })
  test('all joins every option', () => {
    expect(sub('$d', [variable('d', ['$__all'], ['x', 'y'])])).toBe('(x|y)')
  })
  test('all without options matches anything', () => {
    expect(sub('$d', [variable('d', ['$__all'], [])])).toBe('.*')
  })
  test('rate interval has a floor of one minute', () => {
    expect(sub('[$__rate_interval] $__interval', [], 10)).toBe('[60s] 10s')
    expect(sub('[$__rate_interval] $__interval', [], 60)).toBe('[240s] 60s')
  })
  test('range in seconds', () => {
    expect(sub('[$__range] [${__range}]', [])).toBe('[3600s] [3600s]')
  })
  test('legend uses labels', () => {
    expect(legend('{{host}} rx', { host: 'nas' })).toBe('nas rx')
    expect(legend('{{ host }}/{{device}}', { host: 'pi-1', device: 'eth0' })).toBe('pi-1/eth0')
    expect(legend(undefined, {})).toBeUndefined()
    expect(legend('__auto', {})).toBeUndefined()
    expect(legend('{{missing}}', {})).toBeUndefined()
    expect(legend('{{constructor}}', {})).toBeUndefined()
  })
  test('label_values queries', () => {
    expect(parseLabelValuesQuery(' label_values(host) ')).toEqual({ label: 'host' })
    expect(parseLabelValuesQuery('label_values(up{a="1",b="2"}, host)'))
      .toEqual({ label: 'host', match: 'up{a="1",b="2"}' })
    expect(parseLabelValuesQuery('label_values()')).toBeUndefined()
    expect(parseLabelValuesQuery('query_result(up)')).toBeUndefined()
  })
  test('valid selection', () => {
    expect(validSelection(variable('h', ['$__all']))).toEqual(['$__all'])
    expect(validSelection(variable('h', ['host-b', 'gone']))).toEqual(['host-b'])
    expect(validSelection(variable('h', ['gone']))).toEqual(['$__all'])
    expect(validSelection({ ...variable('h', ['gone']), includeAll: false })).toEqual(['host-a'])
    expect(validSelection({ ...variable('h', ['gone'], []), includeAll: false })).toEqual(['gone'])
  })
})
