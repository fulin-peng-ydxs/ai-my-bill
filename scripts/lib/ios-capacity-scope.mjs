import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
export const capacityModules = ['scripts/lib/ios-scale-run.mjs', 'scripts/lib/ios-scenario-evidence.mjs',
  'scripts/lib/ios-simulator-performance.mjs']

/** Capacity page diagnostics are not called by the ordinary NativeTests route.
 * Keep the signature, imports and every other statement; unknown references or
 * module syntax disable the projection rather than hiding a shared side effect.
 */
export function nonCapacityProbeInput(root, raw) {
  try {
    const ts = require('typescript'), text = raw.toString('utf8')
    const source = ts.createSourceFile('iosReviewProbe.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    if (source.parseDiagnostics.length) return raw
    if (source.statements.some(node => !(ts.isImportDeclaration(node) || ts.isEmptyStatement(node) ||
        ts.isFunctionDeclaration(node) && node.body ||
        ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const &&
        node.declarationList.declarations.every(item => ts.isIdentifier(item.name) && item.initializer &&
          (ts.isArrowFunction(item.initializer) || ts.isFunctionExpression(item.initializer)))))) return raw
    const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'capacityPages')
    if (functions.length !== 1 || !functions[0].body) return raw
    const fn = functions[0], before = text.slice(0, fn.body.getStart(source)), after = text.slice(fn.body.end)
    const surrounding = text.slice(0, fn.getStart(source)) + after
    if (/\b(?:capacityPages|eval|Function|Reflect|MyBillNativeProbe)\b|\b(?:window|globalThis)\s*\[/.test(surrounding)) return raw
    // The bundle entry may only re-export this leaf. A namespace, alias consumer
    // or dynamic loader in the probe graph makes its reachability unknown.
    let visited = 0
    const isolated = directory => !fs.existsSync(directory) || fs.readdirSync(directory).every(name => {
      if (++visited > 256) return false
      const file = path.join(directory,name), stat = fs.lstatSync(file)
      if (fs.realpathSync(file) !== file || stat.isSymbolicLink()) return false
      if (stat.isDirectory()) return isolated(file)
      if (!name.endsWith('.ts') || file === path.join(root,'app/native-tests/iosReviewProbe.ts') || name === 'vite.config.ts') return true
      let consumer = fs.readFileSync(file,'utf8')
      const tree = ts.createSourceFile(file,consumer,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
      if (tree.parseDiagnostics.length) return false
      const forwarded = tree.statements.filter(node => ts.isExportDeclaration(node) && node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === './iosReviewProbe')
      if (forwarded.length) {
        if (file !== path.join(root,'app/native-tests/sqliteProbe.ts') || forwarded.length !== 1 ||
            !forwarded[0].exportClause || !ts.isNamedExports(forwarded[0].exportClause) ||
            forwarded[0].exportClause.elements.some(item => item.propertyName || item.isTypeOnly)) return false
        consumer = consumer.slice(0,forwarded[0].getStart(tree)) + consumer.slice(forwarded[0].end)
      }
      return !/\b(?:capacityPages|iosReviewProbe|MyBillNativeProbe|eval|Function|Reflect)\b|\b(?:window|globalThis)\s*\[|\bimport\s*(?:\*|\()/m.test(consumer)
    })
    if (!isolated(path.join(root,'app/native-tests')) || !isolated(path.join(root,'app/test-support'))) return raw
    // The exported probe can be invoked from Swift. Do not project if any ordinary
    // test starts consuming it, including an indirect selector stored as a string.
    const directory = path.join(root, 'app/ios/App/NativeTests')
    if (!fs.existsSync(directory)) return raw
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name), stat = fs.lstatSync(file)
      if (!stat.isFile() || fs.realpathSync(file) !== file) return raw
      const consumer = fs.readFileSync(file, 'utf8')
      if (/\bcapacityPages\b/.test(consumer) ||
          /\bMyBillNativeProbe\b/.test(consumer.replace(/\bMyBillNativeProbe\.[A-Za-z_]\w*/g, '')) ||
          /\bcallAsyncJavaScript\s*\(\s*[^"\s]/.test(consumer)) return raw
    }
    return Buffer.from(before + '{}' + after)
  } catch { return raw }
}

/** The execution route must positively isolate both lazy imports behind the Capacity scheme.
 * A shared/unknown import or weaker guard disables the projection rather than assuming isolation.
 */
export function capacityExecutionIsolated(root) {
  try {
    const ts = require('typescript'), file = path.join(root, 'scripts/ios-app.mjs')
    if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) return false
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    if (source.parseDiagnostics.length) return false
    const member = (node, key) => ts.isPropertyAccessExpression(node) && !node.questionDotToken &&
      ts.isIdentifier(node.expression) && node.expression.text === 'selected' && node.name.text === key
    const guards = [], imports = []
    const visit = node => {
      if (ts.isIfStatement(node) && !node.elseStatement && ts.isBinaryExpression(node.expression)) {
        const condition = node.expression, scheme = condition.left
        if (condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && member(condition.right, 'capacity') &&
          ts.isBinaryExpression(scheme) && scheme.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
          member(scheme.left, 'scheme') && ts.isStringLiteral(scheme.right) && scheme.right.text === 'Capacity' &&
          ts.isBlock(node.thenStatement) && ts.isReturnStatement(node.thenStatement.statements.at(-1))) guards.push(node)
      }
      if (ts.isImportDeclaration(node) && /ios-(?:scale-run|scenario-evidence|simulator-performance)/.test(node.moduleSpecifier.getText(source)))
        throw new Error('shared capacity import')
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0])) throw new Error('unknown lazy import')
        if (!['./lib/ios-scale-run.mjs', './lib/ios-scenario-evidence.mjs'].includes(node.arguments[0].text))
          throw new Error('unreviewed lazy dependency')
        imports.push(node)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return guards.length === 1 && imports.length === 2 && new Set(imports.map(node => node.arguments[0].text)).size === 2 && imports.every(node =>
      node.pos > guards[0].thenStatement.pos && node.end < guards[0].thenStatement.end)
  } catch {
    return false
  }
}

/** Non-capacity routes still load these modules through shared readers. Keep their module-load
 * surface and recursively bind new imports, while excluding function bodies never called by that route.
 * Unknown top-level effects bind the whole module; this does not alias any historical measurement.
 */
export function capacityModuleInput(root, file, boundFiles) {
  const ts = require('typescript'), rows = [], visited = new Set()
  const visit = (relative, project) => {
    if (visited.has(relative)) return
    if (visited.size >= 128) throw new Error('容量模块依赖超过范围上限。')
    visited.add(relative)
    const absolute = path.resolve(root, relative)
    if (!absolute.startsWith(root + path.sep)) throw new Error('容量模块依赖越出项目。')
    if (!fs.existsSync(absolute)) { rows.push([relative, 'missing']); return }
    if (fs.realpathSync(absolute) !== absolute || !fs.lstatSync(absolute).isFile()) throw new Error('容量模块依赖须为普通文件。')
    const text = fs.readFileSync(absolute, 'utf8')
    const source = ts.createSourceFile(relative, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    let passive = !source.parseDiagnostics.length, parts = []
    for (const node of source.statements) {
      if (ts.isFunctionDeclaration(node) && node.body) {
        parts.push(text.slice(node.getStart(source), node.body.pos) + '{}')
      } else if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const &&
        node.declarationList.declarations.every(d => ts.isIdentifier(d.name) && d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)))) {
        parts.push([node.modifiers?.map(m => m.getText(source)) ?? [],
          node.declarationList.declarations.map(d => ['const-function', d.name.text,
            d.initializer.parameters.map(p => p.getText(source))])])
      } else if (relative === 'scripts/lib/ios-simulator-performance.mjs' && ts.isVariableStatement(node) &&
        node.getText(source) === "const policyFile = new URL('../../config/ios-simulator-performance.json', import.meta.url)") {
        parts.push(node.getText(source))
      } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isEmptyStatement(node)) {
        parts.push(node.getText(source))
      } else passive = false
    }
    // Bind unfamiliar imports in full, including their transitive imports. A helper cannot become
    // an untracked module-load side effect just because the original capacity modules were passive.
    for (const node of source.statements) if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (!ts.isStringLiteral(node.moduleSpecifier)) { passive = false; continue }
      const specifier = node.moduleSpecifier.text
      if (specifier.startsWith('node:')) continue
      if (!specifier.startsWith('.')) { passive = false; continue }
      const target = path.relative(root, path.resolve(path.dirname(absolute), specifier))
      if (!boundFiles.has(target)) visit(target, capacityModules.includes(target))
    }
    rows.push([relative, fs.statSync(absolute).mode & 0o111, project && passive ? parts : text])
  }
  visit(file, true)
  return Buffer.from(JSON.stringify(rows))
}
