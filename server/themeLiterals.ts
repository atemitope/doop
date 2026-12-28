import type { Container, Rule } from 'postcss'
import safeParse from 'postcss-safe-parser'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { authoredValue, COLOR_CALL, COLORLESS, spelled, withoutCalls } from './tokenLiterals.ts'

/**
 * The colors some CSS writes out that stay as they are when a frame switches to a theme. A color
 * follows the theme when it comes from a token, or when the CSS sets the same property on the same
 * element again under `[data-doop-theme="…"]`.
 */

export interface ThemelessColor {
  property: string
  value: string
}

const THEME_ATTRIBUTE = new RegExp(`\\[\\s*${DOOP_ATTR.theme}\\s*(?:=\\s*["']?([\\w-]*)["']?\\s*)?\\]`, 'gi')
const COLOR = new RegExp(`#[0-9a-f]{3,8}\\b|(?<![\\w-])(?:white|black)(?![\\w-])|${COLOR_CALL.source}`, 'gi')
const UNSEEN = /^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$|\/ ?0(?:\.0*)?%? ?\)$|^(?:rgb|hsl)a\((?:[^,]*,){3} ?0(?:\.0*)?%? ?\)$/

/** The theme a canvas calls dark: `dark`, or a name with that word in it (`brand-dark`). */
export function darkThemeOf(themes: readonly string[]): string | undefined {
  return themes.find((theme) => theme === 'dark') ?? themes.find((theme) => theme.split('-').includes('dark'))
}

/** What the declarations of a block are about. Nested rules are named by the block around them,
 *  never written out in full: lists nested in lists would double at every level. */
interface Block {
  /** the element `&` stands for in this block, the same number for the same selectors under another theme */
  scope: number
  /** what each selector styles (its last compound, the theme condition left out), with its themes */
  targets: { subject: string; themes: readonly string[] }[]
  /** themes that hold for the whole block */
  themes: readonly string[]
  /** inside `@media (prefers-color-scheme: …)`, which a canvas theme does not switch */
  scheme: boolean
}

const TOP: Block = { scope: 0, targets: [], themes: [], scheme: false }
/** Selectors read per rule: a longer list is generated, and its first ones tell enough. */
const MAX_SELECTORS = 50

function ruleBlock(rule: Rule, outer: Block, scopeOf: (name: string) => number): Block {
  const selectors = rule.selectors.slice(0, MAX_SELECTORS).map((selector) => ({
    themes: [...outer.themes, ...[...selector.matchAll(THEME_ATTRIBUTE)].map((match) => match[1] ?? '')],
    plain: selector.replace(THEME_ATTRIBUTE, '').trim(),
  }))
  const names = selectors.map(({ plain }) => plain).join()
  return {
    scope: names === '&' ? outer.scope : scopeOf(`${outer.scope} ${names}`),
    targets: selectors.map(({ plain, themes }) => {
      const subject = plain.split(/[\s>+~]+/).at(-1) ?? ''
      return { subject: subject === '&' ? `&${outer.scope}` : `${outer.scope} ${subject}`, themes }
    }),
    themes: selectors.find(({ themes }) => themes.length === outer.themes.length)?.themes ?? selectors[0]?.themes ?? [],
    scheme: outer.scheme,
  }
}

/** Properties that set the same color share a family: `background` and `background-color`. */
const familyOf = (property: string) => /^(?:background|border|outline)(?=-|$)/.exec(property)?.[0] ?? property

/** Each color `css` hardcodes that no rule of it changes under `theme`, once per property. */
export function themelessColors(css: string, theme: string): ThemelessColor[] {
  const scopes = new Map<string, number>()
  const scopeOf = (name: string) => scopes.get(name) ?? scopes.set(name, scopes.size + 1).size
  const blocks = new Map<unknown, Block>()
  const covered = new Set<string>()
  const plain: (ThemelessColor & { self: string; subjects: string[] })[] = []
  safeParse(css).walk((node) => {
    const block = blocks.get(node.parent) ?? TOP
    if (node.type === 'rule') blocks.set(node, ruleBlock(node, block, scopeOf))
    if (node.type === 'atrule' && (node as Container).nodes)
      blocks.set(node, { ...block, scheme: block.scheme || /prefers-color-scheme/i.test(node.params) })
    if (node.type !== 'decl') return
    const property = node.prop.toLowerCase()
    if (COLORLESS.test(property)) return
    const keyed = (subject: string) => `${subject} ${familyOf(property)}`
    for (const { subject, themes } of block.targets) if (themes.includes(theme)) covered.add(keyed(subject))
    const subjects = block.targets.filter(({ themes }) => !themes.length).map(({ subject }) => keyed(subject))
    if (!subjects.length || block.scheme) return
    /* these two follow the theme, or mix in a token that does */
    const value = withoutCalls(authoredValue(node.value), (name) => /\b(?:light-dark|color-mix)$/i.test(name))
    for (const [literal] of value.matchAll(COLOR)) {
      const color = spelled(literal)
      /* a call around a token has lost it by now: `rgb(from var r g b)` */
      if (!UNSEEN.test(color) && !/\b(?:var|from)\b/.test(color))
        plain.push({ property, value: color, self: keyed(`&${block.scope}`), subjects })
    }
  })
  const found = new Map<string, ThemelessColor>()
  for (const { property, value, self, subjects } of plain)
    if (!covered.has(self) && !subjects.every((subject) => covered.has(subject)))
      found.set(`${property} ${value}`, { property, value })
  return [...found.values()]
}
