/**
 * @sylang/core parse output → store {@link ParsedFile}.
 *
 * MIRROR of `@sylang/index`'s extract.ts + hash.ts (canonical source in
 * sylang-core/packages/index/src). Vendored until `@sylang/index` is published;
 * keep in sync. The Sylang relation/edge semantics MUST match the SQLite
 * adapter so both tiers index identically.
 */
import type { DocumentSymbols, SylangSymbol } from '@sylang/core'
import type { IndexedEdge, IndexedSymbol, ParsedFile } from './adapter'

/** cyrb53 — pure-JS change-detection digest (not cryptographic). */
export function contentHash(str: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hi = (h2 >>> 0).toString(16).padStart(8, '0')
  const lo = (h1 >>> 0).toString(16).padStart(8, '0')
  return hi + lo
}

/** Props that may contain `ref` but are NOT relations (config gating / filepaths). */
const NON_RELATION_PROPS = new Set(['when', 'config', 'ref', 'source'])

/** Normalise a property's values to a flat token list (handles both the
 * pre-tokenized and single-string relation storage forms the core parser uses). */
function flattenTokens(rawValues: Array<string>): Array<string> {
  return rawValues.flatMap((v) => v.split(/[\s,]+/)).filter(Boolean)
}

export function edgesFromSymbol(sym: SylangSymbol): Array<IndexedEdge> {
  const edges: Array<IndexedEdge> = []
  for (const [rel, rawValues] of sym.properties) {
    if (NON_RELATION_PROPS.has(rel)) continue
    const tokens = flattenTokens(rawValues)
    if (!tokens.includes('ref')) continue
    let i = 0
    while (i < tokens.length) {
      if (tokens[i] === 'ref') {
        i += 2 // skip 'ref' and the object-type token
        while (i < tokens.length && tokens[i] !== 'ref') {
          const dst = tokens[i]
          if (dst) edges.push({ src: sym.name, rel, dst, srcFile: sym.fileUri, line: sym.line })
          i += 1
        }
      } else {
        i += 1
      }
    }
  }
  return edges
}

function bodyFromSymbol(sym: SylangSymbol): string {
  const parts: Array<string> = [sym.name, sym.kind]
  for (const [key, vals] of sym.properties) {
    if (NON_RELATION_PROPS.has(key)) continue
    if (flattenTokens(vals).includes('ref')) continue
    parts.push(key, ...vals)
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function toIndexedSymbol(sym: SylangSymbol): IndexedSymbol {
  const props: Record<string, unknown> = {}
  for (const [k, v] of sym.properties) props[k] = v
  return {
    id: sym.name,
    file: sym.fileUri,
    kind: sym.kind,
    name: sym.name,
    line: sym.line,
    props,
    body: bodyFromSymbol(sym),
  }
}

function walk(sym: SylangSymbol, outSyms: Array<IndexedSymbol>, outEdges: Array<IndexedEdge>): void {
  outSyms.push(toIndexedSymbol(sym))
  outEdges.push(...edgesFromSymbol(sym))
  for (const child of sym.children) walk(child, outSyms, outEdges)
}

export function parsedFileFromDocument(
  doc: DocumentSymbols,
  content: string,
  mtime?: number,
): ParsedFile {
  const symbols: Array<IndexedSymbol> = []
  const edges: Array<IndexedEdge> = []
  if (doc.headerSymbol) walk(doc.headerSymbol, symbols, edges)
  for (const def of doc.definitionSymbols) walk(def, symbols, edges)
  return {
    path: doc.uri,
    hash: contentHash(content),
    mtime: mtime ?? doc.lastModified,
    symbols,
    edges,
  }
}
