import { describe, expect, test } from 'bun:test'
import { loadColor, rgba, THEMES, themeById, type Palette } from '../../src/theme/themes'

function luminance(hex: string): number {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

describe.each(THEMES.flatMap((t) => [['light', t.id, t.light], ['dark', t.id, t.dark]] as [string, string, Palette][]))(
  '%s %s', (_scheme, _id, p) => {
    test.each(['text', 'dim', 'faint', 'label', 'accentHi', 'green', 'yellow', 'orange', 'red'] as const)(
      '%s is readable on the page and on cards', (key) => {
        expect(contrast(p[key], p.bg)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(p[key], p.surface)).toBeGreaterThanOrEqual(4.5)
      })
    test('text on filled controls is readable', () => {
      expect(contrast(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(p.text, p.raised)).toBeGreaterThanOrEqual(4.5)
    })
  })

test('rgba packs colour and opacity', () => {
  expect(rgba('#FF0080')).toBe(0xff0080ff)
  expect(rgba('#000000', 0)).toBe(0)
  expect(rgba('#FFFFFF', 0.5)).toBe(0xffffff80)
})
test('load colour changes at 75 and 90', () => {
  const p = themeById('orchid').dark
  expect([74.9, 75, 90, undefined, NaN].map((v) => loadColor(v, p))).toEqual([p.accentHi, p.orange, p.red, p.faint, p.faint])
})
test('an unknown theme falls back to the first', () => { expect(themeById('nope').id).toBe('orchid') })
