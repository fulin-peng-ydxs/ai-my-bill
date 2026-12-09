import { createHash } from 'node:crypto'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** A finite routing exception: prove that only one existing method body changed.
 * Unknown declarations retain the full native suite; this never re-signs old results.
 */
export function swiftMethodRemainder(text, name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return undefined
  try {
    const masked = referenceSource(text)
    const matches = [...masked.matchAll(new RegExp('\\bfunc\\s+' + name + '\\s*\\([^{}]*?\\)\\s*(?:async\\s*)?(?:throws\\s*)?\\{', 'g'))]
    if (matches.length !== 1) return undefined
    const match = matches[0]
    let end = match.index + match[0].length, depth = 1
    while (end < masked.length && depth) {
      if (masked[end] === '{') depth++
      if (masked[end] === '}') depth--
      end++
    }
    return depth ? undefined : text.slice(0, match.index) + text.slice(end)
  } catch { return undefined }
}

/** Read Swift references without interpreting ordinary text as executable code.
 * Keep interpolation expressions; malformed/unsupported input must retain all matches.
 */
function referenceSource(text) {
  if (text.length > 1024 * 1024) throw new Error('Swift selection input exceeds its budget')
  const output = text.split('')
  let depth = 0
  const blank = (start, end) => {
    for (let i = start; i < end; i++) if (text[i] !== '\n') output[i] = ' '
  }
  const code = (start, interpolation = false) => {
    if (++depth > 64) throw new Error('Swift nesting exceeds its budget')
    const closing = [], pairs = { '(': ')', '[': ']', '{': '}' }
    let i = start
    for (; i < text.length;) {
      if (text.startsWith('//', i)) {
        const end = text.indexOf('\n', i)
        blank(i, end < 0 ? text.length : end); i = end < 0 ? text.length : end
      } else if (text.startsWith('/*', i)) {
        const begin = i
        let nested = 1
        i += 2
        while (i < text.length && nested) {
          if (text.startsWith('/*', i)) { nested++; i += 2 }
          else if (text.startsWith('*/', i)) { nested--; i += 2 }
          else i++
        }
        if (nested) throw new Error('Unterminated Swift comment')
        blank(begin, i)
      } else if (text[i] === '"' || text[i] === '#' && /^#+"/.test(text.slice(i, i + 128))) {
        const begin = i, hashes = text.slice(i).match(/^#*/)[0]
        i += hashes.length
        const quotes = text.startsWith('"""', i) ? '"""' : '"', closing = quotes + hashes
        blank(begin, i + quotes.length); i += quotes.length
        let closed = false
        while (i < text.length) {
          if (text.startsWith(closing, i)) {
            blank(i, i + closing.length); i += closing.length; closed = true; break
          }
          const escape = '\\' + hashes
          if (text.startsWith(escape, i)) {
            blank(i, i + escape.length); i += escape.length
            if (text[i] === '(') {
              // The expression is Swift code, including nested strings/interpolations.
              i = code(i + 1, true)
            } else if (i < text.length) { blank(i, i + 1); i++ }
          } else {
            if (quotes === '"' && text[i] === '\n') throw new Error('Unterminated Swift string')
            blank(i, i + 1); i++
          }
        }
        if (!closed) throw new Error('Unterminated Swift string')
      } else {
        if (interpolation && text[i] === ')' && !closing.length) { depth--; return i + 1 }
        if (pairs[text[i]]) closing.push(pairs[text[i]])
        else if (')]}'.includes(text[i]) && closing.pop() !== text[i])
          throw new Error('Unbalanced Swift expression')
        if (closing.length > 256) throw new Error('Swift expression exceeds its budget')
        i++
      }
    }
    depth--
    if (interpolation || closing.length) throw new Error('Unterminated Swift expression')
    return i
  }
  code(0)
  const source = output.join('')
  // Dynamic selectors and macros may resolve methods from text at runtime.
  // Regex literals are deliberately unsupported rather than mistaken for code/comments.
  if (/\b(?:Selector|NSSelectorFromString|NSClassFromString|performSelector|dlsym|unsafeBitCast|(?:objc|sel|class|method)_\w+)\b|\bmethod\s*\(\s*for\s*:|\bperform\s*\((?!\s*\[)/.test(source) ||
      /#(?:\/+|[A-Za-z_]\w*)/.test(source.replace(/#(?:selector|keyPath|available|unavailable|if|elseif|else|endif|filePath|fileID|line|column|function)\b/g, ' ')))
    throw new Error('Swift dynamic or unsupported syntax')
  for (const slash of source.matchAll(/\//g)) {
    const left = source.slice(Math.max(0, slash.index - 128), slash.index).trimEnd()
    // Only an unambiguous spaced division is recognized; regex/operator ambiguity
    // must not grant a narrower dependency set.
    if (!/\s/.test(source[slash.index - 1] ?? '') || !/\s/.test(source[slash.index + 1] ?? '') ||
        !/[\w)\]]$/.test(left) || /\b(?:return|throw|try|await)$/.test(left))
      throw new Error('Unsupported Swift slash expression')
  }
  return source
}

/** Discover XCTest methods with the same lexical safeguards as routing. Local
 * functions stay inside their enclosing method; unknown outer declarations reject narrowing.
 */
export function swiftTestMethods(text) {
  try {
    const source = referenceSource(text), names = new Set(), tests = []
    const re = /\b(?:(?:private|override|public|fileprivate|static|class)\s+)*func\s+(\w+)\s*\(([^{}]*?)\)\s*(?:async\s*)?(?:(?:throws|rethrows)(?:\s*\([^{}]*?\))?\s*)?(?:->[^{}]+)?\{/g
    let match, previous = 0, outside = ''
    while ((match = re.exec(source))) {
      if (names.has(match[1])) return undefined
      names.add(match[1])
      let depth = 1, end = re.lastIndex
      for (; end < source.length && depth; end++) {
        if (source[end] === '{') depth++
        if (source[end] === '}') depth--
      }
      if (depth) return undefined
      outside += source.slice(previous, match.index)
      previous = end
      if (match[1].startsWith('test') && !match[2].trim()) tests.push(match[1])
      re.lastIndex = end
    }
    if (/\bfunc\b/.test(outside + source.slice(previous))) return undefined
    return tests.length ? tests : undefined
  } catch { return undefined }
}

/** Routing only: immutable execution hashes and historical evidence keep their issuer.
 * Compare raw reachable bodies so assertions/literals still matter in selected code.
 */
const selectionCache = new Map()
function selectionGraph(text) {
  if (selectionCache.has(text)) return selectionCache.get(text)
  const graph = parseSelectionGraph(text)
  if (selectionCache.size >= 4) selectionCache.delete(selectionCache.keys().next().value)
  selectionCache.set(text, graph)
  return graph
}
function parseSelectionGraph(text) {
  const source = referenceSource(text), methods = new Map(), spans = []
  const re = /\b(?:(?:private|override|public|fileprivate|static|class)\s+)*func\s+(\w+)\s*\([^{}]*?\)\s*(?:async\s*)?(?:(?:throws|rethrows)(?:\s*\([^{}]*?\))?\s*)?(?:->[^{}]+)?\{/g
  let match
  while ((match = re.exec(source))) {
    let depth = 1, end = re.lastIndex
    for (; end < source.length && depth; end++) {
      if (source[end] === '{') depth++
      if (source[end] === '}') depth--
    }
    if (depth || methods.has(match[1])) throw new Error('Unknown Swift declaration')
    methods.set(match[1], { raw: text.slice(match.index, end), references: source.slice(match.index, end) })
    spans.push([match.index, end]); re.lastIndex = end
  }
  let outside = '', outsideReferences = '', previous = 0
  const outsideSections = []
  for (const [start, end] of spans) {
    outsideSections.push(text.slice(previous, start))
    outside += text.slice(previous, start); outsideReferences += source.slice(previous, start); previous = end
  }
  outsideSections.push(text.slice(previous))
  outside += text.slice(previous); outsideReferences += source.slice(previous)
  if (/\bfunc\b/.test(outsideReferences)) throw new Error('Missing or unsupported Swift method')
  return { methods, outside, outsideReferences, outsideSections }
}
function selectedInput(text, name, routing) {
  try {
    const { methods, outside, outsideReferences, outsideSections } = selectionGraph(text)
    if (!methods.has(name)) throw new Error('Missing Swift method')
    const reached = new Set()
    const visit = method => {
      if (reached.has(method) || !methods.has(method)) return
      reached.add(method)
      for (const reference of methods.get(method).references.matchAll(/\b(\w+)\b/g)) visit(reference[1])
    }
    for (const method of [name, 'setUp', 'tearDown', 'setUpWithError', 'tearDownWithError']) visit(method)
    for (const reference of outsideReferences.matchAll(/\b(\w+)\b/g)) visit(reference[1])
    if (routing && outsideSections.slice(1, -1).some(section => !section.trim() && !/[\r\n]/.test(section)))
      throw new Error('Unsupported Swift declaration separator')
    const declarations = routing ? outsideSections.filter(section => section.trim()) : outside
    return hash([declarations, [...reached].sort().map(method => [method, methods.get(method).raw])])
  } catch {
    return hash(text)
  }
}

/** Measured identities retain their original byte encoding, including separators. */
export function swiftSelectionInput(text, name) {
  return selectedInput(text, name, false)
}

/** Routing ignores only empty separators around method definitions. Class
 * declarations/literals and reachable method bodies still participate unchanged.
 */
export function swiftRoutingInput(text, name) {
  return selectedInput(text, name, true)
}
