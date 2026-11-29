import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const markdown = file => /\.md$/i.test(file)

/** Read immutable blobs in one bounded batch; never run a candidate's Vite config. */
function sourceBlobs(root, entries) {
  const output = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: entries.map(entry => entry.object).join('\n') + '\n',
    timeout: 30000,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let offset = 0
  return entries.map(entry => {
    const end = output.indexOf(10, offset)
    const header = output.subarray(offset, end).toString('utf8')
    const match = /^([a-f0-9]{40}) blob (\d+)$/.exec(header)
    if (!match || match[1] !== entry.object) throw new Error('生产资源引用的 Git 对象不完整。')
    const start = end + 1
    offset = start + Number(match[2])
    if (offset >= output.length || output[offset] !== 10) throw new Error('生产资源引用的 Git 数据不完整。')
    const text = output.subarray(start, offset).toString('utf8')
    offset++
    return { file: entry.file, text }
  })
}

/** Return exact Markdown paths used by production resource syntax. Comments, ordinary
 * strings and type-only imports cannot turn development documentation into App input.
 * Unknown dynamic resource expressions remain conservative; syntax errors fail closed.
 */
export function referencedMarkdown(root, entries, isProduction) {
  const documents = entries.filter(entry => entry.file.startsWith('app/') && markdown(entry.file) &&
    !isProduction(entry.file)).map(entry => entry.file)
  const selected = new Set()
  if (!documents.length) return selected
  const ts = require('typescript')
  const all = () => documents.forEach(file => selected.add(file))
  const resolve = (file, value) => {
    if (/^(?:https?:|data:)/i.test(value)) return undefined
    if (value.startsWith('@/')) return 'app/src/' + value.slice(2)
    if (value.startsWith('/')) return 'app/' + value.slice(1)
    if (value.startsWith('.')) return path.posix.normalize(path.posix.join(path.posix.dirname(file), value))
    all()
    return undefined
  }
  const resource = (file, literal) => {
    let value
    try { value = decodeURIComponent(literal.split(/[?#]/)[0]) }
    catch {
      all()
      return
    }
    if (!markdown(value)) return
    const target = resolve(file, value)
    if (target && documents.includes(target)) selected.add(target)
  }
  const literal = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined
  const meta = node => ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword && node.name.text === 'meta'
  const glob = (file, node) => {
    const first = node.arguments[0]
    const values = first && (ts.isArrayLiteralExpression(first) ? first.elements.map(literal) : [literal(first)])
    if (!values?.length || values.some(value => value === undefined)) {
      all()
      return
    }
    // Non-default glob bases/options require their own evaluation; never guess them.
    const options = node.arguments[1]
    if (options && (!ts.isObjectLiteralExpression(options) || options.properties.some(property =>
      !ts.isPropertyAssignment(property) ||
      !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) || property.name.text === 'base'))) {
      all()
      return
    }
    const patterns = values.map(value => ({ negative: value.startsWith('!'),
      path: resolve(file, value.replace(/^!/, '')) }))
    if (patterns.some(pattern => !pattern.path)) return
    const matches = (document, pattern) => path.posix.matchesGlob(document, pattern) ||
      path.posix.matchesGlob(document.split('/').map(part => part.startsWith('.') ? '__' + part : part).join('/'), pattern)
    for (const document of documents)
      if (patterns.some(pattern => !pattern.negative && matches(document, pattern.path)) &&
          !patterns.some(pattern => pattern.negative && matches(document, pattern.path))) selected.add(document)
  }
  const script = (file, text, expression = false) => {
    // Vue interpolation/bindings are expressions, not statement bodies. Parentheses
    // preserve object literals and keep real imports/URLs visible to the same AST walk.
    const source = ts.createSourceFile(file, expression ? `(${text}\n)` : text, ts.ScriptTarget.Latest, true,
      /\.[jt]sx$/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    if (source.parseDiagnostics.length) {
      all()
      return
    }
    const walk = node => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
        const bindings = node.importClause?.namedBindings
        if (!(bindings && ts.isNamedImports(bindings) && bindings.elements.length &&
            bindings.elements.every(element => element.isTypeOnly) && !node.importClause.name))
          resource(file, node.moduleSpecifier.text)
      }
      if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier &&
          !(node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length &&
            node.exportClause.elements.every(element => element.isTypeOnly)))
        resource(file, node.moduleSpecifier.text)
      if (ts.isCallExpression(node)) {
        if (ts.isPropertyAccessExpression(node.expression) && meta(node.expression.expression) &&
            ['glob', 'globEager'].includes(node.expression.name.text)) glob(file, node)
        else if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const value = node.arguments[0] && literal(node.arguments[0])
          if (value === undefined) all()
          else resource(file, value)
        }
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' &&
          node.arguments?.[1] && ts.isPropertyAccessExpression(node.arguments[1]) &&
          meta(node.arguments[1].expression) && node.arguments[1].name.text === 'url') {
        const value = literal(node.arguments[0])
        if (value === undefined) all()
        else resource(file, value)
      }
      ts.forEachChild(node, walk)
    }
    walk(source)
  }
  const template = (file, text) => {
    const ast = require('@vue/compiler-dom').parse(text)
    const walk = node => {
      if (node.type === 5 && node.content?.content) script(file + '.ts', node.content.content, true)
      if (node.type === 1) {
        for (const property of node.props ?? []) {
          if (property.type === 6 && ['src', 'href', 'xlink:href'].includes(property.name) && property.value)
            resource(file, property.value.content)
          if (property.type === 7 && property.exp?.content) {
            const expression = property.exp.content
            if (property.name === 'bind' && property.arg?.isStatic &&
                ['src', 'href', 'xlink:href'].includes(property.arg.content)) {
              const source = ts.createSourceFile(file + '.ts', `(${expression})`, ts.ScriptTarget.Latest, true)
              const value = source.statements[0]?.expression
              const target = value && ts.isParenthesizedExpression(value) && literal(value.expression)
              if (typeof target === 'string') resource(file, target)
            }
            if (property.name === 'for') {
              // Reuse Vue's own split between iterable and binding parameters. A
              // variable named URL is not a load; actual calls (including defaults
              // in destructured parameters) still go through the shared AST walker.
              const loop = property.forParseResult
              if (!loop?.source?.content) all()
              else {
                script(file + '.ts', loop.source.content, true)
                const bindings = [loop.value, loop.key, loop.index].filter(Boolean)
                if (bindings.length)
                  script(file + '.ts', `(${bindings.map(binding => binding.content).join(',')}) => undefined`, true)
              }
            } else if (/\b(?:import|URL)\b/.test(expression))
              script(file + '.ts', expression, property.name !== 'on')
          }
        }
        if (node.tag === 'script') script(file + '.ts', node.children.map(child => child.content ?? '').join(''))
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(ast)
  }
  const sources = entries.filter(entry => isProduction(entry.file) &&
    /\.(?:[cm]?[jt]sx?|vue|html|swift|pbxproj)$/i.test(entry.file))
  if (!sources.length) return selected
  for (const { file, text } of sourceBlobs(root, sources)) {
    if (file.endsWith('.vue')) {
      const { descriptor, errors } = require('@vue/compiler-sfc').parse(text, { filename: file })
      if (errors.length) {
        all()
        continue
      }
      for (const block of [descriptor.script, descriptor.scriptSetup].filter(Boolean))
        script(file + (block.lang?.endsWith('x') ? '.tsx' : '.ts'), block.content)
      if (descriptor.template) template(file, descriptor.template.content)
    } else if (file.endsWith('.html')) template(file, text)
    else if (/\.(?:swift|pbxproj)$/.test(file)) {
      // Native resource roots are already shipping inputs. External Markdown references
      // in project/native syntax stay conservative, with comments excluded.
      const syntax = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
        part => part.startsWith('"') ? part : '')
      if (/\.md\b/i.test(syntax)) all()
    } else script(file, text)
  }
  return selected
}
