import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { selection } from './ios-debug.mjs'
import { assertNpmSources } from './ios-ci.mjs'
import { bootCiProducerInput, ciProducerInput } from './ios-execution-inputs.mjs'
import { swiftRoutingInput, swiftMethodRemainder } from './ios-swift-selection.mjs'
import { bootProgramInput } from './ios-boot-scope.mjs'
import { cliWithoutCheckMetadata, failureOnlyVerificationChange } from './ios-success-path-compat.mjs'
import { testOnlyDependencyChange } from './ios-dependency-inputs.mjs'
export { swiftCaseInput, caseMeasurement, caseMeasurements, suiteMeasurement } from './ios-execution-inputs.mjs'

const swiftPath = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const requireParser = createRequire(new URL('../../app/package.json', import.meta.url))
let parser

/** Called only after the trusted verifier has published pending for the exact PR identity. */
export function prepareTrustedParser(root, { run = execFileSync, environment = process.env } = {}) {
  assertNpmSources(JSON.parse(fs.readFileSync(path.join(root, 'app/package-lock.json'), 'utf8')))
  const env = { ...environment }
  delete env.GH_TOKEN
  delete env.GITHUB_TOKEN
  run('npm', ['--prefix', 'app', 'ci', '--ignore-scripts'], {
    cwd: root, env, encoding: 'utf8', timeout: 0, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
  })
}

function publicTypeContract(text) {
  parser ??= requireParser('typescript')
  const ts = parser, source = ts.createSourceFile('change.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  if (source.parseDiagnostics.length) return true
  let protectedType = false
  const visit = node => {
    // Includes separated `interface Props; export default Props` and `export = Props`.
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) protectedType = true
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : []
    if (modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DefaultKeyword) &&
        (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isClassDeclaration(node) ||
         ts.isModuleDeclaration(node) || modifiers.some(m => m.kind === ts.SyntaxKind.DeclareKeyword))) protectedType = true
    if (!protectedType) ts.forEachChild(node, visit)
  }
  visit(source)
  return protectedType
}

/** Pure TS erasure is safe for ordinary .ts; Vue macros can derive runtime props from types. */
export function runtimeEquivalent(file, before, after) {
  if (before === null || after === null || !file.endsWith('.ts') || file.endsWith('.d.ts')) return false
  // Exported type contracts may feed a Vue macro in another file. Erasure alone cannot prove those safe.
  try {
    if (publicTypeContract(before) || publicTypeContract(after)) return false
    return stripTypeScriptTypes(before, { mode: 'transform' }) === stripTypeScriptTypes(after, { mode: 'transform' })
  } catch { return false }
}

/** Refine path matches, never remove common checks; unavailable source falls back to all matches. */
export function relevantChange(suite, file, changes, root, dependencies, ciBootScope = 2) {
  if (suite.kind === 'environment' && file === 'scripts/lib/ios-app-full.sh') {
    const program = root && path.join(root, 'scripts/ios-app.mjs')
    const source = changes?.get('scripts/ios-app.mjs')?.after ??
      (program && fs.existsSync(program) && fs.readFileSync(program, 'utf8'))
    if (source && bootProgramInput(source) !== undefined) return false
  }
  const change = changes?.get(file)
  if (!change || change.before === null || change.after === null) return true
  if (dependencies?.get(file) ?? testOnlyDependencyChange(file, change.before, change.after, { root, changes })) return false
  if (suite.kind === 'environment' && file === 'scripts/ios-app.mjs') {
    const originalBefore = bootProgramInput(change.before), originalAfter = bootProgramInput(change.after)
    if (originalBefore !== undefined && originalAfter !== undefined && originalBefore === originalAfter) return false
    const before = bootProgramInput(cliWithoutCheckMetadata(change.before))
    const after = bootProgramInput(cliWithoutCheckMetadata(change.after))
    if (before !== undefined && after !== undefined) return before !== after
  }
  if (suite.kind === 'environment' && file === 'scripts/lib/ios-verification.mjs' &&
      failureOnlyVerificationChange(change.before, change.after)) return false
  if (runtimeEquivalent(file, change.before, change.after)) return false
  if (file === 'scripts/lib/ios-ci-run.mjs' && suite.kind === 'environment') {
    const project = ciBootScope === 2 ? bootCiProducerInput : ciProducerInput
    return project(change.before) !== project(change.after)
  }
  if (file === swiftPath) {
    if (suite.kind === 'full' && suite.mode === 'ios-smoke') return false
    if (suite.kind === 'ui') {
      // 可信基线可能早于 PR 新登记的用例；无法解析时保守保留，不能漏选或误拦合法新增。
      let cases
      try {
        cases = selection(suite.case ? '--case' : '--scenario', suite.case ?? suite.scenario, []).cases
      } catch {
        return true
      }
      // Shared keyboard readiness is executed by its existing reference suite;
      // it is not a change to every business case that uses that preparation.
      const businessCases = cases.filter(id => !id.endsWith('/test00DebugKeyboardReady'))
      if (!businessCases.length) return true
      const before = swiftMethodRemainder(change.before, 'test00DebugKeyboardReady')
      const after = swiftMethodRemainder(change.after, 'test00DebugKeyboardReady')
      // Report preparation can call the same readiness method transitively.
      // Neutralize only this named preparation for routing; measured inputs stay exact.
      const comparable = before !== undefined && after !== undefined
      return businessCases.some(id => swiftRoutingInput(comparable ? before : change.before, id.split('/').at(-1)) !==
        swiftRoutingInput(comparable ? after : change.after, id.split('/').at(-1)))
    }
  }
  return true
}

