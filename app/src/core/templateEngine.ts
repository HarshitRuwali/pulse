// Pure text substitution for Grafana dashboard variables and legends.

import { promString, regexEscape } from './grafanaClient'
import { own } from './json'
import { rangeSeconds, type TimeRange } from './timeRange'
import type { TemplateVariable } from './types'

const ALL = '$__all'

/** Replaces $var, ${var}, ${var:format} and [[var]]. Unknown names are left as written. */
export function substitute(
  expr: string, variables: readonly TemplateVariable[], range: TimeRange, stepSeconds: number,
): string {
  const pattern = /\$\{(\w+)(?::(\w+))?\}|\[\[(\w+)(?::(\w+))?\]\]|\$(\w+)/g
  return expr.replace(pattern, (
    whole: string, braced?: string, bracedFormat?: string,
    bracketed?: string, bracketedFormat?: string, plain?: string,
  ) => {
    const name = braced ?? bracketed ?? plain ?? ''
    const builtIn = builtInValue(name, range, stepSeconds)
    if (builtIn !== undefined) return builtIn
    const variable = variables.find((v) => v.name === name)
    return variable ? valueOf(variable, bracedFormat ?? bracketedFormat) : whole
  })
}

/**
 * Turns "{{host}} rx" into text using the series labels. Undefined when there
 * is no usable format, so the caller can keep its own name.
 */
export function legend(format: string | undefined, labels: Record<string, string>): string | undefined {
  if (!format || format === '__auto') return undefined
  const result = format
    .replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (_: string, name: string) => own(labels, name) ?? '')
    .trim()
  return result === '' ? undefined : result
}

function builtInValue(name: string, range: TimeRange, stepSeconds: number): string | undefined {
  const step = Math.max(Math.trunc(stepSeconds), 1)
  const seconds = rangeSeconds(range)
  switch (name) {
    case '__rate_interval': return `${Math.max(step * 4, 60)}s`
    case '__interval': return `${step}s`
    case '__interval_ms': return `${step * 1000}`
    case '__range': return `${seconds}s`
    case '__range_s': return `${seconds}`
    case '__range_ms': return `${seconds * 1000}`
    default: return undefined
  }
}

function valueOf(variable: TemplateVariable, format: string | undefined): string {
  const isAll = variable.current.length === 0 || variable.current.includes(ALL)
  const chosen = (isAll ? variable.options : variable.current).filter((v) => v !== ALL)
  const [first] = chosen
  if (first === undefined) return '.*'
  if (!isAll && chosen.length === 1) return format === 'regex' ? regexLiteral(first) : first
  return `(${chosen.map(regexLiteral).join('|')})`
}

/** Regex escaped, then escaped again for the quoted PromQL string it sits in. */
function regexLiteral(value: string): string {
  return promString(regexEscape(value)).slice(1, -1)
}

export interface LabelValuesQuery { label: string; match?: string }

/** label_values(label) or label_values(metric, label). */
export function parseLabelValuesQuery(query: string): LabelValuesQuery | undefined {
  const text = query.trim()
  const prefix = 'label_values('
  if (!text.startsWith(prefix) || !text.endsWith(')')) return undefined
  const inner = text.slice(prefix.length, -1)
  const comma = inner.lastIndexOf(',')
  const label = inner.slice(comma + 1).trim()
  if (label === '') return undefined
  return comma < 0 ? { label } : { label, match: inner.slice(0, comma).trim() }
}

/** The selection to keep once a variable's options are known. */
export function validSelection(variable: TemplateVariable): string[] {
  if (variable.includeAll && variable.current.includes(ALL)) return [ALL]
  const kept = variable.current.filter((v) => variable.options.includes(v))
  if (kept.length > 0) return kept
  if (variable.includeAll) return [ALL]
  const [first] = variable.options
  return first === undefined ? variable.current : [first]
}
