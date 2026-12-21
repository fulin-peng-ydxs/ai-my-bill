import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { verifyReleaseArchive } from './ios-release.mjs'
import { execFileSync } from 'node:child_process'
import { productionIdentity } from './ios-manual-acceptance.mjs'
import { swiftMethodRemainder } from './ios-swift-selection.mjs'
import { measurementInputs } from './ios-evidence-inputs.mjs'
import { generated } from './ios-cache.mjs'
import { dependencyUsage } from './ios-dependency-usage.mjs'
import { isolatedCurrentDelegation } from './ios-capacity-delegation.mjs'

export function validationProtocol(root) {
  const file = path.join(root, 'config/ios-ci.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).validationScope : undefined
}

export const appearanceInput = file => /^app\/src\/(?:platform\/appearance\.ts|stores\/theme\.ts)$/.test(file) ||
  /^app\/ios\/App\/App\/(?:LedgerAppearancePlugin\.swift|Assets\.xcassets\/AppIcon\.appiconset\/)/.test(file)

/** A test suffix is not a runtime boundary. Unknown usage retains the source. */
export function unusedTestSources(root, files, changes) {
  const tests = files.filter(file => /^app\/src\/.*\.spec\.ts$/.test(file))
  if (!root || !tests.length) return new Set()
  const usages = (changes ? ['before', 'after'] : ['after'])
    .map(side => dependencyUsage({ root, changes, side, fileScope: true }).files)
  return new Set(tests.filter(file => usages.every(used => used !== null && !used.has(file))))
}

export function appearanceTestChange(file, change) {
  if (file !== 'app/ios/App/NativeTests/NativeSqliteTests.swift' || !change?.before || !change?.after) return false
  const before = swiftMethodRemainder(change.before, 'testIosStatusBarTheme')
  return before !== undefined && before === swiftMethodRemainder(change.after, 'testIosStatusBarTheme')
}

export function checkScopeInputs(root, targets) {
  if (validationProtocol(root) !== 1) return undefined
  const values = new Map(), rows = []
  for (const target of targets) {
    const key = target.startsWith('app-test/') ? 'check/app-tests' : target
    const kind = /^check\/(?:app-tests|app-coverage)$/.test(key) ? 'app-tests'
      : /^check\/script-tests(?:-macos)?$/.test(key) ? 'scripts'
        : /^check\/(?:app-build|probe-build|resources\/source)$/.test(key) ? 'production' : undefined
    if (!kind) continue
    if (!values.has(kind)) values.set(kind, validationInput(root, kind))
    const value = /check\/(?:probe-build|resources\/source)$/.test(key)
      ? createHash('sha256').update(values.get(kind) + validationInput(root, 'native-driver')).digest('hex') : values.get(kind)
    rows.push([key, value])
  }
  return Object.fromEntries(rows)
}

export function scopedFailureMatches(root, failure, target, currentInput, scopes) {
  if (failure.scopeInputs === undefined) return failure.inputHash === currentInput
  if (!failure.scopeInputs || Array.isArray(failure.scopeInputs) || typeof failure.scopeInputs !== 'object' ||
      Object.values(failure.scopeInputs).some(value => !/^[a-f0-9]{64}$/.test(value)))
    throw new Error('失败登记的专项输入无效。')
  const key = target.startsWith('app-test/') ? 'check/app-tests' : target
  return failure.scopeInputs[key] === undefined ? failure.inputHash === currentInput
    : failure.scopeInputs[key] === scopes?.[key]
}

export function versionMetadataOnly(file, change) {
  if (!change?.before || !change?.after) return false
  if (['app/package.json', 'app/package-lock.json'].includes(file)) {
    const strip = text => {
      const value = JSON.parse(text)
      delete value.version
      if (value.packages?.['']) delete value.packages[''].version
      return JSON.stringify(value)
    }
    try { return strip(change.before) === strip(change.after) } catch { return false }
  }
  if (file === 'config/ios-release.json') {
    const strip = text => {
      const { version, build, preparation, ...rest } = JSON.parse(text)
      return JSON.stringify(rest)
    }
    try { return strip(change.before) === strip(change.after) } catch { return false }
  }
  if (file === 'app/ios/App/App.xcodeproj/project.pbxproj') {
    const strip = text => text.replace(/\b(?:MARKETING_VERSION|CURRENT_PROJECT_VERSION)\s*=\s*[^;]+;/g, '')
    return strip(change.before) === strip(change.after)
  }
  return false
}

/** Finite risk boundaries, not a source-equivalence engine. Unknown App changes
 * retain the existing domain checks. An untrusted PR flag cannot waive its base policy.
 */
export function refineValidationSuites(suites, files, changes, policy) {
  if (policy !== 1 || !changes) return suites
  // Swift UI tests cannot be bundled runtime modules. App .spec.ts and Vitest
  // paths still use the existing actual-use classifier, never a suffix waiver.
  const test = file => /^app\/ios\/App\/UITests\//.test(file)
  const benign = file => test(file) || appearanceTestChange(file, changes.get(file)) || appearanceInput(file) || versionMetadataOnly(file, changes.get(file)) ||
    /^(?:agent-works\/|README\.md$|AGENTS\.md$|DESIGN\.md$|scripts\/tests\/|scripts\/lib\/ios-(?:processes|process-scope|ci-[a-z-]+|local-delivery|local-gate|release-[a-z-]+)\.mjs$)/.test(file)
  return suites.filter(suite => {
    const reasons = (suite.reasons ?? []).filter(file => files.includes(file))
    if (!reasons.length) return true
    // Source/test edits do not certify a production DB change. Driver changes
    // keep their own lifecycle checks and tool regressions, not accounting suites.
    if (suite.kind === 'full' && suite.mode === 'ios-smoke' && reasons.every(benign)) return false
    if (suite.kind === 'scenario' && /^scale-/.test(suite.scenario) && reasons.every(benign)) return false
    if (suite.mode === 'ios-build' && reasons.every(test)) return false
    if (suite.check === 'app-engineering' && reasons.every(test)) return false
    return true
  })
}

/** Require the latest real delivery as the maintenance-release comparison point.
 * No caller-selected HEAD/base can turn a production change into an empty release.
 */
export function latestDeliveryBaseline(root, { verifyArchive = verifyReleaseArchive, identity = productionIdentity, completedPlan } = {}) {
  const directory = path.join(root, '.local/ios/deliveries')
  const rows = fs.readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(name => {
    const file = path.join(directory, name)
    if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('交付基线必须为普通原件。')
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!/^[a-f0-9]{40}$/.test(value.source?.commit ?? '') || !Number.isFinite(Date.parse(value.createdAt)) ||
        !Array.isArray(value.pr?.gates) ||
        !['CI common result', 'Local evidence result'].every(name => value.pr.gates.some(g => g.name === name && g.status === 'passed')))
      throw new Error('交付基线缺少已完成的验收或双门禁。')
    const artifact = path.resolve(root, value.artifact ?? '')
    if (!artifact.startsWith(path.join(root, '.local/ios/releases') + path.sep) || fs.realpathSync(artifact) !== artifact)
      throw new Error('交付基线制品路径越界。')
    const manifest = verifyArchive(artifact)
    if (manifest.artifactHash !== value.artifactHash || manifest.productionInput !== value.source.input ||
        identity(root, value.source.commit).input !== value.source.input)
      throw new Error('交付基线与制品不一致。')
    execFileSync('git', ['cat-file', '-e', value.source.commit + '^{commit}'], { cwd: root, timeout: 30000 })
    const proof = value.finalEvidence
    const verifiedFinal = proof?.productionInput === value.source.input && /^[a-f0-9]{64}$/.test(proof?.resultHash ?? '') &&
      (proof?.completeCandidate === true || proof?.scope === 'maintenance-release' && proof?.releaseReady === true)
    return { commit: value.source.commit, artifactHash: value.artifactHash, createdAt: value.createdAt,
      version: manifest.version, build: manifest.build, verifiedFinal, proof }
  })
  if (!rows.length) throw new Error('没有既有正式交付；首次交付使用显式 final 范围。')
  rows.sort((a, b) => b.build - a.build || Date.parse(b.createdAt) - Date.parse(a.createdAt))
  if (!rows[0].verifiedFinal) throw new Error('最新交付缺少完整验收关联，不能降级选择更旧基线。')
  let selected = rows[0]
  // Idempotent promotion may re-read the exact already-delivered plan. This is
  // a one-hop delivery reference, never a caller-selected older comparison base.
  if (completedPlan && selected.commit === completedPlan.source?.commit &&
      selected.proof?.scope === 'maintenance-release' && selected.proof.plan === completedPlan.id &&
      JSON.stringify(selected.proof.baseline) === JSON.stringify(completedPlan.deliveryBaseline)) {
    selected = rows.find(row => row.commit === completedPlan.deliveryBaseline?.commit &&
      row.artifactHash === completedPlan.deliveryBaseline?.artifactHash && row.verifiedFinal)
    if (!selected) throw new Error('已交付发布的原比较基线缺失。')
  }
  const { proof, ...baseline } = selected
  return baseline
}

// 历史清理在一次同步只读分析中同时核对局部用例和整套 CI。
// 仅共享同一仓库的全量生产输入，页面依赖范围仍由每个用例独立解析。
const analyses = []
export function withValidationAnalysis(root, read) {
  analyses.push({ root })
  try {
    const result = read()
    if (typeof result?.then === 'function') throw new Error('验证输入分析只支持同步读取。')
    return result
  } finally {
    analyses.pop()
  }
}

/** Exact, bounded input sets. Tool implementation is certified separately; a
 * change to success/ownership/readback semantics must bump validationScope.
 * We deliberately do not infer semantic equivalence between historical sources.
 */
export function validationInput(root, kind, definition = '', scope) {
  const analysis = analyses.at(-1)
  if (analysis && analysis.root === root && kind === 'production' && definition === '' && !scope)
    return analysis.production ??= computeValidationInput(root, kind, definition, scope)
  return computeValidationInput(root, kind, definition, scope)
}

function computeValidationInput(root, kind, definition, scope) {
  // Tool tests read App/Swift/SQL/config consumers too. Keep their existing
  // conservative source boundary; narrowing execution modules is separate.
  if (kind === 'scripts') return createHash('sha256')
    .update(JSON.stringify([1, kind, definition, measurementInputs(root)])).digest('hex')
  const driver = ['ui-driver', 'native-driver'].includes(kind)
  const delegation = driver && !isolatedCurrentDelegation(root) ? measurementInputs(root) : null
  const inputs = kind === 'app-tests' ? ['app/src', 'app/test-support', 'app/package.json', 'app/package-lock.json',
    'app/vitest.config.ts', 'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/lib/ios-app-test-checks.mjs', 'scripts/lib/ios-coverage.mjs']
    : kind === 'ui-driver' ? ['scripts/fixtures/dictionary-touch.py', 'scripts/fixtures/ios-ui-baseline.py',
        'scripts/lib/ios-ui-readback.mjs',
        ...(/^data-/.test(definition) ? ['scripts/fixtures/ios_data_management.py']
          : /^interaction-/.test(definition) ? ['scripts/fixtures/ios_interaction.py']
            : /^(?:\d+$|(?:personal|lifecycle|query|report)-|entry-cycle$|income-note)/.test(definition) ? []
              : ['scripts/fixtures/ios_data_management.py', 'scripts/fixtures/ios_interaction.py'])]
        : kind === 'native-driver' ? ['app/native-tests', 'app/test-support']
      : ['app/src', 'app/public', 'app/index.html', 'app/capacitor.config.ts', 'app/package.json', 'app/package-lock.json',
        'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json',
        'app/ios/App/App', 'app/ios/App/App.xcodeproj',
        'app/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved', 'config/ios-release.json']
  const rows = []
  let productionUsage
  const visit = relative => {
    if (generated(relative)) return
    const file = path.join(root, relative)
    if (!fs.existsSync(file)) return
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink()) throw new Error('验证输入拒绝符号链接：' + relative)
    if (stat.isDirectory()) {
      if (relative.endsWith('/App/public')) return // generated copy; source assets are above
      for (const name of fs.readdirSync(file).sort()) {
        if (['xcuserdata', 'project.xcworkspace', '__pycache__', '.DS_Store'].includes(name) || /\.py[co]$/.test(name)) continue
        visit(relative + '/' + name)
      }
    } else if (stat.isFile()) {
      if (kind !== 'app-tests' && /^app\/src\/.*\.spec\.ts$/.test(relative)) {
        if (scope) {
          if (!scope.files.has(relative)) return
        } else {
          productionUsage ??= dependencyUsage({ root, fileScope: true, onUnknown(error) {
            // Resource pressure must not mint a different identity for unchanged input.
            // Unsupported source still retains every file; incomplete analysis has no digest.
            if (error.code === 'IOS_DEPENDENCY_ANALYSIS_BUDGET') throw error
          } })
          if (productionUsage.files !== null && !productionUsage.files.has(relative)) return
        }
      }
      if (scope && relative.startsWith('app/src/') && !scope.files.has(relative)) {
        if (scope.globals.has(relative)) rows.push([relative, 'global',
          createHash('sha256').update(JSON.stringify(scope.globals.get(relative))).digest('hex')])
        return
      }
      rows.push([relative, createHash('sha256').update(fs.readFileSync(file)).digest('hex')])
    }
  }
  if (driver) inputs.push('scripts/lib/ios-local-measurement.mjs')
  inputs.forEach(visit)
  return createHash('sha256').update(JSON.stringify([1, kind, definition, rows, ...(driver ? [delegation] : [])])).digest('hex')
}
