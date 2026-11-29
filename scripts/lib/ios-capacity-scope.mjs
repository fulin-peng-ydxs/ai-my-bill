import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
export const capacityModules = ['scripts/lib/ios-scale-run.mjs', 'scripts/lib/ios-scenario-evidence.mjs',
  'scripts/lib/ios-simulator-performance.mjs']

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
