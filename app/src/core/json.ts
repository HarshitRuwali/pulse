// Narrowing helpers for answers that are only known to be `unknown`.

export type JsonObject = Record<string, unknown>

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Own properties only, so a label called "constructor" finds nothing inherited. */
export function own<T>(object: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function int(value: unknown): number | undefined {
  const n = num(value)
  return n === undefined ? undefined : Math.trunc(n)
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function objects(value: unknown): JsonObject[] {
  return list(value).filter(isObject)
}

export function strings(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === 'string')
}

export function object(value: unknown): JsonObject {
  return isObject(value) ? value : {}
}

export function stringMap(value: unknown): Record<string, string> {
  // fromEntries defines own properties, so "__proto__" stays an ordinary label.
  return Object.fromEntries(
    Object.entries(object(value)).filter((e): e is [string, string] => typeof e[1] === 'string'),
  )
}
