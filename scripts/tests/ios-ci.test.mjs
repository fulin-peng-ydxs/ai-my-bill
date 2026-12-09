import { performance } from 'node:perf_hooks'
import { localGate } from '../lib/ios-local-gate.mjs'
import { automaticLocalGate, prepareLocalGate, rememberLocalResult, sealEvidence, verifyEnvelope, requiredLocalSuites, publishEnvelope, readEnvelope, noteParent, notesRef, pushSourceBranch, refreshPullRequest } from '../lib/ios-local-delivery.mjs'
import { manualRequirement, productionIdentity } from '../lib/ios-manual-acceptance.mjs'
import { archiveFiles } from '../lib/ios-release.mjs'
import { generateKeyPairSync, sign } from 'node:crypto'
import { installLocalHooks } from '../lib/ios-local-hooks.mjs'
import { coverageReport } from '../lib/ios-coverage.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import {
  createPlan,
  executionMatrix,
  digest,
  assertPlan,
  assertMeasuredPlan,
  registry,
  selectSuites,
  requiredMacosTests,
  changedPaths,
  changeContents,
  requiredLocalFromPolicies,
  remoteSuite
} from '../lib/ios-ci-plan.mjs'
import { resultsDirectory, executeGroup, reconcile, runCommand, assertFullRegistrationBinding, registerFullResult, assertRegisteredUiTarget,
  aggregateSuiteReference, assembleFinalResult, validateSuiteEvidence, prepareDependencies, archiveGroup } from '../lib/ios-ci-run.mjs'
import { suiteGroupFile } from '../lib/ios-ci-run.mjs'
import { requestedScope, requireJobs, assertNpmSources } from '../lib/ios-ci.mjs'
import { audit, auditDependencies, swiftLock } from '../lib/ios-audit.mjs'
import { assertScriptReport, assertModePhases, requiredModePhases } from '../lib/ios-test-reports.mjs'
import { checkDefinition, scriptTestFiles } from '../lib/ios-checks.mjs'
import { requireEvidence, inputHash, controlInputs } from '../lib/ios-verification.mjs'
import { processCleanup, finishCleanup, descendantGroups, spawnManaged } from '../lib/ios-processes.mjs'
import { commandScope } from '../lib/ios-process-scope.mjs'
import { resolveSimctl } from '../lib/ios-simctl.mjs'
import { assertBootStatus } from '../lib/ios-boot-proof.mjs'
import { selection, hashPaths } from '../lib/ios-debug.mjs'
import { measurementHost } from '../lib/ios-evidence-inputs.mjs'
import { documentReferences, markdownAnchors, documentChecks, documentCases, assertDocumentCases, assertDesignReport } from '../lib/ios-document-checks.mjs'
import { verifyReadiness } from '../lib/ios-push-readiness.mjs'
import { appTestReports, assertAppTestReports } from '../lib/ios-app-test-checks.mjs'
import { selectedToolModules, toolModules, assertModuleReports, moduleTestFiles } from '../lib/ios-tool-modules.mjs'
import { selectedCheckAttempt, selectedCheckFailures } from '../lib/ios-selected-checks.mjs'
import { assertCommonFailureBarrier } from '../lib/ios-common-checks.mjs'
import { measurementInputs } from '../lib/ios-evidence-inputs.mjs'
import { suitePlanMeasurement } from '../lib/ios-ci-plan.mjs'
import { refineValidationSuites, validationInput, latestDeliveryBaseline } from '../lib/ios-validation-policy.mjs'
import { checkScopeInputs } from '../lib/ios-validation-policy.mjs'
import { maintenanceCommonRepairs } from '../lib/ios-release-final.mjs'
import { readState } from '../lib/ios-verification.mjs'

const repository = new URL('../../', import.meta.url).pathname
const errorLeaves = error => error instanceof AggregateError ? error.errors.flatMap(errorLeaves) : [error]

test('维护约束：普通 App 单测复用既有入口，不要求新增套件或设备验证', t => {
  const p = fixture(t), file = 'app/src/domain/new-feature.spec.ts'
  p.write('app/package.json', { scripts: { build: 'vite build' } })
  p.write('app/index.html', '<script type="module" src="/src/main.ts"></script>')
  p.write('app/src/main.ts', 'export const main=1')
  p.write(file, 'export const example=1')
  const changes = new Map([[file, { before: null, after: 'export const example=1' }]])
  const selected = selectSuites(registry(p.root), 'change', [file], { execution: 'local', changes, root: p.root })
  assert.ok(selected.some(suite => suite.name === 'app-tests'))
  assert.deepEqual(selected.filter(suite => !remoteSuite(suite)).map(suite => suite.name), [])
  assert.ok(!selected.some(suite => ['app-common', 'touch', 'scale-10000', 'scale-100000'].includes(suite.name)))
})

test('维护约束：同一外观改动按动作选测，日常开发和 PR、维护归档不隐式升级 final', () => {
  const policy = registry(repository), file = 'app/src/platform/appearance.ts'
  const before = fs.readFileSync(path.join(repository, file), 'utf8')
  const changes = new Map([[file, { before, after: before + '\n// controlled appearance change\n' }]])
  for (const [profile, execution] of [['change', 'local'], ['pull-request', 'remote'], ['release', 'local']]) {
    const suites = selectSuites(policy, profile, [file], { execution, changes, root: repository })
    const names = suites.map(suite => suite.name)
    for (const excluded of ['touch', 'native-sqlite', 'scale-10000', 'scale-100000'])
      assert.ok(!names.includes(excluded), profile + ': ' + excluded)
    if (execution === 'local') assert.ok(names.includes('native-appearance') && names.includes('ui-ios-interaction'))
    else assert.ok(suites.every(remoteSuite))
  }
  const full = selectSuites(policy, 'final').map(suite => suite.name)
  for (const required of ['touch', 'native-sqlite', 'scale-10000', 'scale-100000'])
    assert.ok(full.includes(required), '显式 final 保留固定完整范围：' + required)
})

test('维护发布工程负面范围：App 工程失败只登记实际阶段，不虚构工具整组失败', async t => {
  const previous = process.env.GITHUB_ACTIONS
  try {
    for (const remote of [false, true]) {
      process.env.GITHUB_ACTIONS = String(remote)
      const p = hashableFixture(t), { directory } = prepare(p, 'app-engineering', 'engineeringnegative')
      await assert.rejects(executeGroup(p.root, directory, 'linux', { command: async () => {
        throw new Error('controlled App build failure')
      } }), /controlled App build failure/)
      const failures = selectedCheckFailures(p.root)
      assert.equal(failures.length, remote ? 0 : 1, '远端不伪造本地登记，本地保留实际失败')
      if (!remote) assert.deepEqual(failures[0].required, ['check/app-build', 'check/probe-build', 'check/app-tests',
        'check/app-coverage', 'check/resources/source'])
    }
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = previous
  }
})

test('维护发布模块修复：真实登记与原计划的不同摘要编码不误拦，其他模块和新失败不能混用', t => {
  const p = hashableFixture(t), r = registry(repository), module = 'resources'
  for (const file of moduleTestFiles(repository, r, module)) p.write(file, '// controlled source inventory')
  const { plan, directory } = prepare(p, 'tools-resources', 'modulerepair'), suite = plan.suites[0]
  const relative = path.relative(p.root, directory), dest = path.join(directory, suite.name)
  fs.mkdirSync(dest)
  const input = inputHash(p.root), time = Date.now() - 1000, required = ['check/script-tests'], state = readState(p.root)
  state.localFailures.module = { inputHash: input, required, completedAt: time, suiteName: suite.name,
    scopeInputs: checkScopeInputs(p.root, required) }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const files = moduleTestFiles(p.root, registry(p.root), module)
  const log = 'ok 1 - controlled module\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  const startedAt = time + 10
  p.write(relative + '/' + suite.name + '/module.log', log)
  p.write(relative + '/' + suite.name + '/tools.tap', log)
  p.write(relative + '/' + suite.name + '/module.json', { schema: 1, module, files,
    args: ['--test', '--test-reporter=tap', ...files], platform: process.platform, exit: 0,
    startedAt: startedAt + 1, completedAt: startedAt + 2, logHash: digest(log) })
  selectedCheckAttempt(p.root, dest, required, input)('passed')
  const completedAt = Date.now()
  p.write(relative + '/' + suite.name + '/receipt.json', { schema: 1, plan: plan.id, source: plan.source,
    suite: suite.name, definition: digest(suite), node: process.version, platform: process.platform,
    measurementHost: measurementHost(), startedAt, completedAt, status: 'passed', exit: 0,
    reports: ['module.log', 'module.json', 'tools.tap'].map(file => ({ path: file,
      hash: digest(fs.readFileSync(path.join(dest, file))), role: 'command' })) })
  p.write(relative + '/group-linux.json', { plan: plan.id, status: 'passed', startedAt, completedAt })
  assert.notEqual(input, plan.measurementInput, '两种输入编码有不同职责，不能直接比较')
  assert.equal(maintenanceCommonRepairs(p.root)[0].target, 'check/script-tests')
  state.localFailures.module.suiteName = 'tools-cache'
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
  state.localFailures.module.suiteName = suite.name
  state.localFailures.module.completedAt = completedAt
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
})

test('有限验证策略：外观与版本元数据不扩成数据库或容量，真实数据和未知原生变化保守保留', () => {
  const policy = registry(repository)
  const appearance = 'app/src/platform/appearance.ts'
  const project = 'app/ios/App/App.xcodeproj/project.pbxproj'
  const lock = 'app/package-lock.json'
  const icon = 'app/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'
  const changes = new Map([
    [appearance, { before: 'export const theme=1', after: 'export const theme=2' }],
    [project, { before: 'CURRENT_PROJECT_VERSION = 5; MARKETING_VERSION = 0.2.1;', after: 'CURRENT_PROJECT_VERSION = 6; MARKETING_VERSION = 0.2.2;' }],
    [lock, { before: JSON.stringify({ version: '0.2.1', packages: { '': { version: '0.2.1' } } }),
      after: JSON.stringify({ version: '0.2.2', packages: { '': { version: '0.2.2' } } }) }]
  ])
  const files = [...changes.keys(), icon]
  const selected = selectSuites(policy, 'release', files, { execution: 'local', changes, root: repository })
  const names = selected.map(suite => suite.name)
  assert.ok(names.includes('native-appearance') && names.includes('ui-ios-interaction'))
  assert.ok(names.includes('app-engineering'))
  for (const name of ['native-sqlite', 'touch', 'scale-10000', 'scale-100000', 'native-build'])
    assert.ok(!names.includes(name), name)
  assert.ok(names.includes('dependency-audit') && names.includes('secrets-history'))
  const native = { name: 'native-sqlite', kind: 'full', mode: 'ios-smoke', reasons: files }
  assert.equal(refineValidationSuites([native], files, changes, undefined).length, 1, '旧策略不可被 head 策略悄悄降级')
  for (const unknown of ['app/src/data/migrations/0010_new.sql', 'app/ios/App/App/Unknown.swift']) {
    const mixed = [...files, unknown]
    assert.equal(refineValidationSuites([{ ...native, reasons: mixed }], mixed, changes, 1).length, 1, unknown)
  }
  const changedDependency = structuredClone(changes)
  changedDependency.set(lock, { before: '{"packages":{}}', after: '{"packages":{"node_modules/runtime":{"version":"2"}}}' })
  assert.equal(refineValidationSuites([native], files, changedDependency, 1).length, 1)
  assert.ok(selectSuites(policy, 'final').some(suite => suite.name === 'touch'), '显式集中验收不缩小')
})

test('有限验证输入：文档和工具不污染 App 用例，生产、共享 helper 和测试定义变化仍失效', t => {
  const p = fixture(t)
  p.write('app/package.json', { scripts: { build: 'vite build' } })
  p.write('app/index.html', '<script type="module" src="/src/sample.ts"></script>')
  p.write('app/src/sample.ts', 'export const value=1')
  const first = validationInput(p.root, 'production')
  p.write('README.md', 'new docs')
  p.write('scripts/lib/ios-ci-run.mjs', 'new tooling')
  assert.equal(validationInput(p.root, 'production'), first)
  const script = validationInput(p.root, 'scripts')
  p.write('scripts/lib/ios-ci-run.mjs', 'changed tooling')
  assert.notEqual(validationInput(p.root, 'scripts'), script)
  p.write('app/src/sample.spec.ts', 'new unit case')
  assert.equal(validationInput(p.root, 'production'), first)
  const tests = validationInput(p.root, 'app-tests')
  p.write('app/src/sample.spec.ts', 'changed unit case')
  assert.notEqual(validationInput(p.root, 'app-tests'), tests)
  p.write('app/src/sample.ts', 'export const value=2')
  assert.notEqual(validationInput(p.root, 'production'), first)
  const current = validationInput(p.root, 'production')
  p.write('app/ios/App/App/public/index.html', 'generated')
  p.write('app/ios/App/App/capacitor.config.json', '{"generated":true}')
  p.write('app/ios/App/App/config.xml', '<generated/>')
  assert.equal(validationInput(p.root, 'production'), current)
  const engineering = suitePlanMeasurement(p.root, registry(p.root).suites['app-engineering'])
  const sdk = suitePlanMeasurement(p.root, registry(p.root).suites['native-build'])
  p.write('app/native-tests/probe.ts', 'changed probe build source')
  assert.notEqual(suitePlanMeasurement(p.root, registry(p.root).suites['app-engineering']), engineering)
  assert.notEqual(suitePlanMeasurement(p.root, registry(p.root).suites['native-build']), sdk,
    'SDK 工程套件包含工具/探针检查，不冒充单阶段编译证明')
  fs.symlinkSync(path.join(p.root, 'README.md'), path.join(p.root, 'app/src/unknown.ts'))
  assert.throws(() => validationInput(p.root, 'production'), /符号链接/)
})

test('生产测试名源码：实际导入与未知加载保留输入和容量，确证测试独占才排除', t => {
  const p = fixture(t), file = 'app/src/data/reports/runtime.spec.ts'
  p.write('app/package.json', { scripts: { build: 'vite build' } })
  p.write('app/index.html', '<script type="module" src="/src/main.ts"></script>')
  p.write('app/src/main.ts', 'import {value} from "./data/reports/runtime.spec"; console.log(value)')
  p.write(file, 'export const value=1')
  const before = validationInput(p.root, 'production')
  p.write(file, 'export const value=2')
  assert.notEqual(validationInput(p.root, 'production'), before)
  const select = (prior, after) => selectSuites(registry(p.root), 'release', [file], {
    root: p.root, execution: 'local', changes: new Map([[file, { before: prior, after }]])
  }).map(suite => suite.name)
  assert.ok(select('export const value=1', 'export const value=2').includes('scale-10000'))
  p.write('app/src/main.ts', 'export const main=1')
  const isolated = validationInput(p.root, 'production')
  p.write(file, 'export const value=3')
  assert.equal(validationInput(p.root, 'production'), isolated)
  assert.ok(!select('export const value=2', 'export const value=3').includes('scale-10000'))
  p.write('app/src/main.ts', 'import(variable)')
  const unknown = validationInput(p.root, 'production')
  p.write(file, 'export const value=4')
  assert.notEqual(validationInput(p.root, 'production'), unknown)
  assert.ok(select('export const value=3', 'export const value=4').includes('scale-10000'))
})

test('维护发布基线：只取最新实际交付，拒绝最新缺验收、伪造来源和调用者自选范围', t => {
  const p = fixture(t), commit = p.git('rev-parse', 'HEAD')
  const artifact = '.local/ios/releases/fixture'
  fs.mkdirSync(path.join(p.root, artifact), { recursive: true })
  const manifest = { version: '0.2.1', build: 5, artifactHash: 'a'.repeat(64), productionInput: 'b'.repeat(64) }
  const delivery = { artifact, artifactHash: manifest.artifactHash, createdAt: new Date(Date.now() - 1000).toISOString(),
    source: { commit, input: manifest.productionInput },
    finalEvidence: { completeCandidate: true, productionInput: manifest.productionInput, resultHash: 'c'.repeat(64) },
    pr: { gates: ['CI common result', 'Local evidence result'].map(name => ({ name, status: 'passed' })) } }
  const name = '.local/ios/deliveries/11111111-1111-4111-8111-111111111111.json'
  p.write(name, delivery)
  const options = { verifyArchive: () => manifest, identity: () => ({ input: manifest.productionInput }) }
  assert.equal(latestDeliveryBaseline(p.root, options).commit, commit)
  p.write(name, { ...delivery, finalEvidence: undefined })
  assert.throws(() => latestDeliveryBaseline(p.root, options), /最新交付/)
  p.write(name, delivery)
  assert.throws(() => latestDeliveryBaseline(p.root, { ...options, identity: () => ({ input: 'c'.repeat(64) }) }), /制品不一致/)
  assert.throws(() => createPlan(p.root, 'release', { execution: 'remote' }), /远端仅运行常规/)
  const prior = latestDeliveryBaseline(p.root, options)
  const newerArtifact = '.local/ios/releases/fixture6'
  fs.mkdirSync(path.join(p.root, newerArtifact), { recursive: true })
  const newer = { ...manifest, version: '0.2.2', build: 6, artifactHash: 'd'.repeat(64) }
  const plan = { id: 'e'.repeat(64), source: { commit }, deliveryBaseline: prior }
  const retryOptions = { ...options, verifyArchive: file => file.endsWith('/fixture6') ? newer : manifest }
  p.write('.local/ios/deliveries/22222222-2222-4222-8222-222222222222.json', {
    ...delivery, artifact: newerArtifact, artifactHash: newer.artifactHash, createdAt: new Date().toISOString(),
    finalEvidence: { scope: 'maintenance-release', releaseReady: true, productionInput: newer.productionInput,
      resultHash: 'f'.repeat(64), plan: plan.id, baseline: prior }
  })
  assert.equal(latestDeliveryBaseline(p.root, retryOptions).build, 6)
  assert.equal(latestDeliveryBaseline(p.root, { ...retryOptions, completedPlan: plan }).build, 5)
  assert.equal(latestDeliveryBaseline(p.root, { ...retryOptions, completedPlan: { ...plan, id: 'wrong' } }).build, 6)
})

test('维护发布容量：真实数据和原生文件风险补一万，版本元数据、单测及外观不扩容', () => {
  const policy = registry(repository)
  const select = (file, before, after) => selectSuites(policy, 'release', [file], {
    root: repository, execution: 'local', changes: new Map([[file, { before, after }]])
  }).map(suite => suite.name)
  for (const file of ['app/src/data/reports/reportQueryService.ts', 'app/src/infrastructure/database/nativeAdapter.ts',
    'app/ios/App/App/LedgerDataFiles.swift']) {
    const before = fs.readFileSync(path.join(repository, file), 'utf8')
    const names = select(file, before, before + '\n// actual implementation review\n')
    assert.ok(names.includes('scale-10000'), file)
    assert.ok(!names.includes('scale-100000') && !names.includes('touch'))
  }
  for (const file of ['app/src/platform/appearance.ts', 'app/src/data/reports/dimensionReports.spec.ts']) {
    const before = fs.readFileSync(path.join(repository, file), 'utf8')
    assert.ok(!select(file, before, before + '\n// change\n').includes('scale-10000'), file)
  }
  assert.ok(!select('app/package.json', '{"version":"0.2.1"}', '{"version":"0.2.2"}').includes('scale-10000'))
  assert.ok(select('app/package.json', '{"dependencies":{"runtime":"1"}}', '{"dependencies":{"runtime":"2"}}').includes('scale-10000'))
})

test('维护发布真实规划：常规责任交给 PR 双门禁，不在本机重复执行；发布安全检查仍保留', t => {
  const p = fixture(t), source = productionIdentity(p.root), artifact = '.local/ios/releases/baseline'
  const directory = path.join(p.root, artifact)
  p.write(artifact + '/App.app/main', 'controlled archive bytes')
  const artifactHash = hashPaths(path.join(directory, 'App.app'), ['.'])
  const profileExpiresAt = new Date(Date.now() + 86400000).toISOString()
  p.write(artifact + '/candidate.json', { source, version: '0.2.1', buildVersion: '5', appId: 'com.mybill.offline', artifactHash })
  p.write(artifact + '/signature.json', { source, artifactHash, status: 'passed', profileExpiresAt })
  p.write(artifact + '/release.json', { schema: 1, artifactId: 'controlled', finalDelivery: false, source,
    productionInput: source.input, version: '0.2.1', build: 5, artifactHash, bundleId: 'com.mybill.offline',
    signing: 'personal', profileExpiresAt, files: archiveFiles(directory) })
  p.write('.local/ios/deliveries/33333333-3333-4333-8333-333333333333.json', {
    source, artifact, artifactHash, createdAt: new Date().toISOString(),
    finalEvidence: { completeCandidate: true, productionInput: source.input, resultHash: 'e'.repeat(64) },
    pr: { gates: ['CI common result', 'Local evidence result'].map(name => ({ name, status: 'passed' })) }
  })
  p.write('README.md', 'documentation-only maintenance change')
  const plan = createPlan(p.root, 'release')
  assert.equal(plan.commonViaPr, true)
  assert.ok(plan.remoteCommon.some(suite => suite.name === 'documents'))
  assert.ok(!plan.suites.some(suite => ['scripts', 'app-common', 'app-engineering', 'documents'].includes(suite.name)))
  assert.deepEqual(plan.suites.map(suite => suite.name).sort(), ['dependency-audit', 'secrets-history'])
  assert.deepEqual(assertPlan(p.root, plan), plan)
})

test('原生单例编排：受管设备保持到用例结束，失败只关闭本轮会话，不提前关闭或冒充 UI', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  t.after(() => Object.defineProperty(process, 'platform', descriptor))
  const p = fixture(t), { directory } = prepare(p, 'native-appearance')
  const events = [], session = path.join(p.root, '.local/ios/tmp/ai-agent/ios-debug-native')
  await assert.rejects(executeGroup(p.root, directory, 'macos', { command: async (_root, _program, args) => {
    events.push(args)
    if (args.includes('create')) return 'SESSION=' + session + '\n'
    if (args.includes('run')) throw new Error('controlled native case stop')
    return ''
  } }), /controlled native case stop/)
  assert.deepEqual(events[0].slice(-2), ['--after-boot', 'suspend'])
  assert.ok(events[1].includes('NativeTests/NativeSqliteTests/testIosStatusBarTheme'))
  assert.equal(events.filter(args => args.includes('close')).length, 1)
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'group-macos.json'))).status, 'failed')
})

test('模块选测：App 工程与工具分离，CLI/SQL/配置消费者保留，未知与共享核心仍整组', () => {
  const r = registry(repository)
  const select = (file, policy = r, after) => {
    const before = fs.readFileSync(path.join(repository, file), 'utf8')
    const changes = new Map([[file, { before, after: after ?? before + '\n// audit change\n' }]])
    return selectSuites(policy, 'pull-request', [file], { root: repository, changes }).map(s => s.name)
  }
  for (const file of ['scripts/ios-storage-policy.mjs', 'scripts/verify-ios-resources.mjs', 'scripts/tests/ios-resources.test.mjs']) {
    assert.ok(select(file).includes('tools-resources'), file)
    assert.ok(!select(file).includes('scripts'), file)
  }
  const app = select('app/src/domain/money.ts')
  assert.ok(app.includes('app-engineering') && app.includes('tools-planning') && app.includes('tools-evidence'))
  assert.ok(!app.includes('app-common') && !app.includes('scripts') && !app.includes('tools-release') && !app.includes('tools-artifacts'))
  const sql = 'app/src/data/migrations/0001_initial.sql'
  const migration = select(sql)
  assert.ok(migration.includes('app-engineering') && migration.includes('tools-processes') && migration.includes('tools-scenarios') && migration.includes('tools-artifacts'))
  assert.ok(migration.includes('tools-release'), '迁移 SQL 也是发布冻结夹具的真实输入')
  for (const file of ['app/src/components/BottomNavigation.vue', 'app/src/components/DictionaryFilterPicker.vue', 'app/src/components/ComboboxField.vue']) {
    const selected = select(file, r, fs.readFileSync(path.join(repository, file), 'utf8') + '\n<!-- audit -->\n')
    assert.ok(selected.includes('tools-processes') && !selected.includes('scripts'), file)
  }
  for (const [file, expected] of [['scripts/ios-app.mjs', ['planning', 'release']],
    ['scripts/ios-release.mjs', ['artifacts', 'evidence']], ['scripts/fixtures/ios_interaction.py', ['evidence']]]) {
    const change = new Map([[file, { before: fs.readFileSync(path.join(repository, file), 'utf8'), after: fs.readFileSync(path.join(repository, file), 'utf8') }]])
    const selected = selectedToolModules(repository, r, [file], change, { triggered: true })
    for (const module of expected) assert.ok(selected.full || selected.modules.includes(module), file + '/' + module)
  }
  assert.ok(select('scripts/lib/ios-app-full.sh').includes('tools-scenarios'))
  assert.ok(select('config/ios-artifacts.json').includes('tools-artifacts'))
  const baseline = 'config/ios-release-baseline.json', pinned = 'app/src/domain/money.ts'
  const policy = fs.readFileSync(path.join(repository, baseline), 'utf8'), beforePolicy = JSON.parse(policy)
  beforePolicy.files[pinned] = 'test-pin'
  const text = fs.readFileSync(path.join(repository, pinned), 'utf8')
  const pinnedChanges = new Map([[pinned, { before: text, after: text + '\n// changed\n' }],
    [baseline, { before: JSON.stringify(beforePolicy), after: policy }]])
  const priorPin = selectedToolModules(repository, r, [pinned], pinnedChanges, { triggered: true })
  assert.equal(priorPin.full, false)
  assert.ok(priorPin.modules.includes('release'), '删除冻结项仍保留旧侧消费者')
  pinnedChanges.set(baseline, { before: policy, after: '{ invalid policy' })
  assert.ok(selectedToolModules(repository, r, [pinned], pinnedChanges, { triggered: true }).full)
  for (const file of ['scripts/lib/ios-ci-plan.mjs', 'scripts/lib/ios-test-reports.mjs', 'scripts/lib/ios-tool-modules.mjs', 'config/ios-ci.json'])
    assert.ok(select(file).includes('scripts'), file)
  const legacy = { ...r, ciCheckScope: 2 }
  assert.ok(select('app/src/domain/money.ts', legacy).includes('app-common'))
  assert.ok(select('scripts/ios-storage-policy.mjs', legacy).includes('scripts'))
  for (const profile of ['common', 'app', 'final']) assert.ok(selectSuites(r, profile).some(s => s.mode === 'common'))
  assert.ok(selectSuites(r, 'scripts').some(s => s.check === 'script-tests'))
  const lowered = structuredClone(r)
  lowered.profiles.common = lowered.profiles.common.map(name => name === 'app-common' ? 'app-engineering' : name)
  assert.throws(() => registry(repository, lowered), /common\/common/)
  const duplicate = structuredClone(r)
  duplicate.toolModules.resources.tests.push(duplicate.toolModules.dependencies.tests[0])
  assert.throws(() => toolModules(duplicate), /重复/)
})

test('模块兜底：新文件、删除、缺源、陌生路径和语法不明保留整组，工具不能取消原生兜底', () => {
  const r = registry(repository)
  for (const file of ['scripts/tests/ios-new.test.mjs', 'scripts/new-tool.mjs', 'app/src/new-runtime.bin']) {
    const changes = new Map([[file, { before: null, after: 'export {}' }]])
    assert.ok(selectedToolModules(repository, r, [file], changes, { triggered: true }).full)
  }
  const file = 'scripts/ios-storage-policy.mjs', before = fs.readFileSync(path.join(repository, file), 'utf8')
  for (const change of [{ before, after: null }, { before, after: 'invalid source {' },
    { before, after: before + '\nconst unknown="./unknown-loader.mjs"; import(unknown)\n' },
    { before, after: before + '\nimport "../../unknown-source.mjs"\n' },
    { before, after: before + '\neval("import(dynamicPath)")\n' },
    { before, after: before + '\nimport.meta.glob("./*.mjs")\n' }])
    assert.ok(selectedToolModules(repository, r, [file], new Map([[file, change]]), { triggered: true }).full)
  assert.ok(selectedToolModules(repository, r, [file], undefined, { triggered: true }).full)
  const modified = structuredClone(r), source = 'app/src/unknown-runtime.ts'
  modified.rules.push({ paths: [source], suites: ['tools-resources'] })
  const changes = new Map([[source, { before: 'export const a=1', after: 'export const a=2' }]])
  const local = selectSuites(modified, 'change', [source], { root: repository, changes, execution: 'local' })
  assert.ok(local.some(s => s.name === 'native-sqlite'))
  const base = structuredClone(r); base.ciCheckScope = 2
  base.rules.push({ paths: [source], suites: ['native-sqlite'] })
  assert.ok(requiredLocalFromPolicies(base, modified, [source], changes, repository).some(s => s.name === 'native-sqlite'))
  assert.equal(suitePlanMeasurement(repository, r.suites.scripts), validationInput(repository, 'scripts', 'script-tests'))
  assert.equal(suitePlanMeasurement(repository, r.suites['tools-resources']), validationInput(repository, 'scripts', 'resources'))
  assert.equal(suitePlanMeasurement(repository, r.suites['app-engineering']),
    digest([validationInput(repository, 'app-tests'), validationInput(repository, 'production'), validationInput(repository, 'native-driver')]))
})

test('模块差异输入：SQL 与 Python 使用真实 Git 前后内容，非 import 消费者进入计划', t => {
  const p = fixture(t)
  fs.cpSync(path.join(repository, 'scripts'), path.join(p.root, 'scripts'), { recursive: true })
  p.write('config/ios-release-baseline.json', fs.readFileSync(path.join(repository, 'config/ios-release-baseline.json'), 'utf8'))
  const sql = 'app/src/data/migrations/0001_initial.sql', python = 'scripts/lib/ios-security.py'
  p.write(sql, 'CREATE TABLE test(id TEXT);')
  const base = p.commit()
  p.write(sql, 'CREATE TABLE test(id TEXT PRIMARY KEY);')
  p.write(python, fs.readFileSync(path.join(p.root, python), 'utf8') + '\n# changed assertion\n')
  const changes = changeContents(p.root, [sql, python], base)
  assert.match(changes.get(sql).before, /id TEXT\)/)
  assert.match(changes.get(sql).after, /PRIMARY KEY/)
  assert.ok(changes.get(python).before && changes.get(python).after)
  const selected = selectedToolModules(p.root, registry(p.root), [sql, python], changes, { triggered: true })
  assert.equal(selected.full, false)
  for (const name of ['processes', 'scenarios', 'dependencies']) assert.ok(selected.modules.includes(name), name)
})

test('模块报告：选中文件/真实参数/平台/日志逐项绑定，子集、过滤、非法跳过和缺原件拒绝', t => {
  const p = fixture(t), r = registry(repository), directory = path.join(p.root, 'module')
  fs.mkdirSync(directory)
  const files = moduleTestFiles(repository, r, 'resources'), log = 'ok 1 - resource\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  p.write('module/module.log', log); p.write('module/tools.tap', log)
  const now = Date.now(), report = { schema: 1, module: 'resources', files, args: ['--test', '--test-reporter=tap', ...files],
    platform: process.platform, exit: 0, startedAt: now - 1, completedAt: now, logHash: digest(log) }
  const receipt = { startedAt: now - 2, completedAt: now + 1, platform: process.platform,
    reports: ['module.log', 'tools.tap', 'module.json'].map(path => ({ path })) }
  const read = () => assertModuleReports(repository, directory, receipt, r, 'resources')
  p.write('module/module.json', report); assert.doesNotThrow(read)
  for (const change of [{ files: [] }, { args: [...report.args, '--test-name-pattern=one'] }, { platform: 'other' }, { exit: 1 }, { logHash: 'bad' }]) {
    p.write('module/module.json', { ...report, ...change }); assert.throws(read, /范围|原件|终态/)
  }
  p.write('module/module.json', report)
  const skipped = log.replace('ok 1 - resource', 'ok 1 - resource # SKIP hidden').replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1')
  p.write('module/tools.tap', skipped); p.write('module/module.json', { ...report, logHash: digest(skipped) })
  assert.throws(read, /为空|跳过|计数/)
  assert.throws(() => assertModuleReports(repository, directory, { ...receipt, reports: [] }, r, 'resources'), /缺失/)
})

test('模块失败屏障：运行/失败阻断旧完整成功，后来的模块成功不能清除整组失败', t => {
  const p = fixture(t), input = 'e'.repeat(64), startedAt = Date.now() - 10
  const first = p.write('.local/ios/tmp/ai-agent/ios-ci-module-negative/placeholder', '')
  const directory = path.dirname(first) + '/tools-resources'; fs.mkdirSync(directory)
  const finish = selectedCheckAttempt(p.root, directory, ['check/script-tests'], input)
  const parallel = path.dirname(first) + '/tools-evidence'; fs.mkdirSync(parallel)
  const finishParallel = selectedCheckAttempt(p.root, parallel, ['check/script-tests'], input)
  finishParallel('passed')
  assert.equal(selectedCheckFailures(p.root).length, 2, '缺少套件与组终态时，叶子成功仍保留屏障')
  p.write(path.relative(p.root, path.join(parallel, 'receipt.json')), { status: 'passed', exit: 0, plan: 'fixture' })
  p.write(path.relative(p.root, path.join(path.dirname(first), 'group-linux.json')), { status: 'passed', plan: 'fixture' })
  assert.equal(selectedCheckFailures(p.root).length, 1, '并行成功只结束自己的运行标记')
  const old = { status: 'passed', run: 'old', finishedAt: Date.now(), timings: [{ status: 'passed',
    coverage: ['check/script-tests'], startedAt, finishedAt: startedAt + 1 }] }
  assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /更新失败/)
  finish('failed')
  const next = path.dirname(first) + '/tools-planning'; fs.mkdirSync(next)
  selectedCheckAttempt(p.root, next, ['check/script-tests'], input)('passed')
  p.write(path.relative(p.root, path.join(next, 'receipt.json')), { status: 'passed', exit: 0, plan: 'fixture' })
  assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /更新失败/)
  assert.equal(selectedCheckFailures(p.root)[0].status, 'failed')
  assert.throws(() => selectedCheckAttempt(p.root, directory, ['check/script-tests'], input), /EEXIST/)
  const failedRegistration = path.dirname(first) + '/tools-artifacts'; fs.mkdirSync(failedRegistration)
  const finishBroken = selectedCheckAttempt(p.root, failedRegistration, ['check/script-tests'], input)
  assert.throws(() => finishBroken('invalid', new Error('main failure')), error =>
    error instanceof AggregateError && error.errors[0].message === 'main failure' && /登记损坏/.test(error.errors[1].message))
  const catalog = path.join(p.root, '.local/ios/tmp/ai-agent/ios-ci-local-index')
  p.write(path.relative(p.root, path.join(catalog, 'selected-' + 'f'.repeat(64) + '.json')), {})
  assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /登记损坏/)
})

function testApp(p) {
  p.write('app/package.json', { type: 'module', scripts: { build: 'vite build', typecheck: 'vue-tsc --noEmit', test: 'vitest run' },
    devDependencies: { vite: '1', jsdom: '1' } })
  p.write('app/package-lock.json', { lockfileVersion: 3, packages: {
    '': { devDependencies: { vite: '1', jsdom: '1' } },
    'node_modules/vite': { version: '1', dev: true }, 'node_modules/jsdom': { version: '1', dev: true }
  } })
  p.write('app/index.html', '<script type="module" src="/src/main.ts"></script>')
  p.write('app/src/main.ts', 'export const main = 1')
  p.write('app/src/main.spec.ts', 'export {}')
  p.write('app/vite.config.ts', 'export default {}')
  p.write('app/vitest.config.ts', 'export default {}')
}

test('测试专属选测：单测、Vitest 和测试依赖仅验类型/全单测/覆盖率，混改和未知影响保留完整', t => {
  const p = fixture(t); testApp(p)
  const r = registry(p.root), spec = 'app/src/main.spec.ts', config = 'app/vitest.config.ts'
  const changes = new Map([[spec, { before: 'export {}', after: 'export const test = 1' }],
    [config, { before: 'export default {}', after: 'export default {test:{}}' }]])
  const names = (files, policy = r, input = changes) => selectSuites(policy, 'pull-request', files,
    { root: p.root, changes: input }).map(s => s.name)
  for (const files of [[spec], [config], [spec, 'README.md']]) {
    const selected = names(files)
    assert.ok(selected.includes('app-tests')); assert.ok(!selected.includes('app-common'))
    assert.ok(selected.includes('secrets') && selected.includes('workflow-quality'))
  }
  for (const file of ['app/package.json', 'app/package-lock.json']) {
    const before = fs.readFileSync(path.join(p.root, file), 'utf8'), value = JSON.parse(before)
    if (file.endsWith('package.json')) value.devDependencies.jsdom = '2'
    else { value.packages[''].devDependencies.jsdom = '2'; value.packages['node_modules/jsdom'].version = '2' }
    const input = new Map([[file, { before, after: JSON.stringify(value) }]])
    assert.ok(names([file], r, input).includes('app-tests'), file)
    assert.ok(!names([file], r, input).includes('native-build'), file)
    p.write('app/vite.config.ts', 'export default ()=>({})')
    assert.ok(names([file], r, input).includes('app-common'), '测试依赖变化也须通过文件消费分析')
    p.write('app/vite.config.ts', 'export default {}')
    p.write('app/src/asset.css', '.asset{background:url("../node_modules/jsdom/asset.png")}')
    assert.ok(names([file], r, input).includes('app-common'), '依赖被作为资源消费时不能豁免构建')
    fs.unlinkSync(path.join(p.root, 'app/src/asset.css'))
  }
  for (const other of ['app/src/main.ts', 'app/test-support/fixture.ts', 'app/native-tests/probe.ts',
    'app/tsconfig.json', 'scripts/ios-release.mjs', 'config/ios-release.json'])
    assert.ok(names([spec, other]).includes('app-common'), other)
  assert.ok(names([spec], r, new Map()).includes('app-common'))
  const legacy = { ...r }; delete legacy.ciCheckScope
  delete legacy.validationScope
  assert.ok(names([spec], legacy).includes('app-common'))
  legacy.rules = [...r.rules, { paths: [spec], suites: ['native-sqlite'] }]
  assert.ok(requiredLocalFromPolicies(legacy, r, [spec], changes, p.root).some(s => s.name === 'native-sqlite'),
    '旧可信策略的本地要求继续进入并集')
  for (const profile of ['common', 'app', 'final'])
    assert.ok(selectSuites(r, profile, [spec], { root: p.root, changes }).some(s => s.mode === 'common'))
  const lowered = structuredClone(r)
  lowered.profiles.common = lowered.profiles.common.map(name => name === 'app-common' ? 'app-tests' : name)
  assert.throws(() => registry(p.root, lowered), /common\/common/)
  assert.throws(() => registry(p.root, { ...r, ciCheckScope: 99 }), /常规选测版本/)

  for (const source of ['import "./main.spec"', 'const x = import.meta.glob("./*.ts")',
    'const name="./main.spec.ts"; new URL(name, import.meta.url)', 'new URL("main.spec.ts", import.meta.url)',
    'import fs from "node:fs";fs.readFileSync("./main.spec.ts")']) {
    p.write('app/src/main.ts', source)
    assert.ok(names([spec]).includes('app-common'), source)
  }
  p.write('app/src/main.ts', 'export const main = 1')
  p.write('app/vite.config.ts', 'export default {build:{rollupOptions:{input:"src/main.spec.ts"}}}')
  assert.ok(names([spec]).includes('app-common'), 'Vite 直接文件入口也属于构建消费')
  p.write('app/vite.config.ts', 'const key="input"; export default {build:{rollupOptions:{[key]:"src/main.spec.ts"}}}')
  assert.ok(names([spec]).includes('app-common'), '计算属性不能隐藏构建入口')
  p.write('app/vite.config.ts', 'export default JSON.parse(\'{"build":{"rollupOptions":{"input":"src/main.spec.ts"}}}\')')
  assert.ok(names([spec]).includes('app-common'), '未知配置求值保留完整检查')
  p.write('app/vite.config.ts', 'export default {}')
  const manifest = fs.readFileSync(path.join(p.root, 'app/package.json'), 'utf8'), alternate = JSON.parse(manifest)
  alternate.scripts.build = 'vite build --config alternate.ts'
  p.write('app/package.json', alternate)
  p.write('app/alternate.ts', 'export default {build:{rollupOptions:{input:"src/main.spec.ts"}}}')
  assert.ok(names([spec]).includes('app-common'), '自定义配置入口也必须识别')
  p.write('app/alternate.ts', 'import options from "./build-options"; export default {build:{rollupOptions:options}}')
  p.write('app/build-options.ts', 'export default {input:"src/main.spec.ts"}')
  assert.ok(names([spec]).includes('app-common'), '配置的间接本地导入也属于消费者')
  p.write('app/alternate.ts', 'import options from "./build-options.json"; export default {build:{rollupOptions:options}}')
  p.write('app/build-options.json', { input: 'src/main.spec.ts' })
  assert.ok(names([spec]).includes('app-common'), '未解析的配置数据不能授予豁免')
  p.write('app/alternate.ts', 'import options from "../config/build-options"; export default {build:{rollupOptions:options}}')
  p.write('config/build-options.ts', 'export default {input:"src/main.spec.ts"}')
  assert.ok(names([spec]).includes('app-common'), 'App 外的配置辅助也必须核对')
  p.write('app/package.json', manifest)
  for (const [file, source] of [['app/src/Asset.vue', '<template><img src="./main.spec.ts"></template>'],
    ['app/src/asset.css', '.asset{background:url("./main.spec.ts")}'],
    ['app/public/help.html', '<script src="../src/main.spec.ts"></script>']]) {
    p.write(file, source)
    assert.ok(names([spec]).includes('app-common'), file)
    fs.unlinkSync(path.join(p.root, file))
  }
  p.write('app/index.html', '<script type="module" src="/src/main.spec.ts"></script>')
  assert.ok(names([spec]).includes('app-common'))
  p.write('app/index.html', '<script type="module" src="/src/main.ts"></script>')
  const beforeConsumer = new Map([...changes, ['app/src/main.ts', { before: 'import "./main.spec"', after: 'export {}' }]])
  assert.ok(names([spec], r, beforeConsumer).includes('app-common'), '旧侧消费者也不能丢失')
})

test('工具平台选测：既有公共专属测试修改免跑无关 macOS，新增导入、平台逻辑及未知文件继续双平台', t => {
  const p = fixture(t), r = registry(p.root), file = 'scripts/tests/ios-resources.test.mjs'
  const before = fs.readFileSync(path.join(repository, file), 'utf8')
  const changes = new Map([[file, { before, after: before + '\n// assertion maintenance\n' }]])
  const names = (files, policy = r, input = changes) => selectSuites(policy, 'pull-request', files,
    { root: p.root, changes: input }).map(s => s.name)
  assert.ok(names([file]).includes('scripts'))
  assert.ok(!names([file]).includes('scripts-macos'))
  for (const after of [before + '\nimport "../lib/ios-processes.mjs"', before + '\nconsole.log(process.platform)',
    before + '\nconst loader=import.meta.glob("./*.mjs")', 'invalid syntax {']) {
    const input = new Map([[file, { before, after }]])
    assert.ok(names([file], r, input).includes('scripts-macos'), after.slice(-70))
  }
  for (const other of ['scripts/tests/ios-new.test.mjs', 'scripts/lib/ios-processes.mjs', 'scripts/lib/ios-ci-plan.mjs',
    '.github/workflows/offline-ios.yml', 'config/ios-ci.json'])
    assert.ok(names([file, other]).includes('scripts-macos'), other)
  assert.ok(names([file], r, new Map([[file, { before: null, after: before }]])).includes('scripts-macos'))
  assert.ok(names([file], r, new Map([[file, { before, after: null }]])).includes('scripts-macos'))
  const legacy = { ...r }; delete legacy.ciCheckScope
  assert.ok(names([file], legacy).includes('scripts-macos'))
  assert.ok(selectSuites(r, 'scripts', [file], { root: p.root, changes }).some(s => s.runner === 'macos'))
})

function macosTestFixture(t) {
  const p = fixture(t), file = 'scripts/tests/ios-resources.test.mjs', platformFile = 'scripts/tests/ios-platform.test.mjs'
  const r = registry(p.root)
  r.commonOnlyScriptFiles = [file]; r.macosScriptFiles = [platformFile]
  p.write('config/ios-ci.json', r)
  for (const name of ['ios-checks.mjs', 'ios-script-files.mjs', 'ios-test-reports.mjs'])
    p.write('scripts/lib/' + name, fs.readFileSync(path.join(repository, 'scripts/lib', name), 'utf8'))
  const before = "import {test} from 'node:test'; test('required common callback',()=>{});\n"
  p.write(file, before)
  p.write(platformFile, "import {test} from 'node:test'; test('platform minimum callback',()=>{});\n")
  p.write('scripts/lib/review-tool.mjs', 'export const value = 1')
  return { ...p, file, platformFile, before, base: p.commit() }
}

test('macOS 文件接线：新增导入和平台分支补跑原公共测试，保留平台下限并拒绝过滤或非法路径', async t => {
  const p = macosTestFixture(t), { file, platformFile, before, base } = p
  const context = { files: [file], range: { base } }
  p.write(file, before + '// assertion maintenance\n')
  assert.deepEqual(requiredMacosTests(p.root, context), [])
  for (const after of [before + 'import "../lib/review-tool.mjs"\n', before + 'console.log(process.platform)\n']) {
    p.write(file, after)
    const required = requiredMacosTests(p.root, context)
    assert.deepEqual(required, [file])
    assert.deepEqual(scriptTestFiles(p.root, 'macos', required), [platformFile, file].sort())
    const definition = checkDefinition(p.root, p.root, 'script-tests-macos', { 'script-files': JSON.stringify(required) })
    // Exercise the real leaf dispatcher and child node:test process with a
    // controlled macOS platform identity; fixture tests require no host APIs.
    const script = `Object.defineProperty(process,'platform',{value:'darwin'});process.argv=[process.execPath,${JSON.stringify(path.join(p.root, definition.args[0]))},...${JSON.stringify(definition.args.slice(1))}];await import(${JSON.stringify('file://' + path.join(p.root, definition.args[0]))})`
    const output = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: p.root, encoding: 'utf8' })
    assert.equal(output.status, 0, output.stderr)
    assert.match(output.stdout, /required common callback/)
    assert.match(output.stdout, /platform minimum callback/)
    assertScriptReport(p.root, output.stdout, 'darwin')
  }
  assert.deepEqual(requiredMacosTests(p.root, { files: [], range: null }), [file], '显式完整范围没有可缩减的变更证明')
  assert.deepEqual(requiredMacosTests(p.root, { files: [file, 'scripts/new-tool.mjs'], range: { base } }), [file])
  assert.throws(() => scriptTestFiles(p.root, 'macos', [file, file]), /补充测试文件无效/)
  assert.throws(() => scriptTestFiles(p.root, 'macos', ['../outside.test.mjs']), /补充测试文件无效/)
  assert.throws(() => checkDefinition(p.root, p.root, 'script-tests', { 'script-files': '[]' }), /只有 macOS/)
  p.write(file, before + 'import "../lib/review-tool.mjs"\n')
  p.commit()
  const { directory, plan } = prepare(p, 'pull-request', 'macos-required-handoff', { base })
  assert.ok(plan.suites.some(suite => suite.name === 'scripts-macos'))
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    await assert.rejects(executeGroup(p.root, directory, 'macos', { command: async (_root, _program, args) => {
      assert.deepEqual(args, ['scripts/ios-app.sh', 'debug', 'check', '--check', 'script-tests-macos', '--script-files', JSON.stringify([file])])
      throw new Error('CONTROLLED_MACOS_HANDOFF')
    } }), /CONTROLLED_MACOS_HANDOFF/)
  } finally { Object.defineProperty(process, 'platform', original) }
})

test('macOS 证据消费：遗漏补跑文件或实际命令参数不符拒绝通过，完整范围不能缩减', t => {
  const p = macosTestFixture(t), { directory, plan } = prepare(p, 'scripts-macos', 'macos-file-proof')
  const suite = plan.suites[0], required = JSON.stringify([p.file]), startedAt = Date.now() - 10
  const log = 'TAP version 13\nok 1 - platform\nok 2 - common\n1..2\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  const write = (options, args) => {
    const result = { scope: 'partial', status: 'passed', check: suite.check, options,
      command: { program: path.basename(process.execPath), args, exit: 0 } }
    const relative = path.relative(p.root, directory) + '/' + suite.name
    p.write(relative + '/proof-result.json', result); p.write(relative + '/proof-check.log', log)
    p.write(relative + '/receipt.json', { schema: 1, plan: plan.id, suite: suite.name, source: plan.source,
      definition: digest(suite), node: process.version, platform: 'darwin', status: 'passed', exit: 0, startedAt, completedAt: startedAt + 1,
      reports: [{ path: 'proof-result.json', role: 'primary', primary: true, hash: digest(result) },
        { path: 'proof-check.log', role: 'primary', hash: digest(log) }] })
    p.write(path.relative(p.root, directory) + '/group-macos.json', { plan: plan.id, status: 'passed' })
  }
  const consume = () => validateSuiteEvidence(p.root, directory, plan, suite)
  const args = ['scripts/lib/ios-checks.mjs', 'run-macos-tests', required]
  write({}, args); assert.throws(consume, /遗漏本次/)
  write({ 'script-files': '[]' }, [...args.slice(0, 2), '[]']); assert.throws(consume, /遗漏本次/)
  write({ 'script-files': required }, args.slice(0, 2)); assert.throws(consume, /遗漏本次/)
  write({ 'script-files': required }, args); assert.doesNotThrow(consume)
})

test('测试专属真实依赖：仓库单测修改能进入独立检查，构建依赖分析不得悄悄全部回退', () => {
  const file = 'app/src/domain/businessTime.spec.ts', before = fs.readFileSync(path.join(repository, file), 'utf8')
  const changes = new Map([[file, { before, after: before + '\n// hypothetical test maintenance\n' }]])
  const names = selectSuites(registry(repository), 'pull-request', [file], { root: repository, changes }).map(s => s.name)
  assert.ok(names.includes('app-tests')); assert.ok(!names.includes('app-common'))
})

function localAppTestFixture(t) {
  const githubActions = process.env.GITHUB_ACTIONS
  delete process.env.GITHUB_ACTIONS
  t.after(() => {
    if (githubActions === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = githubActions
  })
  const p = processFixture(t); testApp(p)
  return p
}

test('测试专属执行：真实 CI 接线仅执行三阶段，原报告完整对账，局部或篡改覆盖率拒绝', async t => {
  const p = localAppTestFixture(t)
  const { directory, plan } = prepare(p, 'app-tests', 'app-test-only'), commands = []
  const source = path.join(p.root, 'app/src/main.ts'), spec = path.join(p.root, 'app/src/main.spec.ts')
  const metrics = { lines: { total: 1, covered: 1, pct: 100 }, statements: { total: 1, covered: 1, pct: 100 },
    functions: { total: 0, covered: 0, pct: 100 }, branches: { total: 0, covered: 0, pct: 100 } }
  const coverage = { [source]: { path: source, s: { 0: 1 }, statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 20 } } },
    f: {}, fnMap: {}, b: {}, branchMap: {} } }, summary = { total: metrics, [source]: metrics }
  const vitest = { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0,
    testResults: [{ name: spec, status: 'passed', assertionResults: [{ fullName: 'test', status: 'passed' }] }] }
  await executeGroup(p.root, directory, 'linux', { command: async (_root, program, args, log) => {
    commands.push([program, args]); fs.writeFileSync(log, 'actual stage log')
    if (args.includes('test')) {
      fs.mkdirSync(path.join(directory, 'app-tests/coverage'))
      p.write(path.relative(p.root, path.join(directory, 'app-tests/app-tests.json')), vitest)
      p.write(path.relative(p.root, path.join(directory, 'app-tests/coverage/coverage-final.json')), coverage)
      p.write(path.relative(p.root, path.join(directory, 'app-tests/coverage/coverage-summary.json')), summary)
    }
    if (args[0] === 'scripts/ios-coverage.mjs')
      p.write(path.relative(p.root, path.join(directory, 'app-tests/coverage/coverage-proof.json')), coverageReport(p.root, coverage, summary))
    return ''
  } })
  assert.equal(commands.length, 3)
  assert.deepEqual(commands[0].slice(1), [['--prefix', 'app', 'run', 'typecheck']])
  assert.ok(commands[1][1].includes('--coverage'))
  assert.ok(!commands.flat(2).some(value => /native:sync|probe:bundle|debug|xcodebuild/.test(value)))
  assert.equal(reconcile(p.root, directory).status, 'passed')
  assert.deepEqual(selectedCheckFailures(p.root), [])
  const groupFile = path.join(directory, 'group-linux.json'), group = fs.readFileSync(groupFile)
  fs.unlinkSync(groupFile)
  assert.equal(selectedCheckFailures(p.root)[0].status, 'failed', '缺少组终态时不能解除执行登记')
  fs.writeFileSync(groupFile, group)
  assert.deepEqual(selectedCheckFailures(p.root), [])
  const dest = path.join(directory, 'app-tests'), receipt = JSON.parse(fs.readFileSync(path.join(dest, 'receipt.json')))
  for (const file of appTestReports)
    assert.throws(() => assertAppTestReports(p.root, dest, { reports: receipt.reports.filter(item => item.path !== file) }), /缺少/)
  p.write('app/src/other.spec.ts', 'export {}')
  assert.throws(() => assertAppTestReports(p.root, dest, receipt), /遗漏/)
  fs.unlinkSync(path.join(p.root, 'app/src/other.spec.ts'))
  p.write(path.relative(p.root, path.join(dest, 'app-tests.json')), { ...vitest, numPendingTests: 1 })
  assert.throws(() => assertAppTestReports(p.root, dest, receipt), /不完整/)
  p.write(path.relative(p.root, path.join(dest, 'app-tests.json')), vitest)
  p.write(path.relative(p.root, path.join(dest, 'coverage/coverage-proof.json')), {})
  assert.throws(() => assertAppTestReports(p.root, dest, receipt), /覆盖率/)
  assert.equal(reconcile(p.root, directory).status, 'incomplete')
  assert.equal(plan.suites[0].check, 'app-test-suite')
})

test('测试专属失败屏障：执行前登记，类型/单测/覆盖率失败和取消均阻断同输入旧成功', async t => {
  const p = localAppTestFixture(t)
  const input = inputHash(p.root), old = { run: 'old', finishedAt: Date.now() - 100, timings: [] }
  for (const [index, stage] of ['typecheck', 'tests', 'coverage', 'cancelled'].entries()) {
    const { directory } = prepare(p, 'app-tests', 'app-negative-' + stage)
    let calls = 0
    await assert.rejects(executeGroup(p.root, directory, 'linux', { command: async () => {
      const active = selectedCheckFailures(p.root).find(row => row.run === path.join(directory, 'app-tests'))
      assert.equal(active.status, 'running')
      assert.deepEqual(active.required, ['check/app-tests', 'check/app-coverage'])
      assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /更新失败/)
      if (calls++ === index % 3) throw Object.assign(new Error('controlled ' + stage),
        stage === 'cancelled' ? { code: 'IOS_CANCELLED' } : {})
    } }), new RegExp('controlled ' + stage))
    assert.equal(inputHash(p.root), input)
    const row = selectedCheckFailures(p.root).find(row => row.run === path.join(directory, 'app-tests'))
    assert.equal(row.status, 'failed')
    assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /更新失败/)
    const { completedAt } = row
    assert.throws(() => assertCommonFailureBarrier(p.root, { run: 'overlapping', finishedAt: Date.now(), timings: [
      { status: 'passed', coverage: row.required, startedAt: completedAt - 1, finishedAt: completedAt }
    ] }, input), /更新失败/)
  }
  // A scoped repair cannot silently clear a distinct coverage requirement.
  const after = Date.now() + 2
  await new Promise(resolve => setTimeout(resolve, 5))
  const repaired = { run: 'repair', finishedAt: Date.now(), timings: [
    { status: 'passed', coverage: ['check/app-tests'], startedAt: after, finishedAt: Date.now() }
  ] }
  assert.throws(() => assertCommonFailureBarrier(p.root, repaired, input), /app-coverage/)
  repaired.timings[0].coverage.push('check/app-coverage')
  assert.doesNotThrow(() => assertCommonFailureBarrier(p.root, repaired, input))
})

test('定向检查外层失败：内层绿色后的收尾失败按外层结束时间拦截重叠成功', async t => {
  const p = fixture(t), input = 'e'.repeat(64), relative = '.local/ios/tmp/ai-agent/ios-ci-outer-negative'
  const run = path.join(p.root, relative, 'app-tests')
  fs.mkdirSync(run, { recursive: true })
  const required = ['check/app-tests', 'check/app-coverage']
  selectedCheckAttempt(p.root, run, required, input)('passed')
  const innerFinishedAt = selectedCheckFailures(p.root)[0].completedAt
  await new Promise(resolve => setTimeout(resolve, 10))
  const outerFinishedAt = Date.now()
  p.write(relative + '/app-tests/receipt.json', { status: 'passed', exit: 0, plan: 'fixture', completedAt: innerFinishedAt })
  p.write(relative + '/group-linux.json', { status: 'failed', plan: 'fixture', completedAt: outerFinishedAt })
  const overlapping = { run: 'overlapping', finishedAt: outerFinishedAt, timings: [
    { status: 'passed', coverage: required, startedAt: innerFinishedAt + 1, finishedAt: outerFinishedAt }
  ] }
  assert.throws(() => assertCommonFailureBarrier(p.root, overlapping, input), /更新失败/)
  assert.equal(selectedCheckFailures(p.root)[0].completedAt, outerFinishedAt)
  await new Promise(resolve => setTimeout(resolve, 5))
  const after = Date.now()
  assert.doesNotThrow(() => assertCommonFailureBarrier(p.root, { run: 'repair', finishedAt: after, timings: [
    { status: 'passed', coverage: required, startedAt: after, finishedAt: after }
  ] }, input))
  p.write(relative + '/group-linux.json', { status: 'failed', plan: 'fixture', completedAt: Date.now() + 1000 })
  assert.throws(() => selectedCheckFailures(p.root), /外层终态时间无效/)
})

test('文档选测：普通说明仅 Linux 轻量契约，DESIGN 增加定向检查，混改保留完整检查', t => {
  const p = fixture(t), r = registry(p.root)
  const selected = files => selectSuites(r, 'pull-request', files).map(s => s.name).sort()
  const light = ['secrets', 'workflow-quality', 'documents'].sort()
  for (const file of ['README.md', 'README.MD', 'AGENTS.md', 'CLAUDE.md', 'agent-works/testing/guide.md',
    'agent-works/architecture/environment-configuration.md', 'agent-works/architecture/architecture-decisions.md',
    'agent-works/initial-development/plan.md']) {
    assert.deepEqual(selected([file]), light, file)
    assert.deepEqual(executionMatrix({ suites: selectSuites(r, 'pull-request', [file]) }).include,
      [{ group: 'linux', runner: 'ubuntu-latest' }])
  }
  assert.deepEqual(selected(['DESIGN.md']), [...light, 'design-contract'].sort())
  assert.deepEqual(selected(['README.md', 'app/src/domain/amount.ts']), [...light, 'app-common'].sort())
  assert.deepEqual(selected(['README.md', 'scripts/lib/ios-checks.mjs']), [...light, 'scripts', 'scripts-macos'].sort())
  // App 内 Markdown 保持保守范围；实际随包、加载或未知引用仍由既有生产输入规则判断。
  for (const file of ['app/public/README.md', 'app/src/help/actual.md', 'app/ios/App/App/help.md'])
    assert.ok(selected([file]).includes('app-common'), file)
  for (const file of ['config/ios-ci.json', '.github/workflows/offline-ios.yml', 'scripts/lib/ios-ci-plan.mjs',
    'agent-works/testing/fixture.json', 'agent-works/testing/nested/tool.mjs']) {
    const names = selected([file])
    assert.ok(names.includes('scripts') && names.includes('scripts-macos'), file)
  }
  const lowered = structuredClone(r)
  lowered.profiles.scripts = lowered.profiles.scripts.map(name => name === 'scripts' ? 'documents' : name)
  assert.throws(() => registry(p.root, lowered), /script-linux/)
  const invalid = structuredClone(r)
  invalid.suites.documents.runner = 'macos'
  assert.throws(() => registry(p.root, invalid), /套件定义/)
  const hidden = structuredClone(r)
  hidden.supersedes['app-common'].push('documents')
  assert.throws(() => registry(p.root, hidden), /套件替代/)
})

test('文档引用：入链、中文重复锚点、引用定义和更改的历史正文均核对，私有资料不读取', t => {
  const p = fixture(t)
  p.write('README.md', '[入口](agent-works/architecture/current.md#中文标题-1)\n[源码][src]\n[src]: app/source.ts\n[制品](.local/ios/releases/missing/test.log)\n')
  p.write('app/source.ts', 'export {}')
  p.write('agent-works/architecture/current.md', '# 中文标题\n# 中文标题\n<a id="manual"></a>\n')
  p.write('agent-works/old/broken.md', '[旧路径](gone.md)')
  assert.deepEqual([...markdownAnchors('# 中文标题\n# 中文标题\n<a id="manual"></a>')], ['中文标题', '中文标题-1', 'manual'])
  assert.equal(documentReferences(p.root).links, 2)
  assert.throws(() => documentReferences(p.root, ['agent-works/old/broken.md']), /目标不存在/)
  p.write('agent-works/old/broken.md', '# 历史\n归档状态：已归档\n[旧路径](gone.md)')
  assert.equal(documentReferences(p.root, ['agent-works/old/broken.md']).links, 2)
  p.write('agent-works/architecture/marked.md', '归档状态：已归档\n[当前维护正文不能豁免](gone.md)')
  assert.throws(() => documentReferences(p.root), /目标不存在/)
  fs.unlinkSync(path.join(p.root, 'agent-works/architecture/marked.md'))
  fs.unlinkSync(path.join(p.root, 'agent-works/architecture/current.md'))
  assert.throws(() => documentReferences(p.root), /目标不存在/)
  p.write('agent-works/architecture/current.md', '# 错误标题')
  assert.throws(() => documentReferences(p.root), /锚点不存在/)
  p.write('README.md', '[入口][missing]')
  assert.equal(documentReferences(p.root).links, 0)
  p.write('README.md', '[入口][missing]\n[missing]: absent.md')
  assert.throws(() => documentReferences(p.root), /目标不存在/)
  p.write('README.md', '# 正常\n```md\n[仅示例](absent.md)\n```')
  assert.equal(documentReferences(p.root).links, 0)
  fs.unlinkSync(path.join(p.root, 'README.md'))
  fs.symlinkSync(path.join(p.root, 'app/source.ts'), path.join(p.root, 'README.md'))
  assert.throws(() => documentReferences(p.root), /普通文件/)
})

test('文档改名/删除按双向路径选测，转入脚本或随包资源不因原文档身份豁免', t => {
  const p = fixture(t)
  p.write('README.md', '# 说明')
  p.write('DESIGN.md', '# 设计')
  const base = p.commit()
  p.git('mv', 'README.md', 'NOTES.md')
  const head = p.commit(), r = registry(p.root)
  const docs = createPlan(p.root, 'pull-request', { base, head })
  assert.deepEqual(docs.files, ['NOTES.md', 'README.md'])
  assert.deepEqual(docs.suites.map(s => s.name), ['secrets', 'workflow-quality', 'documents'])
  assert.deepEqual(docs.localRequired, [])
  const basePolicy = JSON.parse(execFileSync('git', ['show', 'HEAD:config/ios-ci.json'], { cwd: repository, encoding: 'utf8' }))
  assert.deepEqual(requiredLocalFromPolicies(basePolicy, r, docs.files, undefined, p.root), [])
  fs.mkdirSync(path.join(p.root, 'app/public'), { recursive: true })
  p.git('mv', 'NOTES.md', 'app/public/NOTES.md')
  const bundled = createPlan(p.root, 'pull-request', { base: head, head: p.commit() })
  assert.ok(bundled.suites.some(s => s.name === 'app-common'))
  assert.equal(manualRequirement(p.root, head).required, true)
  fs.unlinkSync(path.join(p.root, 'DESIGN.md'))
  const deleted = createPlan(p.root, 'pull-request', { base: head, head: p.commit() })
  assert.ok(deleted.suites.some(s => s.name === 'design-contract'))
  fs.mkdirSync(path.join(p.root, 'scripts'), { recursive: true })
  const beforeCode = p.git('rev-parse', 'HEAD')
  p.git('mv', 'app/public/NOTES.md', 'scripts/note.mjs')
  const code = createPlan(p.root, 'pull-request', { base: beforeCode, head: p.commit() })
  assert.ok(code.suites.some(s => s.name === 'app-common'))
  assert.ok(code.suites.some(s => s.name === 'scripts-macos'))
})

test('文档专项不能使未知 App Markdown 失去既有原生兜底及可信基线要求', t => {
  const p = fixture(t), r = registry(p.root)
  // 排除新增文档能力后重现旧影响规则；比较应保留的范围，而非只确认 App 单测仍在。
  const previous = structuredClone(r)
  previous.rules = previous.rules.filter(rule => !rule.suites.some(name => ['documents','design-contract'].includes(name)))
  for (const file of ['app/src/help/actual.md', 'app/src/help/README.MD', 'app/src/unknown.ts']) {
    const before = selectSuites(previous, 'change', [file])
    const after = selectSuites(r, 'change', [file])
    assert.deepEqual(after.filter(s => !['documents','design-contract'].includes(s.name)).map(s => s.name),
      before.map(s => s.name), file)
    assert.ok(after.some(s => s.name === 'native-sqlite'), file)
    assert.ok(after.some(s => s.name === 'scale-10000'), file)
    assert.ok(after.some(s => s.name === 'scale-100000'), file)
    assert.ok(requiredLocalFromPolicies(previous, r, [file], undefined, p.root).some(s => s.name === 'native-sqlite'), file)
  }
  const bundled = 'app/src/help/actual.md'
  p.write(bundled, 'original')
  p.write('app/src/main.ts', "import help from './help/actual.md?raw'; console.log(help)")
  const base = p.commit()
  p.write(bundled, 'changed')
  const head = p.commit(), plan = createPlan(p.root, 'pull-request', { base, head })
  assert.ok(plan.suites.some(s => s.name === 'app-common'))
  assert.ok(plan.localRequired.some(s => s.name === 'native-sqlite'))
  assert.equal(manualRequirement(p.root, base, head).required, true)
  assert.deepEqual(selectSuites(r, 'change', ['README.md']).map(s => s.name), ['secrets','workflow-quality','documents'])
})

test('文档报告拒绝空执行、遗漏、跳过、范围扩大和设计契约失败', () => {
  const log = names => names.map((name, i) => `ok ${i + 1} - ${name}`).join('\n') +
    `\n# tests ${names.length}\n# pass ${names.length}\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n`
  const names = documentCases.map(([, name]) => name), passed = log(names)
  assert.doesNotThrow(() => assertDocumentCases(repository, passed, process.platform))
  for (const broken of [log([]), log(names.slice(1)), log([...names, 'unrelated']), passed.replace('# skipped 0', '# skipped 1')])
    assert.throws(() => assertDocumentCases(repository, broken, process.platform))
  const design = { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0,
    testResults: [{ name: '/project/app/src/app/designContract.spec.ts', status: 'passed', assertionResults: [{ status: 'passed' }] }] }
  assert.doesNotThrow(() => assertDesignReport(design))
  for (const change of [r => r.testResults = [], r => r.numPendingTests = 1,
    r => r.testResults[0].assertionResults = [], r => r.testResults[0].name = '/project/app/src/other.spec.ts',
    r => r.testResults[0].assertionResults[0].status = 'skipped']) {
    const broken = structuredClone(design); change(broken)
    assert.throws(() => assertDesignReport(broken), /设计契约报告/)
  }
})

test('文档执行回执逐项对账，改写范围和缺失原报告拒绝消费，内容变化使旧证据失效', async t => {
  const p = fixture(t)
  p.write('README.md', '# 文档')
  p.write('agent-works/testing/guide.md', '# 验证说明\n')
  const { directory, plan } = prepare(p, 'documents', 'document-contracts')
  const commands = []
  await executeGroup(p.root, directory, 'linux', { command: async (_root, program, args, log) => {
    commands.push([program, args])
    if (args[0] === 'scripts/ios-document-checks.mjs') {
      fs.writeFileSync(args[2], JSON.stringify(documentChecks(p.root, plan.files, registry(p.root))))
      fs.writeFileSync(log, '')
    } else fs.writeFileSync(log, documentCases.map(([, name], i) => `ok ${i + 1} - ${name}`).join('\n') +
      '\n# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n')
    return ''
  } })
  assert.equal(commands.length, 2)
  assert.ok(commands.every(([program]) => program === process.execPath))
  assert.equal(reconcile(p.root, directory).status, 'passed')
  const report = path.join(directory, 'documents/documents.json'), bytes = fs.readFileSync(report)
  const receiptFile = path.join(directory, 'documents/receipt.json'), receipt = JSON.parse(fs.readFileSync(receiptFile))
  const damaged = JSON.parse(bytes); damaged.references.files = []
  fs.writeFileSync(report, JSON.stringify(damaged))
  receipt.reports.find(r => r.path === 'documents.json').hash = digest(JSON.stringify(damaged))
  fs.writeFileSync(receiptFile, JSON.stringify(receipt))
  assert.equal(reconcile(p.root, directory).status, 'incomplete')
  fs.writeFileSync(report, bytes)
  fs.unlinkSync(path.join(directory, 'documents/contracts.log'))
  assert.equal(reconcile(p.root, directory).status, 'incomplete')
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, plan, 'documents'))
  p.write('README.md', '# 文档已修改')
  assert.throws(() => assertMeasuredPlan(p.root, plan, 'documents'), /实际输入/)
})

test('完整触摸按执行输入复用，工具单测不扩大失效而 UI 变化仍被保护', t => {
  const p = fixture(t)
  const touch = prepare(p, 'touch', 'touch-scope'), native = prepare(p, 'native-sqlite', 'native-scope')
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, touch.plan, 'touch'))
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, native.plan, 'native-sqlite'))
  p.write('scripts/tests/unrelated.test.mjs', '// unrelated tool regression')
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, touch.plan, 'touch'))
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, native.plan, 'native-sqlite'))
  fs.appendFileSync(path.join(p.root, 'app/ios/App/UITests/DictionaryTouchTests.swift'), '\n// Changed UI test input\n')
  assert.throws(() => assertMeasuredPlan(p.root, touch.plan, 'touch'), /历史专项/)
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, native.plan, 'native-sqlite'))
})

test('旧完整触摸从原始整份输入补核 Swift，不把无关工具单测扩大成页面重验', t => {
  const p = fixture(t), prepared = prepare(p,'touch','legacy-touch-input'), {id,measurementFormat,...body} = prepared.plan
  const legacy = {...body,id:digest(body)}, original = JSON.stringify(legacy)
  p.write('scripts/tests/unrelated.test.mjs','// unrelated tooling')
  assert.doesNotThrow(()=>assertMeasuredPlan(p.root,legacy,'touch'))
  assert.equal(JSON.stringify(legacy),original)
  const unknown = {...body,measurementInput:'e'.repeat(64)}
  assert.throws(()=>assertMeasuredPlan(p.root,{...unknown,id:digest(unknown)},'touch'),/完整重现/)
  fs.appendFileSync(path.join(p.root,'app/ios/App/UITests/DictionaryTouchTests.swift'),'\n// changed real UI input')
  assert.throws(()=>assertMeasuredPlan(p.root,legacy,'touch'),/失效|UI 测试/)
})

test('常规历史范围按各自实际输入核对，未知格式和真实执行输入变化拒绝复用', t => {
  const p = fixture(t), audit = prepare(p, 'dependency-audit', 'audit-scope'), quality = prepare(p, 'workflow-quality', 'quality-scope')
  p.write('scripts/tests/unrelated.test.mjs', '// new tool test')
  const config = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-ci.json')))
  config.suites['dependency-audit'].description += ' metadata'
  p.write('config/ios-ci.json', config)
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, audit.plan, 'dependency-audit'))
  assert.doesNotThrow(() => assertMeasuredPlan(p.root, quality.plan, 'workflow-quality'))
  p.write('.github/workflows/new.yml', 'name: new workflow')
  assert.throws(() => assertMeasuredPlan(p.root, quality.plan, 'workflow-quality'), /实际输入/)
  const configured = prepare(p,'workflow-quality','quality-config-scope')
  p.write('.github/actionlint.yaml','self-hosted-runner:\n  labels: [custom]')
  assert.throws(() => assertMeasuredPlan(p.root,configured.plan,'workflow-quality'),/实际输入/)
  const secrets = prepare(p,'secrets','secrets-all-source')
  p.write('unrelated-root.md','new source to scan')
  assert.throws(() => assertMeasuredPlan(p.root,secrets.plan,'secrets'),/实际输入/)
  p.write('scripts/lib/ios-audit.mjs', '// changed actual audit implementation')
  assert.throws(() => assertMeasuredPlan(p.root, audit.plan, 'dependency-audit'), /实际输入/)
  const { id, ...body } = quality.plan
  body.measurementFormat = 99
  assert.throws(() => assertMeasuredPlan(p.root, { ...body, id: digest(body) }, 'workflow-quality'), /格式未知/)
})

test('旧审计组只承接原源码证明的 Linux 终态，失败、损坏和新格式不回退', t => {
  const p = fixture(t)
  const routing = 'export function executionMatrix(plan) { return { include: [...new Set(plan.suites.map((s) => s.runner))].map(group => ({ group, runner: group })) } }'
  p.write('scripts/lib/ios-ci-plan.mjs', routing)
  p.commit()
  const prepared = prepare(p, 'dependency-audit', 'legacy-audit'), { id, measurementFormat, ...body } = prepared.plan
  const legacy = { ...body, id: digest(body) }, suite = legacy.suites[0]
  p.write(path.relative(p.root, prepared.directory) + '/ci-plan.json', legacy)
  p.write(path.relative(p.root, prepared.directory) + '/group-linux.json', { plan: legacy.id, status: 'passed' })
  const chosen = () => suiteGroupFile(p.root, prepared.directory, legacy, suite)
  assert.equal(path.basename(chosen()), 'group-linux.json')
  const inventory = auditDependencies(p.root), report = { status: 'passed',
    count: inventory.dependencies.length, dependencies: inventory.dependencies.map(item => item.label),
    findings: [], checkedAt: new Date().toISOString() }
  const relative = path.relative(p.root, prepared.directory) + '/dependency-audit'
  p.write(relative + '/audit.json', report)
  p.write(relative + '/receipt.json', { schema: 1, plan: legacy.id, suite: suite.name,
    definition: digest(suite), source: legacy.source, status: 'passed', exit: 0,
    node: process.version, platform: process.platform, measurementHost: measurementHost(),
    startedAt: Date.now()-100, completedAt: Date.now(),
    reports: [{ path: 'audit.json', hash: digest(JSON.stringify(report)) }] })
  assert.doesNotThrow(() => validateSuiteEvidence(p.root, prepared.directory, legacy, suite, {reuse:true}))
  const final = prepare(p, 'final', 'audit-aggregation')
  const target = final.plan.suites.find(item => item.name === suite.name)
  aggregateSuiteReference(p.root,final.directory,final.plan,target,prepared.directory)
  p.write(path.relative(p.root, final.directory) + '/group-audit.json', {plan:final.plan.id,status:'passed'})
  assert.doesNotThrow(() => validateSuiteEvidence(p.root,final.directory,final.plan,target,{reuse:true}))
  for (const status of ['failed', 'running', 'cancelled']) {
    p.write(path.relative(p.root, prepared.directory) + '/group-audit.json', { plan: legacy.id, status })
    assert.equal(path.basename(chosen()), 'group-audit.json', status)
    assert.throws(() => validateSuiteEvidence(p.root,prepared.directory,legacy,suite,{reuse:true}), /执行组/)
    assert.throws(() => validateSuiteEvidence(p.root,final.directory,final.plan,target,{reuse:true}), /审计存在较新的失败、取消或未完成/)
  }
  fs.writeFileSync(path.join(prepared.directory, 'group-audit.json'), '{broken')
  assert.equal(path.basename(chosen()), 'group-audit.json')
  fs.unlinkSync(path.join(prepared.directory, 'group-audit.json'))
  assert.equal(path.basename(suiteGroupFile(p.root, prepared.directory, prepared.plan, suite)), 'group-audit.json')
  p.write('scripts/lib/ios-ci-plan.mjs', 'export const executionGroup = suite => suite.kind === "audit" ? "audit" : suite.runner')
  const modern = { ...body, source: { ...body.source, commit: p.commit() } }
  assert.equal(path.basename(suiteGroupFile(p.root, prepared.directory, { ...modern, id: digest(modern) }, suite)), 'group-audit.json')
  assert.equal(path.basename(suiteGroupFile(p.root, prepared.directory, { ...legacy, id: '0'.repeat(64) }, suite)), 'group-audit.json')
  for (const code of [
    'export function executionMatrix(plan) { return [] } // new Set(plan.suites.map((s) => s.runner))',
    'const Set = fake;\n' + routing,
    'globalThis["Se" + "t"] = fake;\n' + routing,
    routing.replace('({ group, runner: group })', '({ group, group: "audit" })'),
    routing.replace('(s) => s.runner', '(s) => "audit"')
  ]) {
    p.write('scripts/lib/ios-ci-plan.mjs',code)
    const changed = {...body,source:{...body.source,commit:p.commit()}}
    assert.equal(path.basename(suiteGroupFile(p.root,prepared.directory,{...changed,id:digest(changed)},suite)), 'group-audit.json')
  }
})

test('旧审计按原始整份输入证明后缩小消费范围，不追认损坏原件或变化的依赖', t => {
  const p = fixture(t), prepared = prepare(p, 'dependency-audit', 'legacy-audit-input'), { id, measurementFormat, ...body } = prepared.plan
  const legacy = { ...body, id: digest(body) }, before = JSON.stringify(legacy)
  p.write('scripts/tests/new.test.mjs', '// unrelated new tooling')
  assert.doesNotThrow(() => assertMeasuredPlan(p.root,legacy,'dependency-audit'))
  assert.equal(JSON.stringify(legacy),before)
  const corrupt = { ...body, measurementInput:'f'.repeat(64) }
  assert.throws(() => assertMeasuredPlan(p.root,{...corrupt,id:digest(corrupt)},'dependency-audit'), /完整重现/)
  p.write('scripts/lib/ios-audit.mjs', '// changed audit queries')
  assert.throws(() => assertMeasuredPlan(p.root,legacy,'dependency-audit'), /实际依赖/)
  fs.unlinkSync(path.join(p.root,'scripts/lib/ios-audit.mjs'))
  const lock = JSON.parse(fs.readFileSync(path.join(p.root,'app/package-lock.json')))
  lock.packages['node_modules/example'].version = '9.0.0'
  p.write('app/package-lock.json',lock)
  assert.throws(() => assertMeasuredPlan(p.root,legacy,'dependency-audit'), /实际依赖/)
})

test('审计跨目录复用保留较新的失败和未完成，不被旧成功或无关输入遮蔽', t => {
  const p = fixture(t), time = Date.now()-2000
  const writeProof = (prepared, startedAt, status = 'passed') => writeAuditProof(p, prepared, startedAt, { status })
  const original = prepare(p,'dependency-audit','audit-old-success')
  writeProof(original,time)
  const consume = () => validateSuiteEvidence(p.root,original.directory,original.plan,original.plan.suites[0],{reuse:true})
  assert.doesNotThrow(consume)
  const originalBytes = fs.readFileSync(path.join(original.directory,'dependency-audit/receipt.json'))
  const later = prepare(p,'dependency-audit','audit-new-attempt')
  for (const status of ['failed','cancelled','running']) {
    writeProof(later,time+100,status)
    assert.throws(consume,/较新的失败、取消或未完成/)
  }
  fs.unlinkSync(path.join(later.directory,'dependency-audit/receipt.json'))
  assert.throws(consume,/较新的失败、取消或未完成/)
  writeProof(later,time+100)
  p.write(path.relative(p.root,later.directory)+'/dependency-audit/audit.json',{status:'failed',findings:[{id:'new-vulnerability'}]})
  assert.throws(consume,/较新审计原报告/)
  writeProof(later,time+100)
  assert.doesNotThrow(consume)
  const lock = fs.readFileSync(path.join(p.root,'app/package-lock.json'),'utf8'), changed = JSON.parse(lock)
  changed.packages['node_modules/example'].version = '9.0.0'
  p.write('app/package-lock.json',changed)
  const unrelated = prepare(p,'dependency-audit','audit-other-input')
  writeProof(unrelated,time+200,'failed')
  p.write('app/package-lock.json',lock)
  assert.doesNotThrow(consume)
  fs.writeFileSync(path.join(unrelated.directory,'dependency-audit/receipt.json'),'{broken unrelated receipt')
  assert.doesNotThrow(consume,'原计划证明输入无关时隔离损坏记录')
  assert.deepEqual(fs.readFileSync(path.join(original.directory,'dependency-audit/receipt.json')),originalBytes)
})

test('并发审计屏障：先开始后失败、取消、未完成及外层失败必须由失败后开始的成功修复', t => {
  const p = fixture(t), time = Date.now() - 2000
  const a = prepare(p, 'dependency-audit', 'concurrent-a'), b = prepare(p, 'dependency-audit', 'concurrent-b')
  writeAuditProof(p, b, time + 100, { completedAt: time + 200 })
  const consume = () => validateSuiteEvidence(p.root, b.directory, b.plan, b.plan.suites[0], { reuse: true })
  const bytes = fs.readFileSync(path.join(b.directory, 'dependency-audit/receipt.json'))
  for (const status of ['failed', 'cancelled', 'running']) {
    writeAuditProof(p, a, time, { status, completedAt: time + 300 })
    assert.throws(consume, /较新的失败、取消或未完成/)
  }
  fs.unlinkSync(path.join(a.directory, 'dependency-audit/receipt.json'))
  assert.throws(consume, /较新的失败、取消或未完成/, '仅有执行组的未完成尝试也须拦截')
  writeAuditProof(p, a, time, { completedAt: time + 50, groupStatus: 'running' })
  assert.throws(consume, /较新的失败、取消或未完成/)
  writeAuditProof(p, a, time, { completedAt: time + 50, groupStatus: 'failed', groupCompletedAt: time + 300 })
  assert.throws(consume, /较新的失败、取消或未完成/, '外层失败时间晚于成功开始，叶子绿色不能修复')
  writeAuditProof(p, a, time, { status: 'failed', completedAt: time + 150 })
  assert.throws(consume, /较新的失败、取消或未完成/, '成功完成更晚，但实际开始早于失败，仍不能修复')
  writeAuditProof(p, a, time, { status: 'failed', completedAt: time + 100 })
  assert.throws(consume, /较新的失败、取消或未完成/, '时间相同不能证明在失败后开始')
  writeAuditProof(p, a, time, { status: 'failed', completedAt: time + 99 })
  assert.doesNotThrow(consume, '真正开始于失败之后的完整成功可以修复')
  fs.unlinkSync(path.join(a.directory, 'dependency-audit/receipt.json'))
  assert.doesNotThrow(consume, '缺失叶子的已结束失败组也只能由结束后开始的成功修复')
  const relative = path.relative(p.root, a.directory)
  p.write(relative + '/group-audit.json', { plan: a.plan.id, startedAt: time, status: 'failed' })
  assert.throws(consume, /较新的失败、取消或未完成/, '缺少历史失败结束时间不能推定修复')
  writeAuditProof(p, a, time, { completedAt: time + 300 })
  assert.doesNotThrow(consume, '并发完整成功不产生失败屏障')
  assert.deepEqual(fs.readFileSync(path.join(b.directory, 'dependency-audit/receipt.json')), bytes)
  const future = prepare(p, 'dependency-audit', 'concurrent-future')
  writeAuditProof(p, future, Date.now() + 1000)
  assert.throws(() => validateSuiteEvidence(p.root, future.directory, future.plan, future.plan.suites[0]), /审计时间无效/)
})

test('新审计仅承接已结束旧终态，不复用无法重建的旧输入或丢弃并发屏障', t => {
  const p = fixture(t), time = Date.now() - 2000
  p.write('scripts/lib/ios-ci-plan.mjs', 'export function executionMatrix(plan) { return { include: [...new Set(plan.suites.map((s) => s.runner))].map(group => ({ group, runner: group })) } }')
  p.commit()
  const prepared = prepare(p, 'dependency-audit', 'old-unreconstructable-audit')
  const { id, measurementFormat, ...body } = prepared.plan
  // 原计划保留自洽摘要，但整份输入不能由提交重建；它不能作为成功来源复用。
  const legacyBody = { ...body, measurementInput: 'f'.repeat(64) }
  const legacy = { ...prepared, plan: { ...legacyBody, id: digest(legacyBody) } }
  const relative = path.relative(p.root, legacy.directory)
  p.write(relative + '/ci-plan.json', legacy.plan)
  assert.throws(() => assertMeasuredPlan(p.root, legacy.plan, 'dependency-audit'), /完整重现/)
  const current = prepare(p, 'dependency-audit', 'current-complete-audit')
  writeAuditProof(p, current, time + 100, { completedAt: time + 200 })
  const consume = () => validateSuiteEvidence(p.root, current.directory, current.plan, current.plan.suites[0], { reuse: true })
  for (const status of ['passed', 'failed', 'cancelled']) {
    writeAuditProof(p, legacy, time, { status, completedAt: time + 99 })
    const receipt = fs.readFileSync(path.join(legacy.directory, 'dependency-audit/receipt.json'))
    assert.doesNotThrow(consume, status + ' 的已结束旧终态由之后实际开始的新审计承接')
    assert.deepEqual(fs.readFileSync(path.join(legacy.directory, 'dependency-audit/receipt.json')), receipt)
  }
  writeAuditProof(p, legacy, time, { completedAt: time + 99 })
  fs.unlinkSync(path.join(legacy.directory, 'group-audit.json'))
  p.write(relative + '/group-linux.json', { plan: legacy.plan.id, status: 'passed', startedAt: time })
  assert.doesNotThrow(consume, '已证明旧 Linux 分组的成功终态保留原结束时间例外')
  p.write(relative + '/group-audit.json', { plan: legacy.plan.id, status: 'failed', startedAt: time, completedAt: time + 99 })
  fs.unlinkSync(path.join(legacy.directory, 'dependency-audit/receipt.json'))
  assert.doesNotThrow(consume, '已结束但叶子丢失的旧组仍可由之后的新完整审计承接')
  for (const options of [
    { status: 'running', completedAt: time + 99 },
    { status: 'failed', completedAt: time + 100 },
    { status: 'cancelled', completedAt: time + 300 },
    { completedAt: time + 99, groupStatus: 'running' },
    { completedAt: time + 99, groupStatus: 'failed', groupCompletedAt: time + 300 }
  ]) {
    writeAuditProof(p, legacy, time, options)
    assert.throws(consume, /完整重现|未完成/, JSON.stringify(options))
  }
  for (const mutate of [
    (leaf, group) => { delete group.completedAt; group.status = 'failed' },
    (leaf, group) => { group.completedAt = leaf.completedAt - 1 },
    leaf => { leaf.completedAt = leaf.startedAt - 1 },
    leaf => { leaf.source = { ...leaf.source, commit: 'a'.repeat(40) } },
    leaf => { leaf.definition = '0'.repeat(64) }
  ]) {
    writeAuditProof(p, legacy, time, { status: 'failed', completedAt: time + 99 })
    const leafFile = path.join(legacy.directory, 'dependency-audit/receipt.json')
    const groupFile = path.join(legacy.directory, 'group-audit.json')
    const leaf = JSON.parse(fs.readFileSync(leafFile)), group = JSON.parse(fs.readFileSync(groupFile))
    mutate(leaf, group)
    p.write(path.relative(p.root, leafFile), leaf)
    p.write(path.relative(p.root, groupFile), group)
    assert.throws(consume, /完整重现|未完成/, '终态时间或归属不完整不得承接')
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(legacy.directory, 'ci-plan.json'))), legacy.plan)
})

test('最终汇总复用完整专项且保留原时间、原件和终态绑定', async t => {
  const p = fixture(t), original = prepare(p, 'secrets', 'original')
  await executeGroup(p.root, original.directory, 'linux')
  const sourceFile = path.join(original.directory, 'secrets/receipt.json')
  const sourceBytes = fs.readFileSync(sourceFile), receipt = JSON.parse(sourceBytes)
  const final = prepare(p, 'final', 'final-reference')
  const suite = final.plan.suites.find(item => item.name === 'secrets')
  const copied = aggregateSuiteReference(p.root, final.directory, final.plan, suite, original.directory)
  p.write(path.relative(p.root, final.directory) + '/group-linux.json', { plan: final.plan.id, status: 'passed' })
  assert.equal(copied.startedAt, receipt.startedAt)
  assert.equal(copied.completedAt, receipt.completedAt)
  assert.deepEqual(fs.readFileSync(sourceFile), sourceBytes)
  assert.doesNotThrow(() => validateSuiteEvidence(p.root, final.directory, final.plan, suite, { reuse: true }))
  p.write(path.relative(p.root, original.directory) + '/group-linux.json', { plan: original.plan.id, status: 'failed' })
  assert.throws(() => validateSuiteEvidence(p.root, final.directory, final.plan, suite, { reuse: true }), /原件/)
  p.write(path.relative(p.root, original.directory) + '/group-linux.json', { plan: original.plan.id, status: 'passed' })
  assert.throws(() => validateSuiteEvidence(p.root, final.directory, final.plan, suite, { reuse: true }), /原件/)
})

test('最终汇总不能把汇总时间或伪造报告替换原专项，也不接受嵌套汇总', async t => {
  const p = fixture(t), original = prepare(p, 'secrets', 'original')
  await executeGroup(p.root, original.directory, 'linux')
  const final = prepare(p, 'final', 'final-reference')
  const suite = final.plan.suites.find(item => item.name === 'secrets')
  const copied = aggregateSuiteReference(p.root, final.directory, final.plan, suite, original.directory)
  p.write(path.relative(p.root, final.directory) + '/group-linux.json', { plan: final.plan.id, status: 'passed' })
  const file = path.relative(p.root, final.directory) + '/secrets/receipt.json'
  p.write(file, { ...copied, startedAt: copied.startedAt + 1, completedAt: copied.completedAt + 1 })
  assert.throws(() => validateSuiteEvidence(p.root, final.directory, final.plan, suite, { reuse: true }), /范围、时间或报告/)
  p.write(file, copied)
  const second = prepare(p, 'final', 'second')
  assert.throws(() => aggregateSuiteReference(p.root, second.directory, second.plan, suite, final.directory), /嵌套/)
  const log = path.join(final.directory, 'secrets/secrets.log')
  fs.writeFileSync(log, 'forged report')
  copied.reports[0].hash = digest(fs.readFileSync(log))
  p.write(file, copied)
  assert.throws(() => validateSuiteEvidence(p.root, final.directory, final.plan, suite, { reuse: true }), /范围、时间或报告/)
})

test('最终汇总缺少完整专项时拒绝发布，不拿局部结果冒充完整候选', async t => {
  const p = fixture(t), original = prepare(p, 'secrets', 'original')
  await executeGroup(p.root, original.directory, 'linux')
  const output = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-final-missing', true)
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform'), actions = process.env.GITHUB_ACTIONS
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  delete process.env.GITHUB_ACTIONS
  t.after(() => {
    Object.defineProperty(process, 'platform', descriptor)
    if (actions === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = actions
  })
  // Recreate the source under the same host identity on Linux too.
  const receiptFile = path.join(original.directory, 'secrets/receipt.json')
  const receipt = JSON.parse(fs.readFileSync(receiptFile))
  fs.writeFileSync(receiptFile, JSON.stringify({ ...receipt, platform: 'darwin', measurementHost: measurementHost() }))
  assert.throws(() => assembleFinalResult(p.root, output, [original.directory]), /唯一完整专项来源/)
  assert.deepEqual(fs.readdirSync(output), [])
  assert.throws(() => assembleFinalResult(p.root, output, [original.directory, original.directory]), /不重复/)
  process.env.GITHUB_ACTIONS = 'true'
  assert.throws(() => assembleFinalResult(p.root, output, [original.directory]), /原 macOS/)
})

test('标准完整原生登记保留原始输入和时间，新失败不能被旧成功覆盖', () => {
  const now = Date.now(), input = 'a'.repeat(64)
  const prerequisite = { status: 'passed', inputHash: input, commonChecks: { input } }
  const result = { mode: 'ios-smoke', status: 'passed', inputHash: input,
    startedAt: now - 100, finishedAt: now - 50,
    commonReuse: { sourceResult: JSON.stringify(prerequisite) } }
  assert.doesNotThrow(() => assertFullRegistrationBinding(result, prerequisite, structuredClone(result)))
  const touch = { ...result, mode: 'ios-touch' }
  assert.doesNotThrow(() => assertFullRegistrationBinding(touch, prerequisite, structuredClone(touch)))
  assert.throws(() => assertFullRegistrationBinding(touch, prerequisite, touch,
    [{ mode: 'ios-touch', startedAt: now - 40, status: 'failed' }]), /后续失败/)
  for (const changed of [
    { ...result, status: 'failed' }, { ...result, status: 'running' },
    { ...result, cancelled: true }, { ...result, failure: { stage: 'test' } },
    { ...result, inputHash: 'b'.repeat(64) }, { ...result, finishedAt: result.startedAt },
    { ...result, finishedAt: now + 10000 }
  ]) assert.throws(() => assertFullRegistrationBinding(changed, prerequisite, changed))
  assert.throws(() => assertFullRegistrationBinding(result, { ...prerequisite, status: 'failed' }, result))
  assert.throws(() => assertFullRegistrationBinding(result, prerequisite, { ...result, finishedAt: now - 1 }))
  for (const status of ['failed', 'running'])
    assert.throws(() => assertFullRegistrationBinding(result, prerequisite, result,
      [{ mode: 'ios-smoke', startedAt: now - 40, status }]), /后续失败/)
  assert.throws(() => assertFullRegistrationBinding(result, prerequisite, result,
    [{ mode: 'ios-smoke', startedAt: now - 40, status: 'passed', cancelled: true }]), /后续失败/)
  assert.throws(() => assertFullRegistrationBinding(result, prerequisite, result,
    [{ mode: 'ios-smoke', status: 'failed' }]), /权威登记损坏/)
  assert.doesNotThrow(() => assertFullRegistrationBinding(result, prerequisite, result,
    [{ mode: 'ios-smoke', startedAt: now - 200, status: 'failed' }]))
})

test('标准完整原生登记拒绝损坏前置和新失败，拒绝后不发布或改写原件', t => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const actions = process.env.GITHUB_ACTIONS
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  delete process.env.GITHUB_ACTIONS
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    if (actions === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = actions
  })
  const p = fixture(t), now = Date.now(), input = 'a'.repeat(64)
  const { directory: reference, plan } = prepare(p, 'native-sqlite', 'reference')
  const suite = plan.suites.find(s => s.name === 'native-sqlite')
  const prerequisite = { status: 'passed', inputHash: input, commonChecks: { input } }
  const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-full-proof')
  const result = { run, mode: 'ios-smoke', status: 'passed', inputHash: input,
    startedAt: now - 100, finishedAt: now - 50,
    commonReuse: { sourceResult: JSON.stringify(prerequisite), run: '.local/ios/tmp/ai-agent/ios-command-source' } }
  const writeState = later => p.write('.local/ios/tmp/ai-agent/ios-verification-state.json',
    { history: [result, ...later] })
  p.write(path.relative(p.root, run) + '/result.json', result)
  const precondition = 'native-sqlite/reports/precondition.json'
  p.write(path.relative(p.root, reference) + '/' + precondition, prerequisite)
  const receipt = { plan: plan.id, suite: suite.name, definition: digest(suite), source: plan.source,
    platform: process.platform, node: process.version, measurementHost: measurementHost(),
    reports: [{ path: 'reports/precondition.json', role: 'precondition', primary: true,
      hash: digest(Buffer.from(JSON.stringify(prerequisite))) }] }
  p.write(path.relative(p.root, reference) + '/native-sqlite/receipt.json', receipt)
  const original = fs.readFileSync(path.join(run, 'result.json'))
  const originalPlan = fs.readFileSync(path.join(reference, 'ci-plan.json'))
  writeState([{ mode: 'ios-smoke', status: 'running', startedAt: now - 40 }])
  const output = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-import-blocked', true)
  process.env.GITHUB_ACTIONS = 'true'
  assert.throws(() => registerFullResult(p.root, output, reference, run), /原 macOS 本机登记/)
  delete process.env.GITHUB_ACTIONS
  assert.throws(() => registerFullResult(p.root, output, reference, run), /后续失败/)
  assert.equal(fs.existsSync(path.join(output, 'ci-plan.json')), false)
  writeState([])
  p.write(path.relative(p.root, reference) + '/' + precondition, { ...prerequisite, status: 'failed' })
  assert.throws(() => registerFullResult(p.root, output, reference, run), /前置原件已变化/)
  assert.equal(fs.existsSync(path.join(output, 'native-sqlite')), false)
  assert.deepEqual(fs.readFileSync(path.join(run, 'result.json')), original)
  assert.deepEqual(fs.readFileSync(path.join(reference, 'ci-plan.json')), originalPlan)
})

test('键盘前置调试不能冒充业务 CI 套件', () => {
  for (const scenario of ['keyboard-ready','income-note','income-note-after-save']) {
    const r = JSON.parse(fs.readFileSync(path.join(repository, 'config/ios-ci.json'), 'utf8'))
    r.suites['ui-entry'].scenario = scenario
    assert.throws(() => registry(repository, r), /CI 套件定义无效/, scenario)
  }
})

async function waitForProcessState(condition) {
  const until = Date.now() + 3500
  while (!condition()) {
    if (Date.now() >= until) throw new Error('controlled process did not reach expected state')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
function isRunningProcess(pid) {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' })
  return result.status === 0 && !result.stdout.trim().startsWith('Z')
}
function killOwnedGroup(pid, { signal = process.kill, snapshot = () =>
  spawnSync('ps', ['-axo', 'pgid=,stat='], { encoding: 'utf8' }) } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return
  try { signal(-pid, 'SIGKILL') } catch (error) {
    if (error.code === 'ESRCH') return
    if (error.code === 'EPERM') {
      // Darwin can retain an empty/zombie-only group after the asserted exit.
      // Never swallow a permission error for live members or an unknown snapshot.
      const result = snapshot()
      const rows = typeof result.stdout === 'string' ? result.stdout.trim().split('\n').filter(Boolean) : undefined
      if (result.status === 0 && !result.error && rows?.every(row => /^\s*\d+\s+\S+\s*$/.test(row)) &&
          !rows.some(row => {
            const [group, state] = row.trim().split(/\s+/)
            return Number(group) === pid && !state.startsWith('Z')
          })) return
    }
    throw error
  }
}

test('受管测试收尾仅容忍已无存活成员的 EPERM，真实权限或快照失败仍保留', () => {
  const denied = Object.assign(new Error('controlled EPERM'), { code: 'EPERM' })
  const signal = () => { throw denied }
  for (const stdout of ['', ' 91 Z\n 42 S\n'])
    assert.doesNotThrow(() => killOwnedGroup(91, { signal, snapshot: () => ({ status: 0, stdout }) }))
  for (const result of [{ status: 0, stdout: '91 S\n' }, { status: 1, stdout: '' },
    { status: 0, stdout: 'unknown' }, { status: 0 }, { status: 0, stdout: '', error: new Error('ps failed') }])
    assert.throws(() => killOwnedGroup(91, { signal, snapshot: () => result }), error => error === denied)
  assert.doesNotThrow(() => killOwnedGroup(91, { signal: () => { throw Object.assign(new Error(), { code: 'ESRCH' }) },
    snapshot: () => { throw new Error('must not read ps') } }))
})

/** 取消验收从 abort 前计时，命令终态和 PID 退出共用截止点，不能等执行超时兜底。 */
async function abortAndWait(controller, outcome, pid) {
  const started=performance.now(), budget=3500
  const expired=()=>Object.assign(new Error('取消后 3500 毫秒内未完成命令终态和进程退出'),{code:'TEST_CANCEL_DEADLINE'})
  const checkDeadline=()=>{if(performance.now()-started>=budget)throw expired()}
  let timer
  try {
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(expired()),budget)})
    controller.abort()
    const result=await Promise.race([outcome,deadline])
    // abort 的同步监听可能阻塞事件循环；迟到结果不能抢在定时回调前冒充按时完成。
    checkDeadline()
    assert.equal(result.status,'rejected','取消必须拒绝命令，不能接纳成功终态')
    while(isRunningProcess(pid)) {
      checkDeadline()
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    checkDeadline()
    return result.error
  }finally{clearTimeout(timer)}
}

/** 正反例共用真实命令及取消判据；故障仅作用于本次 signal，收尾只杀自己的独立组。 */
async function cancelReadyCommand(p,label,{cleanupGraceMs,ignoreAbort=false}={}) {
  const controller=new AbortController(),ready=path.join(p.root,label+'.pid')
  let ignored=0,pid
  if(ignoreAbort) {
    const subscribe=controller.signal.addEventListener
    controller.signal.addEventListener=function(type,...args) {
      if(type==='abort'){ignored++;return}
      return subscribe.call(this,type,...args)
    }
  }
  const outcome=runCommand(p.root,process.execPath,['-e',`require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000)`],
    path.join(p.root,label+'.log'),10000,{signal:controller.signal,...(cleanupGraceMs===undefined?{}:{cleanupGraceMs})})
    .then(value=>({status:'fulfilled',value}),error=>({status:'rejected',error}))
  try {
    await waitForProcessState(()=>fs.existsSync(ready))
    pid=Number(fs.readFileSync(ready))
    if(ignoreAbort)assert.equal(ignored,1,'必须实际屏蔽 runCommand 的取消监听')
    return {error:await abortAndWait(controller,outcome,pid),controller}
  }finally{
    controller.abort()
    // 截止失败后先结束受控子进程，再等待命令收尾，避免又等到 10 秒执行超时。
    if(pid===undefined && fs.existsSync(ready))pid=Number(fs.readFileSync(ready))
    killOwnedGroup(pid)
    await outcome
  }
}

test('CI 必需阶段逐项缺失、错误阶段、原始日志缺失及无构建成功信号均拒绝，合法模式不误拦', () => {
  for (const mode of ['common', 'ios-build', 'ios-smoke', 'ios-touch']) {
    const phases = requiredModePhases(mode).map(([stage, coverage, basename], i) => ({
      stage, coverage: [coverage], status: 'passed', log: basename ?? 'phase-' + i,
      startedAt: 100 + i * 10, finishedAt: 101 + i * 10,
      expectedFailure: Boolean(basename?.startsWith('interruption-'))
    }))
    const logs = new Map(phases.map((p) => [p.log, '** TEST BUILD SUCCEEDED **\nphase completed\n']))
    for (const phase of phases.filter(p => p.stage === 'test' && /^recovery-/.test(p.log))) {
      const name = phase.coverage[0].slice('recovery/'.length)
      logs.set(phase.log, `LEDGER_PROCESS_INTERRUPTION_RECOVERED ${name}\nTest Case '-[NativeTests.NativeSqliteTests testRecoverProcessInterruption]' passed\nExecuted 1 test, with 0 failures\n** TEST EXECUTE SUCCEEDED **\n`)
    }
    const raw = (file) => {
      if (!logs.has(file)) throw new Error('missing raw log')
      return logs.get(file)
    }
    assert.doesNotThrow(() => assertModePhases(mode, phases, raw), mode)
    for (const missing of phases) {
      assert.throws(() => assertModePhases(mode, phases.filter((p) => p !== missing), raw), /必需阶段/)
      assert.throws(() => assertModePhases(mode, phases.map((p) => p === missing ? { ...p, stage: 'other' } : p), raw), /必需阶段/)
      const saved = logs.get(missing.log)
      logs.delete(missing.log)
      assert.throws(() => assertModePhases(mode, phases, raw), /missing raw log/)
      logs.set(missing.log, saved)
    }
    assert.throws(() => assertModePhases(mode, phases.map((p, i) => i ? p : { ...p, status: 'running' }), raw), /未完整/)
    const native = phases.find((p) => p.coverage[0].startsWith('native-build/'))
    if (native) {
      logs.set(native.log, 'command started but no build completed')
      assert.throws(() => assertModePhases(mode, phases, raw), /构建缺少实际成功/)
    }
  }
})

test('CI 启动入口与共享消费者选择必要专项，测试文件和局部产品控件不扩大到完整触摸', (t) => {
  const r = registry(fixture(t).root)
  const selected = (file) => selectSuites(r, 'change', [file]).map((s) => s.name)
  for (const file of ['app/index.html', 'app/src/main.ts', 'app/src/stores/bootstrap.ts']) {
    const names = selected(file)
    assert.ok(names.includes('native-sqlite') && names.includes('ui-dictionary-0'), file)
    assert.ok(!names.includes('touch') && !names.includes('ui-reports'), file)
  }
  // 根组件还装配缓存、路由出口、全局撤销和通知；不能将它降为仅首屏启动检查。
  const root = selected('app/src/App.vue')
  for (const suite of ['native-sqlite', 'ui-dictionary-0', 'ui-entry', 'ui-personal',
    'ui-query', 'ui-reports', 'ui-lifecycle']) assert.ok(root.includes(suite), 'App.vue/' + suite)
  assert.ok(!root.includes('touch'))
  for (const name of ['AnchoredDropdown', 'ComboboxField', 'DictionaryCombobox', 'AppStateBlock', 'AppAsyncRegion', 'AppRequestError', 'CachedPageView', 'AppToast', 'FormField', 'AppDrawer']) {
    const names = selected(`app/src/components/${name}.vue`)
    for (const suite of ['ui-entry', 'ui-personal', 'ui-query', 'ui-reports', 'ui-dictionary-0'])
      assert.ok(names.includes(suite), name + '/' + suite)
    assert.ok(!names.includes('touch'))
  }
  for (const name of ['ProductCombobox', 'NameSuggestionCombobox'])
    assert.deepEqual(selected(`app/src/components/${name}.vue`), ['secrets', 'app-common', 'ui-entry', 'ui-personal', 'scale-10000', 'scale-100000', 'workflow-quality'])
  assert.deepEqual(selected('app/src/components/DictionaryFilterPicker.vue'), ['secrets', 'app-common', 'ui-query', 'ui-reports', 'ui-report-dimensions', 'scale-10000', 'scale-100000', 'workflow-quality'])
  assert.deepEqual(selected('app/src/components/ComboboxField.spec.ts'), ['secrets', 'app-common', 'workflow-quality'])
  assert.deepEqual(selected('app/src/stores/bootstrap.spec.ts'), ['secrets', 'app-common', 'workflow-quality'])
})

test('T14 单测变更不触发原生交互专项，实现和混合变更仍选中',t => {
  const r = registry(fixture(t).root)
  const selected = files => selectSuites(r,'change',files).map(s => s.name)
  for (const file of ['app/src/platform/textScale','app/src/platform/appearance','app/src/composables/useKeyboardViewport']) {
    assert.deepEqual(selected([file+'.spec.ts']),['secrets','app-common', 'workflow-quality'],file)
    assert.ok(selected([file+'.ts']).includes('ui-ios-interaction'),file)
    assert.ok(selected([file+'.spec.ts',file+'.ts']).includes('ui-ios-interaction'),file)
  }
})

test('CI 脚本报告拒绝 TODO、非法/重复/错误平台跳过及计数缺口，保留登记的 Linux 缺口', (t) => {
  const p = fixture(t), allowed = registry(p.root).scriptSkips.linux[0]
  const report = (names = [], todo = 0) =>
    names.map((name, i) => `ok ${i + 2} - ${name} # SKIP`).join('\n') +
    `\n# tests ${1 + names.length + todo}\n# pass 1\n# fail 0\n# cancelled 0\n# skipped ${names.length}\n# todo ${todo}\n`
  for (const platform of ['linux', 'darwin']) {
    assert.doesNotThrow(() => assertScriptReport(p.root, report(), platform))
    assert.throws(() => assertScriptReport(p.root, report([], 1), platform), /TODO/)
    assert.throws(() => assertScriptReport(p.root, report(['unregistered']), platform), /跳过/)
    assert.throws(() => assertScriptReport(p.root, report([allowed, allowed]), platform), /跳过/)
    assert.throws(() => assertScriptReport(p.root, report().replace('# tests 1', '# tests 2'), platform), /计数/)
    assert.throws(() => assertScriptReport(p.root, report() + '# pass 1\n', platform), /计数/)
  }
  assert.doesNotThrow(() => assertScriptReport(p.root, report([allowed]), 'linux'))
  assert.throws(() => assertScriptReport(p.root, report([allowed]), 'darwin'), /跳过/)
  assert.throws(() => assertScriptReport(p.root, report([allowed]).replace(/^ok .+\n/m, ''), 'linux'), /跳过/)
  const policy = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-ci.json')))
  policy.scriptSkips.linux.push(allowed)
  p.write('config/ios-ci.json', policy)
  assert.throws(() => registry(p.root), /跳过登记/)
})

test('CI 同源局部脚本回执也核验实际报告，TODO 和非法跳过不能成为完整验收的前置证据', (t) => {
  const p = fixture(t)
  p.write('scripts/tests/ios-only.test.mjs', "import {test} from 'node:test';test('actual',()=>{});\n")
  const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-check-proof')
  const definition = checkDefinition(p.root, run, 'script-tests')
  const hash = 'a'.repeat(64)
  p.write(path.relative(p.root, path.join(run, 'result.json')), {
    scope: 'partial', status: 'passed', check: 'script-tests', inputHash: hash,
    coverage: definition.coverage, options: {}, completedAt: Date.now(),
    command: { program: path.basename(definition.program), args: definition.args, exit: 0 }
  })
  const passed = '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  const log = p.write(path.relative(p.root, path.join(run, 'check.log')), passed)
  assert.doesNotThrow(() => requireEvidence(p.root, run, hash))
  const resultFile=path.relative(p.root,path.join(run,'result.json'))
  const valid=JSON.parse(fs.readFileSync(path.join(run,'result.json')))
  for(const invalid of ['caller-verified-input','a'.repeat(63)]) {
    p.write(resultFile,{...valid,inputHash:invalid})
    assert.throws(()=>requireEvidence(p.root,run,invalid),/版本不符/)
  }
  p.write(resultFile,valid)
  fs.writeFileSync(log, passed.replace('# tests 1', '# tests 2').replace('# todo 0', '# todo 1'))
  assert.throws(() => requireEvidence(p.root, run, hash), /TODO/)
  fs.writeFileSync(log, 'ok 2 - unregistered # SKIP\n' + passed.replace('# tests 1', '# tests 2').replace('# skipped 0', '# skipped 1'))
  assert.throws(() => requireEvidence(p.root, run, hash), /跳过/)
})

test('CI Linux 登记的 macOS 专用跳过与真实 TAP 用例名称一致，不误拦合法平台报告', (t) => {
  const p = fixture(t), names = registry(p.root).scriptSkips.linux
  const override = p.write('.local/linux-platform.mjs', "Object.defineProperty(process,'platform',{value:'linux'});\n")
  const sentinel = p.write('.local/sentinel.test.mjs', "import {test} from 'node:test';test('linux sentinel',()=>{});\n")
  const pattern = [...names, 'linux sentinel'].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  // 只读取并跳过已登记的 Mac 用例，外加一条纯 Node 哨兵；不执行其原生 CLI 测试体。
  const result = spawnSync(process.execPath, ['--import', override, '--test', '--test-reporter=tap',
    '--test-name-pattern', pattern, path.join(repository, 'scripts/tests/ios-verification.test.mjs'), sentinel],
  { encoding: 'utf8', env })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, new RegExp('^# skipped ' + names.length + '$', 'm'))
  assert.doesNotThrow(() => assertScriptReport(p.root, result.stdout, 'linux'))
})
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-ci-test-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root,
      encoding: 'utf8'
    }).trim()
  git('init', '-q')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  write('.gitignore', '.local/\nnode_modules/\n')
  write('scripts/lib/ios-local-partials.mjs', "export { partialMeasurement, registerPartial } from './ios-local-measurement.mjs'\n")
  write('scripts/lib/ios-local-measurement.mjs','export function partialMeasurement() {}\nexport function registerPartial() {}\n')
  write('config/ios-ci.json', fs.readFileSync(path.join(repository, 'config/ios-ci.json'), 'utf8'))
  write(
    'app/ios/App/UITests/DictionaryTouchTests.swift',
    fs.readFileSync(path.join(repository, 'app/ios/App/UITests/DictionaryTouchTests.swift'), 'utf8')
  )
  write('app/ios/App/NativeTests/NativeSqliteTests.swift',
    fs.readFileSync(path.join(repository, 'app/ios/App/NativeTests/NativeSqliteTests.swift'), 'utf8'))
  write('scripts/check-secrets.sh', '#!/bin/sh\nprintf "SECRET_CHECK_EXECUTED\\n"\n')
  write('app/package-lock.json', {
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture' },
      'node_modules/example': { version: '1.0.0' },
      'node_modules/alias': { name: 'real-package', version: '2.0.0' }
    }
  })
  write(swiftLock, {
    version: 3,
    pins: [
      {
        identity: 'swift-example',
        location: 'https://github.com/example/swift.git',
        state: { revision: 'a'.repeat(40), version: '1.2.0' }
      }
    ]
  })
  const commit = () => {
    git('add', '.')
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const base = commit()
  return { root, write, git, commit, base }
}
function hashableFixture(t) {
  const p = fixture(t)
  for (const name of ['app/src', 'app/native-tests', 'app/test-support', 'app/public'])
    fs.mkdirSync(path.join(p.root, name), { recursive: true })
  for (const file of [...controlInputs, 'app/capacitor.config.ts', 'app/vite.config.ts',
    'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs'])
    if (!fs.existsSync(path.join(p.root, file))) p.write(file, '')
  p.write('app/package.json', { name: 'fixture' })
  return p
}
function prepare(p, profile = 'secrets', suffix = 'result', range) {
  const plan = createPlan(p.root, profile, range)
  const directory = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-' + suffix, true)
  fs.writeFileSync(path.join(directory, 'ci-plan.json'), JSON.stringify(plan))
  return { plan, directory }
}

function writeAuditProof(p, prepared, startedAt, { status = 'passed', completedAt = startedAt + 1,
  groupStatus = status, groupCompletedAt = completedAt } = {}) {
  const suite = prepared.plan.suites[0], relative = path.relative(p.root, prepared.directory)
  const inventory = auditDependencies(p.root), report = { status: 'passed', findings: [], checkedAt: new Date().toISOString(),
    count: inventory.dependencies.length, dependencies: inventory.dependencies.map(item => item.label) }
  p.write(relative + '/dependency-audit/audit.json', report)
  p.write(relative + '/dependency-audit/receipt.json', { schema: 1, plan: prepared.plan.id, suite: suite.name,
    definition: digest(suite), source: prepared.plan.source, node: process.version, platform: process.platform,
    measurementHost: measurementHost(), startedAt, completedAt, status, exit: status === 'passed' ? 0 : 1,
    reports: [{ path: 'audit.json', hash: digest(JSON.stringify(report)) }] })
  p.write(relative + '/group-audit.json', { plan: prepared.plan.id, startedAt, completedAt: groupCompletedAt, status: groupStatus })
}

function environmentSession(p,action='close') {
    const id='11111111-1111-4111-8111-111111111111',runId='22222222-2222-4222-8222-222222222222'
    const session=path.join(p.root,'.local/ios/tmp/ai-agent/ios-debug-fixture')
    const context=p.write('.local/ios/tmp/ai-agent/ios-debug-fixture/test-context.json',{
      kind:'ios-debug',schema:1,state:action==='close'?'closed':'open',appId:'com.mybill.offline',simulatorId:id,runId,name:'我的账单调试-'+runId})
    fs.chmodSync(context,0o600)
    const now=Date.now(),r={schema:3,startupMode:'bootstatus-b',tool:{program:'xcrun',prefix:['simctl'],mode:'sdk-wrapper'},scope:'environment',status:'passed',deviceState:'Booted',simulatorId:id,runId,
      initialDevice:{udid:id,name:'我的账单调试-'+runId,state:'Shutdown',isAvailable:true,deviceTypeIdentifier:'com.apple.CoreSimulator.SimDeviceType.iPhone-14-Pro-Max'},
      environment:JSON.stringify({sdk:'27.0',xcode:'Xcode 27.0',runtime:'TEST'}),budgetMs:120000,startedAt:now-5,completedAt:now,elapsedMs:5,commands:[
        {stage:'verify-device',program:'xcrun',status:'passed',pid:200501,startedAt:now-5,completedAt:now-2},
        {stage:'boot-ready',program:'xcrun',status:'passed',pid:200502,startedAt:now-2,completedAt:now}]}
    p.write('.local/ios/tmp/ai-agent/ios-debug-fixture/boot-readiness.json',r)
    const bootLog='Monitoring boot status for owned ('+id+').\nStatus=4294967295, isTerminal=YES, Elapsed=00:01.\n\tFinished\n'
    p.write('.local/ios/tmp/ai-agent/ios-debug-fixture/boot-status.log',bootLog)
    p.write('.local/ios/tmp/ai-agent/ios-debug-fixture/boot-lifecycle.json',{
      schema:1,action,status:'passed',runId,simulatorId:id,budgetMs:120000,startedAt:now,completedAt:now,durationMs:0,
      commands:(action==='close'?['delete']:['shutdown']).map(operation=>({operation,status:'passed',exit:0,pid:200503,program:'xcrun',startedAt:now,completedAt:now}))})
    return {session,id,runId,bootLog}
}

test('CI 新会话先预检再编译，失败不执行套件，成功后只关闭同一会话', async t => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value:'darwin' })
  try {
    for (const booted of [false,true]) {
      const p = fixture(t), {directory} = prepare(p,'app', 'boot-'+booted)
      const session = path.join(p.root,'.local/ios/tmp/ai-agent/ios-debug-controlled')
      const calls = []
      await assert.rejects(executeGroup(p.root,directory,'macos',{command:async (_root,_program,args) => {
        calls.push(args)
        if (args[2]==='create') {
          assert.deepEqual(args,['scripts/ios-app.sh','debug','create','--boot','--after-boot','suspend'])
          if (!booted) throw new Error('CONTROLLED_BOOT_FAILURE')
          return 'SESSION='+session+'\n'
        }
        if (args[2]==='suspend') {
          assert.deepEqual(args,['scripts/ios-app.sh','debug','suspend','--session',session]);return ''
        }
        if (args[2]==='close') {
          assert.deepEqual(args,['scripts/ios-app.sh','debug','close','--session',session])
          return ''
        }
        assert.ok(booted)
        throw new Error('CONTROLLED_AFTER_BOOT')
      }}), booted ? /CONTROLLED_AFTER_BOOT/ : /CONTROLLED_BOOT_FAILURE/)
      assert.equal(calls.length,booted?3:1)
      if (booted) {
        assert.deepEqual(calls[1],['scripts/ios-app.sh','ios-build'])
      }
      const result=JSON.parse(fs.readFileSync(path.join(directory,'group-macos.json')))
      assert.equal(result.status,'failed')
      assert.match(result.error,booted?/CONTROLLED_AFTER_BOOT/:/CONTROLLED_BOOT_FAILURE/)
      if (!booted) assert.equal(fs.existsSync(path.join(directory,'native-build')),false)
    }
  } finally {Object.defineProperty(process,'platform',original)}
})

test('CI 启动环境专项只运行新会话启动及关闭，拒绝旧回执和错误来源且不冒充 App 验收', async t => {
  const original=Object.getOwnPropertyDescriptor(process,'platform')
  Object.defineProperty(process,'platform',{value:'darwin'})
  try {
    const p=fixture(t), {directory}=prepare(p,'simulator-boot','environment')
    const {session,id,runId,bootLog}=environmentSession(p),calls=[]
    const command=async(_root,_program,args)=>{calls.push(args);return args[2]==='create'?'SESSION='+session+'\n':''}
    await executeGroup(p.root,directory,'macos',{command})
    assert.deepEqual(calls,[['scripts/ios-app.sh','debug','create','--boot','--after-boot','close']])
    assert.equal(reconcile(p.root,directory).status,'passed')
    assert.equal(reconcile(p.root,directory).completeCandidate,false)
    const receiptFile=path.join(directory,'simulator-boot/receipt.json'),reportFile=path.join(directory,'simulator-boot/environment.json')
    const originalReport=JSON.parse(fs.readFileSync(reportFile))
    for (const change of [v=>delete v.lifecycle,v=>v.lifecycle.status='running',v=>v.lifecycle.action='unknown',v=>{v.lifecycle.action='suspend';v.lifecycle.commands[0].operation='shutdown'},v=>v.lifecycle.commands.pop(),v=>v.lifecycle.simulatorId=runId,v=>v.lifecycle.commands[0].pid=0,v=>v.lifecycle.commands[0].program='wrong',v=>v.lifecycle.durationMs=120001,v=>v.lifecycle.startedAt=v.readiness.startedAt-1,v=>v.source.commit='0'.repeat(40),v=>v.readiness.status='failed',v=>v.readiness.deviceState='Shutdown',
      v=>delete v.readiness.initialDevice,v=>v.readiness.initialDevice.state='Booted',
      v=>v.readiness.initialDevice.udid=runId,v=>v.readiness.initialDevice.name='other',v=>delete v.readiness.tool,v=>v.readiness.commands[1].program='other-tool',v=>delete v.readiness.schema,v=>v.readiness.startupMode='split-boot',
      v=>v.readiness.commands.pop(),v=>v.readiness.commands[0].status='running',v=>v.readiness.commands[1].pid=0,
      v=>v.readiness.commands[1].startedAt=v.readiness.startedAt-1,
      v=>v.readiness.elapsedMs=120001,v=>v.readiness.scope='partial',v=>v.readiness.environment='{}',v=>v.readiness.completedAt=Date.now()+60000]) {
      const value=structuredClone(originalReport);change(value);fs.writeFileSync(reportFile,JSON.stringify(value))
      const receipt=JSON.parse(fs.readFileSync(receiptFile));receipt.reports.find(x=>x.path==='environment.json').hash=digest(fs.readFileSync(reportFile))
      fs.writeFileSync(receiptFile,JSON.stringify(receipt))
      assert.equal(reconcile(p.root,directory).status,'incomplete')
    }
    fs.writeFileSync(reportFile,JSON.stringify(originalReport))
    const rawLog=path.join(directory,'simulator-boot/boot-status.log')
    for(const text of ['Monitoring boot status for owned ('+id+').\nStatus=0, isTerminal=NO\n',bootLog.replace(id,runId),bootLog]) {
      fs.writeFileSync(rawLog,text)
      const receipt=JSON.parse(fs.readFileSync(receiptFile))
      for(const name of ['environment.json','boot-status.log'])receipt.reports.find(x=>x.path===name).hash=digest(fs.readFileSync(path.join(directory,'simulator-boot',name)))
      fs.writeFileSync(receiptFile,JSON.stringify(receipt))
      assert.equal(reconcile(p.root,directory).status,text===bootLog?'passed':'incomplete')
    }
    const selected=selectSuites(registry(p.root),'change',['scripts/lib/ios-processes.mjs'],{execution:'local'}).map(x=>x.name)
    assert.deepEqual(selected,['secrets','scripts','simulator-boot','scripts-macos', 'workflow-quality'])
    assert.equal(selected.filter(name=>registry(p.root).suites[name].runner==='macos')[0],'simulator-boot','冷启动预检必须先于工具压力回归')
    for(const file of ['scripts/lib/ios-process-launch.sh','scripts/lib/ios-host-diagnostics.py','scripts/lib/ios-app-full.sh','scripts/lib/ios-simctl.mjs','scripts/lib/ios-simctl-sync.mjs','scripts/lib/ios-boot-proof.mjs','scripts/lib/ios-ci-run.mjs'])
      assert.ok(selectSuites(registry(p.root),'change',[file],{execution:'local'}).some(x=>x.name==='simulator-boot'),file)
    assert.ok(!selectSuites(registry(p.root),'pull-request',['scripts/tests/ios-ci.test.mjs']).some(x=>x.name==='simulator-boot'))
    const borrowed=prepare(p,'simulator-boot','borrowed')
    await assert.rejects(executeGroup(p.root,borrowed.directory,'macos',{command,session}),/不能复用旧启动回执/)
    assert.equal(calls.length,1,'拒绝旧会话前不启动、关闭或暂停该设备')
  } finally {Object.defineProperty(process,'platform',original)}
})

function processFixture(t) {
  const p = fixture(t)
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), { recursive: true })
  p.write('scripts/ios-app.mjs', fs.readFileSync(path.join(repository, 'scripts/ios-app.mjs'), 'utf8'))
  p.write('app/native-tests/scenarios.json', fs.readFileSync(path.join(repository, 'app/native-tests/scenarios.json'), 'utf8'))
  // The real CLI validates the complete input tree before entering its controlled
  // shell. Seed that contract; do not replace or bypass production input checks.
  for (const directory of ['app/src', 'app/test-support', 'scripts/tests'])
    fs.mkdirSync(path.join(p.root, directory), { recursive: true })
  for (const file of [...controlInputs, 'app/package.json', 'app/capacitor.config.ts',
    'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs']) {
    const target = path.join(p.root, file)
    if (fs.existsSync(target)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(path.join(repository, file), target, { recursive: true })
  }
  // Parent and fixture CLI must use the same locked parser for execution-input projections.
  fs.mkdirSync(path.join(p.root,'app/node_modules'),{recursive:true})
  fs.symlinkSync(fs.realpathSync(path.join(repository,'app/node_modules/typescript')),
    path.join(p.root,'app/node_modules/typescript'),'dir')
  fs.mkdirSync(path.join(p.root, 'app/node_modules/@vue'), { recursive: true })
  for (const name of ['compiler-sfc', 'compiler-dom'])
    fs.symlinkSync(fs.realpathSync(path.join(repository, 'app/node_modules/@vue', name)),
      path.join(p.root, 'app/node_modules/@vue', name), 'dir')
  return p
}

test('CI 规划在安装前拒绝私有镜像、HTTP 与带凭据下载源，官方锁项和别名不误拦', t => {
  const good = 'https://registry.npmjs.org/example/-/example-1.0.0.tgz'
  for (const resolved of [good.replace('https:', 'http:'), good.replace('registry.npmjs.org', 'private.invalid'),
    good.replace('https://', 'https://user:password@'), good + '?token=secret', good + '#fragment', 'not-a-url']) {
    assert.throws(() => assertNpmSources({ packages: { 'node_modules/example': { resolved } } }), /官方 HTTPS/)
  }
  assert.doesNotThrow(() => assertNpmSources({ packages: {
    '': { name: 'fixture' }, 'node_modules/alias': { name: 'example', resolved: good },
    'node_modules/@scope/example': { resolved: 'https://registry.npmjs.org/@scope/example/-/example-1.0.0.tgz' }
  } }))
  const p = fixture(t)
  p.write('app/package-lock.json', { packages: { 'node_modules/example': { resolved: 'http://private.invalid/example.tgz' } } })
  assert.throws(() => createPlan(p.root, 'scripts'), /官方 HTTPS/, 'prepare 的共用规划器在安装前拒绝')
})

test('CI 登记复用现有执行器与专项；PR 自动、固定范围和非法请求拒绝', (t) => {
  const p = fixture(t),
    r = registry(p.root)
  assert.equal(
    selectSuites(r, 'scripts').some((s) => s.kind === 'full'),
    false
  )
  assert.equal(
    selectSuites(r, 'app').some((s) => s.kind === 'ui' || s.mode === 'ios-touch'),
    false
  )
  const full = selectSuites(r, 'final').map((s) => s.name)
  assert.ok(full.includes('touch') && full.includes('dependency-audit'))
  for (const profile of ['scripts','common','dependency-audit']) {
    assert.equal(
      requestedScope('workflow_dispatch', { inputs: { verification: profile } }).profile,
      profile
    )
    assert.equal(
      requestedScope('push', { ref: `refs/tags/ios-ci/${profile}/candidate` }).profile,
      profile
    )
  }
  assert.deepEqual(requestedScope('push', { ref: `refs/tags/ios-ci/change/${p.base}/candidate` }), {
    profile: 'change',
    base: p.base
  })
  for (const [name, event] of [
    ['push', { ref: 'refs/heads/codex/offline-ios-app' }],
    ['pull_request', {}],
    ['push', { ref: 'refs/tags/v1' }],
    ['push', { ref: 'refs/tags/ios-ci/change/unknown/candidate' }],
    ['push', { ref: 'refs/tags/ios-ci/final/candidate', deleted: true }]
  ])
    assert.throws(() => requestedScope(name, event))
  for (const value of ['', null, true, 'unknown'])
    assert.throws(() => requestedScope('workflow_dispatch', { inputs: { verification: value } }))
  const noSecrets = structuredClone(r)
  noSecrets.changeBase = ['scripts']
  p.write('config/ios-ci.json', noSecrets)
  assert.throws(() => registry(p.root), /变更范围缺少必需 secret/)
  r.rules[0].suites.push('unknown')
  p.write('config/ios-ci.json', r)
  assert.throws(() => registry(p.root), /未知/)
})

test('PR 计划使用实际 head 和共同祖先，按变更专项且完整触摸和容量仅按需', (t) => {
  const p = fixture(t)
  p.git('checkout', '-qb', 'feature')
  p.write('app/src/views/LedgerView.vue', 'feature')
  const head = p.commit()
  p.git('checkout', '-qb', 'target', p.base)
  p.write('app/src/views/DictionaryView.vue', 'base-only')
  const base = p.commit()
  p.git('checkout', '-q', 'feature')
  const selected = requestedScope('pull_request', { pull_request: { base: { sha: base }, head: { sha: head } } })
  assert.deepEqual(selected, { profile: 'pull-request', base, head })
  const plan = createPlan(p.root, selected.profile, selected)
  assert.deepEqual(plan.range, { base, head, mergeBase: p.base })
  assert.deepEqual(plan.files, ['app/src/views/LedgerView.vue'])
  assert.ok(plan.localRequired.some(s => s.name === 'ui-query-input'))
  assert.ok(!plan.suites.some(s=>s.kind==='ui'))
  assert.ok(plan.suites.some(s => s.name === 'app-engineering'))
  assert.ok(plan.suites.some(s => s.name === 'scripts'), '夹具缺少工具依赖图时保留整组回归')
  assert.ok(plan.deferred.some(s => s.name === 'scale-10000'))
  assert.ok(plan.deferred.some(s => s.name === 'scale-100000'))
  assert.ok(plan.suites.every(s => !registry(p.root).onDemandSuites.includes(s.name)))
  assert.doesNotThrow(() => assertPlan(p.root, plan))
  const tampered = structuredClone(plan)
  tampered.deferred = []
  assert.throws(() => assertPlan(p.root, tampered), /失效/)
  assert.throws(() => createPlan(p.root, selected.profile, { base, head: base }), /当前检出/)
  for (const sha of [undefined, '', '0'.repeat(40), 'not-a-sha'])
    assert.throws(() => requestedScope('pull_request', { pull_request: { base: { sha }, head: { sha: head } } }), /完整/)
  const r = registry(p.root)
  assert.deepEqual(selectSuites(r, 'pull-request', ['agent-works/note.md']).map(s => s.name), ['secrets', 'workflow-quality', 'documents'])
  const scripts = selectSuites(r, 'pull-request', ['scripts/lib/ios-ci.mjs']).map(s => s.name)
  assert.deepEqual(scripts, ['secrets', 'scripts', 'scripts-macos', 'workflow-quality'])
  const change = createPlan(p.root, 'change', { base: p.base, head })
  assert.ok(change.deferred.some(s => s.name === 'scale-10000'), '日常本地 change 将容量留给明确请求/最终验收')
  assert.ok(change.suites.some(s=>s.name==='ui-query-input'),'本地按变更仍选择必要 UI 专项')
  assert.ok(selectSuites(r, 'final').some(s => s.name === 'touch'))
  r.onDemandSuites.push('app-common')
  p.write('config/ios-ci.json', r)
  assert.throws(() => registry(p.root), /仅包含/)
})

test('CI common result 拒绝失败、取消、跳过和缺失作业，真实成功报告不能遮蔽作业失败', async (t) => {
  const p = fixture(t), { directory } = prepare(p)
  await executeGroup(p.root, directory, 'linux')
  for (const status of ['failure', 'cancelled', 'skipped', 'running', '', undefined]) {
    for (const [plan, checks] of [[status, 'success'], ['success', status]]) {
      assert.throws(() => requireJobs(plan, checks), /未成功/)
      const result = reconcile(p.root, directory, checks ?? 'missing', plan ?? 'missing')
      assert.equal(result.status, 'incomplete', `${plan}/${checks}`)
      assert.equal(result.completeCandidate, false)
    }
  }
  assert.doesNotThrow(() => requireJobs('success', 'success'))
  assert.equal(reconcile(p.root, directory, 'success', 'success').status, 'passed')
  assert.equal(reconcile(p.root, directory).status, 'passed', '本地不要求 GitHub 环境')
  for (const [plan, checks, exit] of [['failure','success',1],['success','cancelled',1],['success','skipped',1],['','',1],['success','success',0]]) {
    const run = spawnSync(process.execPath, [path.join(repository, 'scripts/ios-ci.mjs'), 'require-jobs'], {
      encoding: 'utf8', env: { ...process.env, IOS_CI_PLAN_STATUS: plan, IOS_CI_CHECKS_STATUS: checks }
    })
    assert.equal(run.status, exit, run.stderr)
  }
})

test('PR prepare 真实入口绑定事件源码，远端 result 缺少作业状态不能回退本地成功', async (t) => {
  const p = processFixture(t)
  p.write('scripts/ios-ci.mjs', fs.readFileSync(path.join(repository, 'scripts/ios-ci.mjs'), 'utf8'))
  const base = p.commit()
  p.write('scripts/pr-example.mjs', '// changed')
  const head = p.commit()
  const event = p.write('.local/ios/event.json', { pull_request: { base: { sha: base }, head: { sha: head } } })
  const output = p.write('.local/ios/output', '')
  const env = { ...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event,
    GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_OUTPUT: output }
  const cli = (args, extra = {}) => spawnSync(process.execPath, ['scripts/ios-ci.mjs', ...args], {
    cwd: p.root, encoding: 'utf8', env: { ...env, ...extra }
  })
  const prepared = cli(['prepare'])
  assert.equal(prepared.status, 0, prepared.stderr)
  const generated = JSON.parse(prepared.stdout)
  const plan = JSON.parse(fs.readFileSync(path.join(p.root, generated.directory, 'ci-plan.json')))
  assert.equal(plan.profile, 'pull-request')
  assert.equal(plan.source.commit, head)
  assert.deepEqual(plan.files, ['scripts/pr-example.mjs'])
  assert.match(fs.readFileSync(output, 'utf8'), /artifact=ios-ci-plan-2/)
  const { directory } = prepare(p, 'secrets', 'remote-status',{execution:'remote'})
  await executeGroup(p.root, directory, 'linux')
  for (const status of ['', undefined]) {
    const missing = cli(['result', '--results', directory], {
      GITHUB_ACTIONS: 'true', IOS_CI_PLAN_STATUS: status, IOS_CI_CHECKS_STATUS: 'success'
    })
    assert.equal(missing.status, 1, missing.stderr)
    assert.equal(JSON.parse(missing.stdout).status, 'incomplete')
  }
  const passed = cli(['result', '--results', directory], {
    GITHUB_ACTIONS: 'true', IOS_CI_PLAN_STATUS: 'success', IOS_CI_CHECKS_STATUS: 'success'
  })
  assert.equal(passed.status, 0, passed.stderr)
})

test('CI 真实 Git 改名双向选择专项，普通文档和旧端不误触发 App/完整触摸', (t) => {
  for (const [from, to, required] of [
    ['app/src/views/ReportView.vue', 'scripts/old-report.mjs', 'ui-reports'],
    ['scripts/old-report.mjs', 'app/src/views/ReportView.vue', 'ui-reports'],
    ['app/package-lock.json', 'scripts/old-lock.json', 'dependency-audit'],
    ['scripts/normalize-capacitor-spm.mjs', 'scripts/old-normalize.mjs', 'native-sqlite']
  ]) {
    const p = fixture(t)
    p.write(from, 'moved content')
    const base = p.commit()
    fs.mkdirSync(path.dirname(path.join(p.root, to)), { recursive: true })
    p.git('mv', from, to)
    p.commit()
    const files = changedPaths(p.root, base, p.git('rev-parse', 'HEAD'))
    assert.ok(files.includes(from) && files.includes(to))
    const selected = selectSuites(registry(p.root), 'change', files).map((s) => s.name)
    assert.ok(selected.includes(required), from + ' -> ' + to)
    assert.ok(!selected.includes('touch'), '变更专项不隐式扩展为完整触摸')
  }
  const p = fixture(t),
    r = registry(p.root)
  for (const file of ['agent-works/notes/example.md', 'server/src/Old.java', 'web/src/Old.vue'])
    assert.deepEqual(
      selectSuites(r, 'change', [file]).map((s) => s.name),
      ['secrets', 'workflow-quality', ...(file.endsWith('.md') ? ['documents'] : [])]
    )
  const scripts = selectSuites(r, 'change', ['scripts/lib/ios-ci-plan.mjs']).map((s) => s.name)
  assert.deepEqual(scripts, ['secrets', 'scripts', 'scripts-macos', 'workflow-quality'])
  assert.throws(() => createPlan(p.root, 'change'), /完整 base/)
  assert.throws(() => createPlan(p.root, 'change', { base: '0'.repeat(40) }))
})

test('CI 本地未提交及新增输入参与计划，篡改范围/登记/源码和旧 head 不能通过', (t) => {
  const p = fixture(t)
  p.write('app/src/views/LedgerView.vue', 'query')
  const plan = createPlan(p.root, 'change', { base: p.base })
  assert.ok(plan.suites.some((s) => s.name === 'ui-query-input'))
  assert.doesNotThrow(() => assertPlan(p.root, plan))
  const less = structuredClone(plan)
  less.suites = []
  assert.throws(() => assertPlan(p.root, less), /失效/)
  p.write('app/src/views/LedgerView.vue', 'changed again')
  assert.throws(() => assertPlan(p.root, plan), /失效/)
  p.commit()
  assert.throws(() => createPlan(p.root, 'scripts', { head: p.base }), /当前检出/)
})

test('CI 真实局部执行与总对账：未执行不绿，缺网络/Token 不阻塞本地，失败回执不可覆盖', async (t) => {
  const p = fixture(t),
    { directory } = prepare(p)
  assert.equal(reconcile(p.root, directory).status, 'incomplete')
  const state = p.write(
    '.local/ios/tmp/ai-agent/ios-verification-state.json',
    'preserve failure lock'
  )
  await executeGroup(p.root, directory, 'linux')
  const result = reconcile(p.root, directory)
  assert.equal(result.status, 'passed')
  assert.equal(result.completeCandidate, false)
  assert.equal(fs.readFileSync(state, 'utf8'), 'preserve failure lock')
  await assert.rejects(executeGroup(p.root, directory, 'linux'), /EEXIST/)
  assert.equal(reconcile(p.root, directory).status, 'passed')
  const failed = prepare(p, 'secrets', 'failure')
  await assert.rejects(
    executeGroup(p.root, failed.directory, 'linux', {
      command: async () => {
        throw new Error('expected process failure')
      }
    }),
    /expected/
  )
  assert.equal(reconcile(p.root, failed.directory).suites[0].status, 'failed')
})

test('CI 对账拒绝失败/取消/空报告/错误源码与参数、篡改或缺失原报告、清理失败及额外套件', async (t) => {
  const p = fixture(t),
    { directory } = prepare(p)
  await executeGroup(p.root, directory, 'linux')
  const original = JSON.parse(fs.readFileSync(path.join(directory, 'secrets/receipt.json')))
  for (const [name, mutate] of [
    ['failed', (r) => (r.status = 'failed')],
    ['running', (r) => (r.status = 'running')],
    ['wrong-plan', (r) => (r.plan = 'old')],
    ['wrong-suite', (r) => (r.suite = 'app-common')],
    ['wrong-source', (r) => (r.source.hash = 'old')],
    ['wrong-definition', (r) => (r.definition = 'old')],
    ['no-report', (r) => (r.reports = [])],
    ['escape', (r) => (r.reports[0].path = '../../outside')],
    ['wrong-node', (r) => (r.node = 'v18.0.0')]
  ]) {
    const clone = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-' + name, true)
    fs.cpSync(directory, clone, { recursive: true })
    const receipt = structuredClone(original)
    mutate(receipt)
    fs.writeFileSync(path.join(clone, 'secrets/receipt.json'), JSON.stringify(receipt))
    assert.equal(reconcile(p.root, clone).status, 'incomplete', name)
  }
  fs.appendFileSync(path.join(directory, 'secrets/secrets.log'), 'tampered')
  assert.equal(reconcile(p.root, directory).status, 'incomplete')
  fs.writeFileSync(path.join(directory, 'secrets/secrets.log'), 'SECRET_CHECK_EXECUTED\n')
  fs.writeFileSync(
    path.join(directory, 'group-linux.json'),
    JSON.stringify({ plan: original.plan, status: 'failed' })
  )
  assert.equal(reconcile(p.root, directory).status, 'incomplete')
  fs.mkdirSync(path.join(directory, 'unexpected'))
  assert.throws(() => reconcile(p.root, directory), /计划外/)
})

test('CI 拒绝跨目录与符号链接回执；显式完整范围不能被局部绿色冒充', async (t) => {
  const p = fixture(t),
    { directory } = prepare(p)
  assert.throws(() => resultsDirectory(p.root, '/tmp/other-ci'))
  const link = path.join(p.root, '.local/ios/tmp/ai-agent/ios-ci-link')
  fs.symlinkSync(directory, link)
  assert.throws(() => resultsDirectory(p.root, link), /链接/)
  await executeGroup(p.root, directory, 'linux')
  const full = createPlan(p.root, 'final')
  fs.writeFileSync(path.join(directory, 'ci-plan.json'), JSON.stringify(full))
  const result = reconcile(p.root, directory)
  assert.equal(result.completeCandidate, false)
  assert.equal(result.status, 'incomplete')
})

const ok = (results) => ({ ok: true, json: async () => ({ results }) })
test('CI 依赖审计仅收集 App npm 和 Swift，别名/去重/分页及实际漏洞均有报告', async (t) => {
  const p = fixture(t),
    inventory = auditDependencies(p.root),
    requests = []
  assert.equal(inventory.npmCount, 2)
  assert.equal(inventory.swiftCount, 1)
  assert.ok(inventory.dependencies.some((d) => d.query.package?.name === 'real-package'))
  assert.ok(
    inventory.dependencies.some((d) => d.query.package?.name === 'https://github.com/example/swift')
  )
  const result = await audit(p.root, {
    request: async (url, args) => {
      assert.equal(url, 'https://api.osv.dev/v1/querybatch')
      const queries = JSON.parse(args.body).queries
      requests.push(queries)
      return requests.length === 1
        ? ok([{ vulns: [{ id: 'GHSA-fixture' }], next_page_token: 'next' }, {}, {}])
        : ok([{}])
    }
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.findings[0].id, 'GHSA-fixture')
  assert.equal(result.count, 3)
  assert.equal(requests[1].length, 1)
  assert.equal(requests[1][0].page_token, 'next')
  const clean = await audit(p.root, { request: async () => ok([{}, {}, {}]) })
  assert.equal(clean.status, 'passed')
  assert.equal(clean.count, 3)
})

test('审计独立执行/重试，保留 Linux 成功；最新审计失败不能回退旧绿色', async t => {
  const p=fixture(t)
  const config=JSON.parse(fs.readFileSync(path.join(p.root,'config/ios-ci.json')))
  config.profiles['audit-isolation']=['secrets','dependency-audit']
  p.write('config/ios-ci.json',JSON.stringify(config))
  p.commit()
  const linux=prepare(p,'audit-isolation','isolated-linux')
  assert.deepEqual(executionMatrix(linux.plan).include.map(row=>row.group),['linux','audit'])
  await executeGroup(p.root,linux.directory,'linux')
  const original=fs.readFileSync(path.join(linux.directory,'group-linux.json'))
  const blocked=prepare(p,'audit-isolation','isolated-audit-failed')
  t.mock.method(globalThis,'fetch',async()=>({ok:false,status:500}))
  await assert.rejects(executeGroup(p.root,blocked.directory,'audit'),/HTTP 500/)
  assert.equal(fs.existsSync(path.join(blocked.directory,'group-linux.json')),false)
  assert.deepEqual(fs.readFileSync(path.join(linux.directory,'group-linux.json')),original)
  const fixed=prepare(p,'audit-isolation','isolated-audit-fixed')
  t.mock.method(globalThis,'fetch',async(_url,options)=>ok(JSON.parse(options.body).queries.map(()=>({}))))
  await executeGroup(p.root,fixed.directory,'audit')
  const archives=archiveGroup(p.root,linux.directory,'linux',1)
  archiveGroup(p.root,blocked.directory,'audit',1)
  archiveGroup(p.root,fixed.directory,'audit',2)
  const merged=prepare(p,'audit-isolation','isolated-merged')
  fs.cpSync(archives,path.join(merged.directory,'archives'),{recursive:true})
  assert.equal(reconcile(p.root,merged.directory).status,'passed')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(merged.directory,'merged.json'))).audit.attempt,2)
  archiveGroup(p.root,blocked.directory,'audit',3)
  const failed=prepare(p,'audit-isolation','isolated-latest-failed')
  fs.cpSync(archives,path.join(failed.directory,'archives'),{recursive:true})
  assert.equal(reconcile(p.root,failed.directory).status,'incomplete')
  assert.deepEqual(fs.readFileSync(path.join(linux.directory,'group-linux.json')),original)
})

test('CI 依赖审计拒绝网络/HTTP/缺项/异常 JSON/循环分页/超预算和无锁依赖', async (t) => {
  const p = fixture(t)
  for (const request of [
    async () => {
      throw new Error('offline')
    },
    async () => ({ ok: false, status: 503 }),
    async () => ok([]),
    async () => ok([null, {}, {}]),
    async () => ok([{ vulns: 'invalid' }, {}, {}]),
    async () => ok([{ vulns: [{}] }, {}, {}])
  ])
    await assert.rejects(audit(p.root, { request }))
  let calls = 0
  await assert.rejects(
    audit(p.root, {
      request: async () =>
        ok(++calls === 1 ? [{ next_page_token: 'loop' }, {}, {}] : [{ next_page_token: 'loop' }])
    }),
    /循环/
  )
  let clock = 0
  await assert.rejects(
    audit(p.root, { now: () => (clock += 130000), request: async () => ok([]) }),
    /预算/
  )
  p.write('app/package-lock.json', { lockfileVersion: 3, packages: { '': {} } })
  assert.throws(() => auditDependencies(p.root), /为空/)
  p.write('app/package-lock.json', {
    lockfileVersion: 3,
    packages: { 'node_modules/broken': { link: true } }
  })
  assert.throws(() => auditDependencies(p.root), /无法审计/)
})

test('CI 工作流 PR 自动、通用门禁始终对账，手动结果隔离且不自动完整验收或旧端服务', () => {
  const workflow = fs.readFileSync(
    path.join(repository, '.github/workflows/offline-ios.yml'),
    'utf8'
  )
  const trigger = workflow.slice(workflow.indexOf('on:\n'), workflow.indexOf('\npermissions:'))
  assert.match(trigger, /push:\n    tags:/)
  assert.match(trigger, /pull_request:\n    types: \[opened, synchronize, reopened, ready_for_review, edited\]/)
  assert.doesNotMatch(trigger, /pull_request_target:|branches:|paths:/)
  assert.match(trigger, /schedule:\n[^\n]*\n    - cron: '17 21 \* \* \*'/)
  const result = workflow.slice(workflow.indexOf('\n  result:'))
  assert.match(result, /github.event_name == 'pull_request' && 'CI common result' \|\| format\('CI suite/)
  assert.match(result, /\n    if: always\(\)\n    needs: \[plan, checks, local_evidence\]/)
  assert.match(result, /IOS_CI_PLAN_STATUS: \$\{\{ needs.plan.result \}\}/)
  assert.match(result, /IOS_CI_CHECKS_STATUS: \$\{\{ needs.checks.result \}\}/)
  assert.match(result, /name: Require every selected job\n        if: always\(\)/)
  assert.match(result, /run: npm run ci:ios-app -- require-jobs/)
  assert.equal(workflow.match(/ref: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/g).length, 3)
  assert.equal(workflow.match(/persist-credentials: false/g).length, 4)
  assert.match(workflow, /matrix: \$\{\{ fromJSON\(needs.plan.outputs.matrix\) \}\}/)
  assert.match(workflow, /DEVELOPER_DIR: \$\{\{ matrix.group == 'macos' && '\/Applications\/Xcode_27\.app\/Contents\/Developer' \|\| '' \}\}/)
  assert.match(workflow, /name: Verify pinned Apple toolchain\n        if: matrix.group == 'macos'/)
  assert.match(workflow, /run --results "\$IOS_CI_RESULTS" --group "\$IOS_CI_GROUP"/)
  assert.match(workflow, /result --results "\$IOS_CI_RESULTS"/)
  assert.doesNotMatch(workflow, /app-baseline-v1:|ios-ci\/final|ios-ci\/scale-|ios-ci\/recovery/)
  assert.match(trigger, /- common/)
  assert.doesNotMatch(trigger, /- final|- recovery|- scale-/)
  assert.match(workflow, /include-hidden-files: true/)
  assert.match(workflow, /\.local\/ios\/tmp\/ai-agent\/ios-check-\*\/check\.log/)
  assert.match(workflow, /\.local\/ios\/tmp\/ai-agent\/native-\*\/\*\.log/)
  assert.match(workflow, /\.local\/ios\/tmp\/ai-agent\/native-\*\/app-tests\.json/)
  assert.match(workflow, /\.local\/ios\/tmp\/ai-agent\/ios-debug-\*\/boot-\*\.json/)
  assert.doesNotMatch(workflow, /GH_TOKEN:|actions: read|postgres|setup-java|--prefix (web|server)/)
  assert.ok(
    fs
      .readFileSync(path.join(repository, 'scripts/lib/ios-app-full.sh'), 'utf8')
      .includes('node scripts/lib/ios-checks.mjs run-script-tests')
  )
  assert.ok(
    fs
      .readFileSync(path.join(repository, 'scripts/lib/ios-verification.mjs'), 'utf8')
      .includes('scriptTestFiles(root)')
  )
})

test('启动归属和构建消费回归由常规 CI 自动发现，远端仍不选择模拟器', t => {
  const r=registry(repository)
  const files=scriptTestFiles(repository)
  for(const file of ['scripts/tests/ios-verification.test.mjs','scripts/tests/ios-measurement.test.mjs'])
    assert.ok(files.includes(file),file)
  for(const name of ['scripts','scripts-macos']) {
    assert.equal(r.suites[name].kind,'check')
    assert.equal(r.suites[name].check, name === 'scripts-macos' ? 'script-tests-macos' : 'script-tests')
  }
  const selected=selectSuites(r,'pull-request',['scripts/lib/ios-verification.mjs','scripts/lib/ios-local-gate.mjs'])
  for(const name of ['scripts','scripts-macos'])assert.ok(selected.some(s=>s.name===name))
  assert.ok(!selected.some(s=>s.kind==='ui'||s.kind==='scenario'||s.kind==='environment'||s.kind==='full'))
})

test('远端按计划范围准备同一锁定解析器，组合计划的审计组不漏装且纯审计不安装', t => {
  const p = fixture(t)
  const workflow = fs.readFileSync(path.join(repository, '.github/workflows/offline-ios.yml'), 'utf8')
  const planning = workflow.slice(workflow.indexOf('\n  plan:'), workflow.indexOf('\n  checks:'))
  const execution = workflow.slice(workflow.indexOf('\n  checks:'), workflow.indexOf('\n  local_evidence:'))
  const result = workflow.slice(workflow.indexOf('\n  result:'))
  const receipt = workflow.slice(workflow.indexOf('\n  local_evidence:'), workflow.indexOf('\n  result:'))
  assert.match(receipt, /needs: plan/)
  assert.doesNotMatch(workflow, /MYBILL_EXECUTION_DEADLINE|Start shared execution deadline|timeout-minutes: 240/)
  assert.match(planning, /if: steps\.request\.outputs\.profile != 'dependency-audit'\n        run: npm run ci:ios-app -- dependencies/)
  assert.match(execution, /if: needs\.plan\.outputs\.profile != 'dependency-audit'\n        run: npm run ci:ios-app -- dependencies/)
  assert.doesNotMatch(execution, /if: matrix\.group != 'audit'/)
  assert.match(result, /if: needs\.plan\.result == 'success' && needs\.plan\.outputs\.profile != 'dependency-audit'\n        run: npm run ci:ios-app -- dependencies/)
  assert.ok(planning.indexOf('npm run ci:ios-app -- dependencies') < planning.indexOf('npm run ci:ios-app -- prepare'))
  assert.ok(result.indexOf('npm run ci:ios-app -- dependencies') < result.indexOf('npm run ci:ios-app -- result'))
  const request = planning.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n          NODE/)?.[1]
  assert.ok(request)
  p.write('scripts/lib/ios-ci.mjs', fs.readFileSync(path.join(repository, 'scripts/lib/ios-ci.mjs'), 'utf8'))
  const sha = 'a'.repeat(40)
  for (const [name, event, profile] of [
    ['pull_request', { pull_request: { base: { sha }, head: { sha } } }, 'pull-request'],
    ['schedule', {}, 'dependency-audit'],
    ...['scripts', 'common', 'change', 'dependency-audit'].flatMap(profile => [
      ['workflow_dispatch', { inputs: { verification: profile } }, profile],
      ['push', { ref: `refs/tags/ios-ci/${profile}/${profile === 'change' ? sha + '/' : ''}controlled` }, profile]
    ])
  ]) {
    const input = p.write('event.json', event), output = p.write('output.txt', '')
    const actual = spawnSync(process.execPath, ['--input-type=module', '-e', request], {
      cwd: p.root, encoding: 'utf8', timeout: 10000,
      env: { ...process.env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: input, GITHUB_OUTPUT: output }
    })
    assert.equal(actual.status, 0, actual.stderr)
    assert.equal(fs.readFileSync(output, 'utf8'), `profile=${profile}\n`, name)
    const prepare = /if: needs\.plan\.outputs\.profile != '([^']+)'\n        run: npm run ci:ios-app -- dependencies/.exec(execution)
    assert.ok(prepare)
    for (const group of ['linux', 'macos', 'audit'])
      assert.equal(profile !== prepare[1], profile !== 'dependency-audit', `${name}/${profile}/${group}`)
  }
})

test('干净检出在安装解析器前可以进入真实依赖准备入口，安装失败保留原失败原因', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-agent-ci-bootstrap-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true })
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(root, 'scripts/lib'), { recursive: true })
  fs.copyFileSync(path.join(repository, 'scripts/ios-ci.mjs'), path.join(root, 'scripts/ios-ci.mjs'))
  fs.mkdirSync(path.join(root, 'app'))
  fs.writeFileSync(path.join(root, 'app/package.json'), '{}')
  fs.mkdirSync(path.join(root, 'bin'))
  const npm = path.join(root, 'bin/npm'), marker = path.join(root, 'npm-called')
  const run = exit => {
    fs.writeFileSync(npm, '#!/bin/sh\nprintf "%s\\n" "$@" > "$BOOTSTRAP_MARKER"\nexit ' + exit + '\n', { mode: 0o700 })
    return spawnSync(process.execPath, ['scripts/ios-ci.mjs', 'dependencies'], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH,
        GITHUB_ACTIONS: 'true', RUNNER_TEMP: root, BOOTSTRAP_MARKER: marker }
    })
  }
  const passed = run(0)
  assert.equal(passed.status, 0, passed.stderr)
  assert.equal(fs.readFileSync(marker, 'utf8'), '--prefix\napp\nci\n--ignore-scripts\n')
  assert.equal(fs.existsSync(path.join(root, 'app/node_modules')), false)
  const failed = run(23)
  assert.notEqual(failed.status, 0)
  assert.match(failed.stderr, /23|命令失败/)
  assert.doesNotMatch(failed.stderr, /Cannot find module 'typescript'/)
})

test('CI依赖准备不继承 Agent 整轮计时，失败日志与主因保留', async t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-agent-ci-dependencies-test-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const env = { GITHUB_ACTIONS: 'true', RUNNER_TEMP: directory,
    MYBILL_EXECUTION_DEADLINE: String(Date.now() + 30000), MYBILL_EXECUTION_STOP_AT: String(Date.now() + 20000) }
  let called = 0
  const output = await prepareDependencies(repository, { env, execute: async (root, program, args, log, timeout, options) => {
    called++
    assert.equal(root, repository)
    assert.equal(program, 'npm')
    assert.deepEqual(args, ['--prefix', 'app', 'ci', '--ignore-scripts'])
    assert.equal(timeout,Infinity)
    assert.equal(options.env.MYBILL_EXECUTION_DEADLINE, undefined)
    assert.equal(options.env.MYBILL_EXECUTION_STOP_AT, undefined)
    fs.writeFileSync(log, 'installed locked dependencies')
    return 'prepared'
  } })
  assert.equal(output, 'prepared')
  await prepareDependencies(repository, { env: {GITHUB_ACTIONS:'true',RUNNER_TEMP:directory,MYBILL_EXECUTION_DEADLINE:'1'},
    execute: async () => {called++} })
  assert.equal(called,2)
  t.mock.method(process.stderr, 'write', () => true)
  const primary = Object.assign(new Error('bootstrap canceled'), {code:'IOS_CANCELLED'})
  let failedLog
  await assert.rejects(prepareDependencies(repository, { env, execute: async (_root, _program, _args, log) => {
    failedLog = log; fs.writeFileSync(log, 'original bootstrap details'); throw primary
  } }), error => error === primary)
  assert.equal(fs.readFileSync(failedLog, 'utf8'), 'original bootstrap details')
  await assert.rejects(prepareDependencies(repository, { env, execute: async (_root, _program, _args, log) => {
    fs.mkdirSync(log); throw primary
  } }), error => error instanceof AggregateError && error.errors[0] === primary && error.errors.length === 2)
})

test('干净检出的 AST 计划在安装解析器后必须重新生成，准备后跨进程对账一致', t => {
  const p = processFixture(t)
  p.commit()
  p.write('app/src/App.vue', '<template>controlled</template>')
  const parserLink = path.join(p.root, 'app/node_modules/typescript')
  fs.unlinkSync(parserLink) // Only this fixture's owned link; never alter the real App dependencies.
  const invoke = code => {
    const actual = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import fs from 'node:fs';import {createPlan,assertPlan} from './scripts/lib/ios-ci-plan.mjs';${code}`], {
      cwd: p.root, encoding: 'utf8', timeout: 30000
    })
    assert.equal(actual.status, 0, actual.stderr)
    return JSON.parse(actual.stdout)
  }
  const generate = `const plan=createPlan(process.cwd(),'pull-request',{base:${JSON.stringify(p.base)}});console.log(JSON.stringify(plan))`
  const missing = invoke(generate)
  assert.ok(Object.keys(missing.measurementScopes).length > 0)
  fs.symlinkSync(fs.realpathSync(path.join(repository, 'app/node_modules/typescript')), parserLink, 'dir')
  const prepared = invoke(generate)
  assert.notDeepEqual(missing.measurementScopes, prepared.measurementScopes, '复现规划未准备解析器、执行时才安装导致的实际摘要差异')
  p.write('.local/plan.json', prepared)
  assert.equal(invoke("console.log(JSON.stringify(assertPlan(process.cwd(),JSON.parse(fs.readFileSync('.local/plan.json'))).id))"), prepared.id)
  assert.equal(invoke("console.log(JSON.stringify(assertPlan(process.cwd(),JSON.parse(fs.readFileSync('.local/plan.json'))).id))"), prepared.id, '独立执行与汇总进程均保持同一计划')
  p.write('.local/plan.json', missing)
  assert.match(invoke("try{assertPlan(process.cwd(),JSON.parse(fs.readFileSync('.local/plan.json')));throw Error('unexpected pass')}catch(error){console.log(JSON.stringify(error.message))}"), /失效/, '保持旧计划拒绝规则')
})

test('CI 命令超时终止子进程并保留失败，不能被空输出记为通过', async (t) => {
  const p = fixture(t),
    log = path.join(p.root, 'timed.log'),
    started = Date.now()
  await assert.rejects(
    runCommand(p.root, process.execPath, ['-e', 'setInterval(()=>{},1000)'], log, 50),
    { code: 'IOS_EXECUTION_TIMEOUT' }
  )
  assert.ok(Date.now() - started < 3000)
  assert.ok(fs.existsSync(log))
})

test('CI 清理宽限与执行预算独立，慢命令正常完成且内部参数不能延长清理预算', async (t) => {
  const p = fixture(t), log = path.join(p.root, 'slow-normal.log')
  const output = await runCommand(p.root, process.execPath,
    ['-e', "setTimeout(()=>console.log('SLOW_NORMAL_COMPLETED'),650)"], log, 10000,
    { cleanupGraceMs: 500 })
  assert.equal(output, 'SLOW_NORMAL_COMPLETED\n')
  for (const [i, cleanupGraceMs] of [-1, 10001, Infinity, '500'].entries()) {
    const rejectedLog = path.join(p.root, `rejected-${i}.log`)
    await assert.rejects(runCommand(p.root, process.execPath, [], rejectedLog, 10000,
      { cleanupGraceMs }), /清理宽限/)
    assert.equal(fs.existsSync(rejectedLog), false, '非法参数在启动或创建日志前拒绝')
  }
})

test('CI 超时及取消后组长提前退出，忽略 TERM 的后代仍被清理且正常完成不误杀', { timeout: 15000 }, async (t) => {
  for (const mode of ['timeout', 'SIGTERM']) {
    await t.test(mode, async (t) => {
      const p = fixture(t), ready = path.join(p.root, 'child.pid'), leaderFile = path.join(p.root, 'leader.pid')
      const descendant = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000)`
      const leader = `require('node:fs').writeFileSync(${JSON.stringify(leaderFile)},String(process.pid));require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'});setInterval(()=>{},1000)`
      const workerSource = `import {runCommand} from ${JSON.stringify(new URL('../lib/ios-ci-run.mjs', import.meta.url).href)};try{await runCommand(${JSON.stringify(p.root)},process.execPath,['-e',${JSON.stringify(leader)}],${JSON.stringify(path.join(p.root, 'timeout.log'))},${mode === 'timeout' ? 900 : 10000});process.exitCode=2}catch{process.exitCode=1}`
      const workerFile = p.write('worker.mjs', workerSource)
      const worker = spawn(process.execPath, [workerFile], { stdio: 'ignore' })
      const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
      const cleanup = () => {
        worker.kill('SIGKILL')
        if (fs.existsSync(leaderFile)) {
          try { process.kill(-Number(fs.readFileSync(leaderFile)), 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
        }
      }
      try {
        await waitForProcessState(() => fs.existsSync(ready))
        const child = Number(fs.readFileSync(ready))
        assert.ok(isRunningProcess(child), '后代实际进入忽略 TERM 的等待')
        if (mode === 'SIGTERM') worker.kill('SIGTERM')
        assert.equal(await ended, 1)
        await waitForProcessState(() => !isRunningProcess(child))
      } finally {
        cleanup()
        await ended
      }
    })
  }
  const p = fixture(t), log = path.join(p.root, 'normal.log')
  assert.equal(await runCommand(p.root, process.execPath, ['-e', "console.log('NORMAL_COMPLETED')"], log, 1000), 'NORMAL_COMPLETED\n')
})

test('CI 真实内外层命令统一清理嵌套独立进程组，超时/取消及外层先强杀不遗留、不误杀其他任务',
  { timeout: 20000 }, async (t) => {
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' })
    const sentinelEnded = new Promise((resolve) => sentinel.once('close', resolve))
    try {
      for (const mode of ['outer-timeout', 'outer-SIGTERM', 'outer-SIGINT', 'outer-force',
        'agent-time-limit', 'inner-SIGTERM', 'inner-SIGINT']) {
        await t.test(mode, async (t) => {
          const p = processFixture(t), ready = path.join(p.root, 'child.pid'), leaderFile = path.join(p.root, 'leader.json')
          const descendant = `process.on('SIGTERM',()=>{});process.on('SIGINT',()=>{});require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000)`
          p.write('leader.cjs', `require('node:fs').writeFileSync(${JSON.stringify(leaderFile)},JSON.stringify({pid:process.pid,parent:process.ppid}));${mode === 'outer-force' ? "process.on('SIGTERM',()=>{});" : ''}require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{detached:true,stdio:'ignore'});setInterval(()=>{},1000)`)
          // 使用真实 command/信号处理。外层 500ms 留出快照时间，仍先于内层 10s 强杀；预检 1100ms 不属于清理宽限。
          p.write('scripts/lib/ios-app-full.sh',
            (mode === 'outer-force' ? "node -e 'setTimeout(()=>{},1100)'\n" : '') + 'exec node leader.cjs\n')
          const env = { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH }
          delete env.NODE_TEST_CONTEXT
          const direct = mode.startsWith('inner-') || mode === 'agent-time-limit'
          let args
          if (direct) {
            args = ['scripts/ios-app.mjs','common']
          } else {
            const worker = p.write('worker.mjs', `import {runCommand} from ${JSON.stringify(new URL('../lib/ios-ci-run.mjs', import.meta.url).href)};try{await runCommand(${JSON.stringify(p.root)},process.execPath,['scripts/ios-app.mjs','common'],${JSON.stringify(path.join(p.root, 'outer.log'))},${mode.endsWith('timeout') ? 900 : 10000},${mode === 'outer-force' ? '{cleanupGraceMs:500}' : '{}'});process.exitCode=2}catch{process.exitCode=1}`)
            args = [worker]
          }
          const worker = spawn(process.execPath, args, { cwd: p.root, env, detached: true, stdio: 'ignore' })
          const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
          let ownedStopped = false
          const stopOwned = () => {
            if (ownedStopped) return
            ownedStopped = true
            worker.kill('SIGKILL')
            if (fs.existsSync(ready)) killOwnedGroup(Number(fs.readFileSync(ready)))
            if (fs.existsSync(leaderFile)) {
              const leader=JSON.parse(fs.readFileSync(leaderFile))
              killOwnedGroup(leader.pid)
              killOwnedGroup(leader.parent)
            }
            killOwnedGroup(worker.pid)
          }
          // node:test cancellation does not interrupt an awaited child.close promise.
          // Register cleanup before waiting, including a failed/aborted test body.
          t.after(stopOwned)
          try {
            await waitForProcessState(() => fs.existsSync(ready))
            const child = Number(fs.readFileSync(ready)), leader = JSON.parse(fs.readFileSync(leaderFile))
            assert.ok(isRunningProcess(child),'取消前子进程已退出；worker exit='+worker.exitCode+'；outer='+ (fs.existsSync(path.join(p.root,'outer.log'))?fs.readFileSync(path.join(p.root,'outer.log'),'utf8').slice(-4000):'no log'))
            assert.equal(Number(spawnSync('ps', ['-p', String(child), '-o', 'pgid='], { encoding: 'utf8' }).stdout.trim()), child,
              '后代实际另起进程组')
            if (mode.endsWith('SIGTERM') || mode === 'outer-force' || mode === 'agent-time-limit') worker.kill('SIGTERM')
            if (mode.endsWith('SIGINT')) worker.kill('SIGINT')
            assert.equal(await ended, direct && (mode.endsWith('SIGTERM') || mode === 'agent-time-limit') ? 143 : direct && mode.endsWith('SIGINT') ? 130 : 1)
            await waitForProcessState(() => !isRunningProcess(child))
            assert.ok(isRunningProcess(sentinel.pid), '其他任务未被清理')
            const base = path.join(p.root, '.local/ios/tmp/ai-agent')
            const results = fs.readdirSync(base).filter((name) => /^ios-(?:command|invocation)-/.test(name))
              .map((name) => path.join(base, name, 'result.json')).filter((f) => fs.existsSync(f))
            assert.ok(results.length)
            for (const file of results) assert.notEqual(JSON.parse(fs.readFileSync(file)).status, 'passed')
          } finally {
            stopOwned()
            await ended
          }
        })
      }
    } finally {
      killOwnedGroup(sentinel.pid)
      await sentinelEnded
    }
  })

test('CI 正常内外层命令不扫描进程树、不误拦成功或影响其他任务', async (t) => {
  const p = processFixture(t), marker = path.join(p.root, 'unexpected-ps')
  const ps = p.write('bin/'+(process.platform==='darwin'?'python3':'ps'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`)
  fs.chmodSync(ps, 0o755)
  p.write('scripts/lib/ios-app-full.sh', "printf 'NESTED_NORMAL_COMPLETED\\n'\n")
  const envPath = path.join(p.root, 'bin') + path.delimiter + process.env.PATH
  const output = await runCommand(p.root, '/usr/bin/env', ['PATH=' + envPath, process.execPath,
    'scripts/ios-app.mjs', 'common'], path.join(p.root, 'normal.log'), 3000)
  assert.match(output, /NESTED_NORMAL_COMPLETED/)
  assert.match(output, /^CI_RESULT=/m)
  assert.equal(fs.existsSync(marker), false)
})

test('CI 受控 CLI 输入完整且稳定，缺少必需输入仍在执行命令前拒绝', t => {
  const p = processFixture(t), before = inputHash(p.root)
  assert.equal(inputHash(p.root), before)
  p.write('scripts/lib/ios-app-full.sh', 'echo SHOULD_NOT_RUN > executed\n')
  fs.rmSync(path.join(p.root, 'app/tsconfig.tools.json'))
  const result = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'common'], {
    cwd: p.root, encoding: 'utf8', timeout: 3000
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /tsconfig.tools.json/)
  assert.equal(fs.existsSync(path.join(p.root, 'executed')), false)
})

test('CI 成功退出的组长遗留同组后台成员时仍关闭自己的分支，保留成功退出结果', async (t) => {
  const p = fixture(t), pidFile = path.join(p.root, 'background.pid')
  const source = `const fs=require('node:fs'),{spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));c.unref();console.log('SUCCESSFUL_OWNER_EXIT')`
  try {
    const output = await runCommand(p.root, process.execPath, ['-e', source], path.join(p.root, 'success.log'), 2000)
    assert.equal(output, 'SUCCESSFUL_OWNER_EXIT\n')
    await waitForProcessState(() => !isRunningProcess(Number(fs.readFileSync(pidFile))))
  } finally {
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile))
      try { process.kill(pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
    }
  }
})

test('CI 取消后新补偿组仍归外层清理，登记前后中断不放行工具，保持预算与其他任务保护',
  // 包含真实执行超时和受控慢预检，测试容器预算不改变执行器的生产预算。
  { timeout: 30000 }, async (t) => {
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' })
    const sentinelEnded = new Promise((resolve) => sentinel.once('close', resolve))
    try {
      for (const mode of ['timeout', 'SIGTERM', 'slow-preflight', 'seal-failure',
        'before-publish', 'before-publish-node', 'after-publish', 'bind-failure']) {
        await t.test(mode, async (t) => {
          const p = processFixture(t), initial = path.join(p.root, 'initial.json'), late = path.join(p.root, 'late.pid')
          const innerReady = path.join(p.root, 'inner.pid')
          const gate = path.join(p.root, 'gate.json'), sealFailure = path.join(p.root, 'seal-failure.json')
          const workerResult = path.join(p.root, 'worker-result.json')
          const launcherProbe = p.write('launcher-probe.cjs', `
const fs=require('node:fs'),path=require('node:path');
if(process.argv[1]?.endsWith('/ios-process-launch.mjs')){
  const target=path.join(${JSON.stringify(p.root)},'launcher-'+process.pid+'.json');
  const snapshot={pid:process.pid,ppid:process.ppid,owner:process.env.MYBILL_LAUNCH_OWNER,connected:process.connected,os:require('node:os').type(),stage:'bootstrap'};
  const save=()=>{try{fs.writeFileSync(target,JSON.stringify(snapshot))}catch{}};save();
  const write=fs.writeSync;
  fs.writeSync=(fd,value,...args)=>{
    if(fd===4){try{snapshot.trace=JSON.parse(String(value));snapshot.stage=snapshot.trace.stage;save()}catch{}}
    return write(fd,value,...args);
  };
}
`)
          const executionBudget = mode === 'timeout' ? 5000 : 10000
          // 受控 SDK 使用 shell 内建完成就绪登记；不把额外 Node VM 启动争用
          // 塞进 500ms 清理窗口。执行预算、强杀宽限及所有进程存活断言保持。
          const xcrun = p.write('bin/xcrun', `#!/bin/sh
if [ "$1" = '--find' ]; then printf '%s\\n' '/controlled/sdk/usr/bin/simctl'
elif [ "$1" = '--sdk' ]; then ${mode === 'slow-preflight' ? 'sleep 0.65;' : ''} printf '%s\\n' '27.0'
elif [ "$3" = 'runtimes' ]; then printf '%s\\n' '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-27-0","isAvailable":true,"buildversion":"TEST"}]}'
elif [ "$2" = 'create' ]; then
  printf '{"pid":%s,"parent":%s}' "$$" "$PPID" > ${JSON.stringify(initial)}
  while :; do sleep 1; done
elif [ "$3" = 'devices' ]; then
  trap '' TERM
  ${mode === 'timeout' ? 'sleep 0.65;' : ''}
  printf '%s' "$$" > ${JSON.stringify(late)}
  while :; do sleep 1; done
else exit 2
fi
`)
          fs.chmodSync(xcrun, 0o755)
          const xcode = p.write('bin/xcodebuild', '#!/bin/sh\nprintf "Xcode 27.0\\n"\n')
          fs.chmodSync(xcode, 0o755)
          // 平台及工具链都由夹具提供；Linux 也执行相同控制器回归，不把它算作原生 SDK 验收。
          const platform = p.write('.local/controlled-platform.mjs',
            `process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(innerReady)},String(process.pid));\n` +
            "Object.defineProperty(process,'platform',{value:'darwin'});\n" +
            (mode === 'before-publish-node' ? "import fs from 'node:fs';const exists=fs.existsSync;fs.existsSync=(file)=>file==='/bin/zsh'?false:exists(file);\n" : ''))
          let preload
          if (mode.endsWith('publish') || mode === 'before-publish-node' || mode === 'bind-failure') {
            preload = p.write('.local/publish-interruption.mjs', `
import fs from 'node:fs';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
const original=fs.renameSync,spawn=cp.spawn,launchers=new Set();
cp.spawn=(program,args,options)=>{
  const child=spawn(program,args,options);
  if(args.some(arg=>/\\/ios-process-launch\\.(?:sh|mjs)$/.test(String(arg))))launchers.add(child.pid);
  // Force the initial tool's readiness to precede publication. It must never be
  // mistaken for the cancellation compensation launcher, on either host OS.
  if(args.includes('create')){
    const until=Date.now()+2500;
    while(!fs.existsSync(${JSON.stringify(initial)})){
      if(Date.now()>=until)throw new Error('controlled initial tool did not become ready');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
    }
  }
  return child;
};syncBuiltinESMExports();
fs.renameSync=(from,to)=>{
  if(String(from).includes('/ios-process-') && fs.existsSync(${JSON.stringify(initial)})){
    const r=JSON.parse(fs.readFileSync(from));
    if(r.state==='running' && launchers.has(r.pid)){
      fs.writeFileSync(${JSON.stringify(gate)},JSON.stringify({pid:r.pid,parent:process.pid}));
      ${mode === 'after-publish' ? 'original(from,to);' : ''}
      ${mode === 'bind-failure' ? "throw new Error('controlled process registration failure');" : "process.kill(process.pid,'SIGKILL');"}
    }
  }
  return original(from,to);
};
`)
          }
          const args = ['PATH=' + path.join(p.root, 'bin') + path.delimiter + process.env.PATH,
            'DEVELOPER_DIR=/controlled/sdk', process.execPath, '--import', platform, ...(preload ? ['--import', preload] : []),
            'scripts/ios-app.mjs', 'debug', 'create']
          const workerFile = p.write('worker.mjs', `
import fs from 'node:fs';
import {runCommand} from ${JSON.stringify(new URL('../lib/ios-ci-run.mjs', import.meta.url).href)};
import {errorMessage} from ${JSON.stringify(new URL('../lib/ios-errors.mjs', import.meta.url).href)};
${mode === 'seal-failure' ? `const original=fs.writeFileSync;
fs.writeFileSync=(file,...args)=>{
  if(String(file).includes('/ios-process-') && String(file).includes('/.closed-') && fs.existsSync(${JSON.stringify(late)})){
    original(${JSON.stringify(sealFailure)},JSON.stringify({code:'ENOSPC'}));
    throw Object.assign(new Error('controlled seal write failure'),{code:'ENOSPC'});
  }
  return original(file,...args);
};` : ''}
const started=Date.now();
try{await runCommand(${JSON.stringify(p.root)},'/usr/bin/env',${JSON.stringify(args)},${JSON.stringify(path.join(p.root, 'outer.log'))},${executionBudget},{cleanupGraceMs:500});process.exitCode=2}
catch(error){fs.writeFileSync(${JSON.stringify(workerResult)},JSON.stringify({error:errorMessage(error),elapsed:Date.now()-started}));process.exitCode=1}
`)
          const isolated = {...process.env}
          // This real nested-process test retains the enclosing CI domain/deadline.
          // Only the Node test-worker marker is unrelated to the controlled program.
          delete isolated.NODE_TEST_CONTEXT
          isolated.NODE_OPTIONS = (isolated.NODE_OPTIONS ?? '') + ' --require=' + JSON.stringify(launcherProbe)
          const worker = spawn(process.execPath, [workerFile], { cwd: p.root, env:isolated, detached: true, stdio: 'ignore' })
          const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
          const started = Date.now()
          try {
            await waitForProcessState(() => fs.existsSync(initial))
            // Establish the compensation window before testing its outer cleanup.
            // Startup scheduling is not required to fit inside a 500ms kill grace.
            const innerPid = Number(fs.readFileSync(innerReady))
            assert.ok(Number.isSafeInteger(innerPid) && innerPid > 1 && isRunningProcess(innerPid))
            process.kill(innerPid, 'SIGTERM')
            await waitForProcessState(() => fs.existsSync(preload ? gate : late))
            if (!preload) assert.ok(isRunningProcess(Number(fs.readFileSync(late))), '补偿工具实际就绪后才触发外层停止')
            // The original execution clock keeps running; timeout remains 5000ms.
            const cancelRequestedAt = Date.now()
            if (mode !== 'timeout') worker.kill('SIGTERM')
            assert.equal(await ended, 1)
            const result = JSON.parse(fs.readFileSync(workerResult))
            if (mode === 'timeout') {
              assert.ok(result.elapsed >= executionBudget, '执行超时不能误用缩短后的清理宽限')
              assert.ok(Date.now() - started < executionBudget + 3500, '超时后不等待内层新的 10 秒补偿预算')
            } else {
              assert.ok(Date.now() - cancelRequestedAt < 3500, '取消后不等待内层新的 10 秒补偿预算')
            }
            if (mode === 'slow-preflight')
              assert.ok(cancelRequestedAt - started >= 650, '实际慢预检超过清理宽限仍能到达创建阶段')
            if (mode === 'seal-failure') {
              assert.ok(fs.existsSync(sealFailure), '实际触发关闭标记写入失败')
              assert.match(result.error, /controlled seal write failure/, '清理已登记组后仍保留关闭失败')
            }
            if (preload) {
              assert.ok(fs.existsSync(gate), '实际中断了补偿组登记')
              assert.notEqual(JSON.parse(fs.readFileSync(gate)).pid, JSON.parse(fs.readFileSync(initial)).pid,
                '注入必须命中补偿放行器，不能把初始工具的提前就绪误当成补偿')
              assert.equal(fs.existsSync(late), false, '尚未完成放行，实际工具不能执行')
              try { await waitForProcessState(() => !isRunningProcess(JSON.parse(fs.readFileSync(gate)).pid)) }
              catch (error) {
                const pid = JSON.parse(fs.readFileSync(gate)).pid
                const state = spawnSync('ps',['-p',String(pid),'-o','pid=,ppid=,pgid=,stat=,comm='],{encoding:'utf8'})
                const probe = path.join(p.root, 'launcher-' + pid + '.json')
                const trace = fs.existsSync(probe) ? fs.readFileSync(probe, 'utf8') : 'not-entered-bootstrap'
                throw new Error(error.message + ' (controlled pid=' + pid + ', state=' + state.stdout.trim() + ', launcher=' + trace + ')', {cause:error})
              }
            } else {
              assert.ok(fs.existsSync(late), '实际工具在取消后的补偿中启动：' + fs.readFileSync(path.join(p.root, 'outer.log'), 'utf8'))
              await waitForProcessState(() => !isRunningProcess(Number(fs.readFileSync(late))))
            }
            assert.ok(isRunningProcess(sentinel.pid))
          } finally {
            worker.kill('SIGKILL')
            if (fs.existsSync(late)) {
              const pid = Number(fs.readFileSync(late))
              const group = Number(spawnSync('ps', ['-p', String(pid), '-o', 'pgid='], { encoding: 'utf8' }).stdout.trim())
              killOwnedGroup(group)
            }
            for (const file of [gate, initial]) if (fs.existsSync(file)) {
              const record = JSON.parse(fs.readFileSync(file))
              killOwnedGroup(record.pid)
              killOwnedGroup(record.parent)
            }
            killOwnedGroup(worker.pid)
            await ended
          }
        })
      }
    } finally {
      killOwnedGroup(sentinel.pid)
      await sentinelEnded
    }
  })

test('CI 关闭标记失败仍读取登记组并先清理内层，保留失败且旧回调不能再次清理', () => {
  const originalKill = process.kill, originalTimer = globalThis.setTimeout
  const signals = [], callbacks = [], outer = 200101, late = 200102
  const failure = Object.assign(new Error('controlled seal failure'), { code: 'ENOSPC' })
  let retained, readCount = 0
  try {
    process.kill = (pid, signal) => {
      signals.push([pid, signal])
      return true
    }
    globalThis.setTimeout = (fn, ms) => {
      assert.equal(ms, 0, '零宽限不因关闭失败增加等待')
      callbacks.push(fn)
      return undefined
    }
    const cleanup = processCleanup(outer, { graceMs: 0, scope: {
      seal() { throw failure },
      groups() {
        readCount++
        return new Set([outer, late])
      },
      finish(error) { retained = error }
    } })
    cleanup.stop('SIGKILL')
    assert.throws(() => cleanup.finish(), (error) => error === failure)
    assert.equal(retained, failure, '清理成功也不能抹除关闭标记失败')
    assert.equal(readCount, 2, '首次强杀及最终收尾均尝试读取登记组')
    assert.deepEqual(signals.filter(([, signal]) => signal === 'SIGKILL').map(([pid]) => pid),
      [-late, -outer, -late, -outer])
    const completed = signals.length
    cleanup.stop()
    cleanup.finish()
    callbacks[0]()
    assert.equal(signals.length, completed, '迟到回调不复活已完成的清理')
  } finally {
    process.kill = originalKill
    globalThis.setTimeout = originalTimer
  }
})

test('CI 快照、关闭、登记读取与收尾同时失败时逐项保留，重复强杀不重复登记异常', () => {
  const originalSpawn = childProcess.spawnSync, originalKill = process.kill
  const originalTimer = globalThis.setTimeout
  const snapshot = new Error('controlled snapshot timeout')
  const seal = new Error('controlled seal write failure')
  const groups = new Error('controlled groups read failure')
  const finalization = new Error('controlled scope finish failure')
  const signals = [], callbacks = []
  let retained
  try {
    childProcess.spawnSync = () => ({ error: snapshot, status: null })
    syncBuiltinESMExports()
    process.kill = (pid, signal) => { signals.push([pid, signal]); return true }
    globalThis.setTimeout = (callback) => { callbacks.push(callback); return undefined }
    const cleanup = processCleanup(200301, { graceMs: 500, scope: {
      seal() { throw seal },
      groups() { throw groups },
      finish(error) { retained = error; throw finalization }
    } })
    cleanup.stop()
    callbacks[0]()
    assert.throws(() => cleanup.finish(), error => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 4)
      assert.equal(error.errors[0].cause, snapshot)
      assert.deepEqual(error.errors.slice(1), [seal, groups, finalization])
      return true
    })
    assert.equal(retained.errors.length, 3, '登记收尾接收此前全部失败，保留失败状态')
    const completed = signals.length
    callbacks[0]()
    cleanup.finish()
    assert.equal(signals.length, completed, '收尾失败后旧回调也不能再次清理')
  } finally {
    childProcess.spawnSync = originalSpawn
    syncBuiltinESMExports()
    process.kill = originalKill
    globalThis.setTimeout = originalTimer
  }
})

test('CI 共享清理器不延长重复停止的宽限，完成后旧回调失效，进程树读取失败不伪报成功', (t) => {
  const p = fixture(t), ps = p.write('bin/'+(process.platform==='darwin'?'python3':'ps'), '#!/bin/sh\nexit 1\n')
  fs.chmodSync(ps, 0o755)
  const originalKill = process.kill, originalTimer = globalThis.setTimeout, originalPath = process.env.PATH
  try {
    for (const failSnapshot of [false, true]) {
      const signals = [], callbacks = []
      process.env.PATH = failSnapshot ? path.join(p.root, 'bin') + path.delimiter + originalPath : originalPath
      process.kill = (pid, signal) => { signals.push([pid, signal]); return true }
      globalThis.setTimeout = (fn) => { callbacks.push(fn); return undefined }
      const cleanup = processCleanup(Number.MAX_SAFE_INTEGER)
      cleanup.stop()
      cleanup.stop('SIGINT')
      assert.equal(callbacks.length, 1, '重复停止不重新计算宽限')
      if (failSnapshot) assert.throws(() => cleanup.finish(), /无法读取受管进程树/)
      else cleanup.finish()
      const completed = signals.length
      cleanup.finish()
      callbacks[0]()
      cleanup.stop()
      assert.equal(signals.length, completed, '迟到回调和重复收尾不能重新发信号')
    }
  } finally {
    process.kill = originalKill
    globalThis.setTimeout = originalTimer
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
  }
})

test('CI 清理直接发送实际信号，拒绝真实 EPERM，保留执行主因和清理原因', () => {
  const original=process.kill, calls=[]
  try {
    process.kill=(pid,signal)=>{
      calls.push([pid,signal])
      if (signal===0) throw Object.assign(new Error('probe permission denied'),{code:'EPERM'})
      return true
    }
    const cleanup=processCleanup(200201,{graceMs:0,scope:{seal(){},groups(){return new Set([200201])},finish(){}}})
    cleanup.finish()
    assert.deepEqual(calls,[[-200201,'SIGKILL']], '权限探测不能误拦实际清理')
    process.kill=()=>{throw Object.assign(new Error('real permission denied'),{code:'EPERM'})}
    const denied=processCleanup(200202,{graceMs:0,scope:{seal(){},groups(){return new Set([200202])},finish(){}}})
    const primary=new Error('BOOT_EXECUTION_TIMEOUT')
    assert.throws(()=>finishCleanup(denied,primary),error=>{
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors[0],primary)
      assert.match(error.errors[1].message,/200202.*SIGKILL.*EPERM/)
      return true
    })
  } finally {process.kill=original}
})

test('CI 设备服务成功交接仅释放本组，取消时仍强杀且不误清理其他任务', () => {
  const original=process.kill,calls=[]
  try {
    process.kill=(pid,signal)=>{calls.push([pid,signal]);return true}
    const scope={seal(){},groups(){return new Set([200301,200302])},finish(){}}
    processCleanup(200301,{graceMs:0,scope}).finish({handoff:true})
    assert.deepEqual(calls,[[-200302,'SIGKILL']])
    calls.length=0
    const cancelled=processCleanup(200301,{graceMs:0,scope})
    cancelled.stop('SIGKILL');cancelled.finish({handoff:true})
    assert.ok(calls.some(([pid,signal])=>pid===-200301&&signal==='SIGKILL'),'取消不能以交接跳过清理')
    assert.ok(calls.every(([pid])=>[-200301,-200302].includes(pid)))
  } finally {process.kill=original}
})

test('CI 慢快照计入既有宽限，内外层失败不被快照故障覆盖', {timeout:10000}, async t => {
  const p=processFixture(t), original=process.env.PATH
  const tool=process.platform==='darwin'?'python3':'ps'
  const executable=execFileSync('which',[tool],{encoding:'utf8'}).trim()
  const ps=p.write('bin/'+tool, `#!${process.execPath}
const {spawnSync}=require('node:child_process');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,650);
const r=spawnSync(${JSON.stringify(executable)},process.argv.slice(2),{stdio:'inherit'});process.exit(r.status??1);
`)
  fs.chmodSync(ps,0o755)
  process.env.PATH=path.join(p.root,'bin')+path.delimiter+original
  try {
    const started=Date.now()
    await assert.rejects(runCommand(p.root,process.execPath,['-e','setInterval(()=>{},1000)'],path.join(p.root,'slow.log'),100),{code:'IOS_EXECUTION_TIMEOUT'})
    assert.ok(Date.now()-started<3000,'慢快照不增加第二轮清理宽限')
    // 清理前置失败仍不能把命令主错误（exit=7）抹掉；分别覆盖外层和实际内层 CLI。
    p.write('bin/'+tool,'#!/bin/sh\nexit 1\n');fs.chmodSync(ps,0o755)
    await assert.rejects(runCommand(p.root,process.execPath,['-e','process.exit(7)'],path.join(p.root,'failed.log'),1000),error=>{
      assert.ok(error instanceof AggregateError)
      assert.match(error.errors[0].message,/exit=7/)
      assert.ok(errorLeaves(error.errors[1]).some(item => /无法读取受管进程树/.test(item.message)))
      return true
    })
    p.write('scripts/lib/ios-app-full.sh','exit 7\n')
    const run=spawnSync(process.execPath,['scripts/ios-app.mjs','common'],{cwd:p.root,env:process.env,encoding:'utf8',timeout:3000})
    assert.equal(run.status,1,run.stderr)
    assert.match(run.stderr,/exit=7/);assert.match(run.stderr,/无法读取受管进程树/)
  } finally {process.env.PATH=original}
})

test('CI 数字进程树按平台选择提供器，超时或残缺拒绝，其他任务组不进入清理', () => {
  for(const platform of ['darwin','linux']) {
    let call
    const execute=(program,args,options)=>{call={program,args,options};return {status:0,stdout:'100 1 100\n101 100 101\n102 101 101\n200 1 200\n201 200 201\n'}}
    assert.deepEqual([...descendantGroups(100,700,{platform,execute})],[100,101])
    assert.equal(call.program,platform==='darwin'?'python3':'ps')
    assert.equal(call.options.timeout,700)
    assert.equal(call.options.killSignal,'SIGKILL')
    if(platform==='darwin')assert.deepEqual([call.args[0],path.basename(call.args[1]),call.args[2]],['-I','ios-host-diagnostics.py','--process-tree'])
    else assert.deepEqual(call.args,['-axo','pid=,ppid=,pgid='])
    for(const response of [{status:null,error:Object.assign(new Error('snapshot timeout'),{code:'ETIMEDOUT'})},
      {status:1,stderr:'failed'},{status:0,stdout:'100 invalid 100\n'}])
      assert.throws(()=>descendantGroups(100,700,{platform,execute:()=>response}),/无法读取|格式无效/)
  }
})

test('CI Darwin 原生进程树覆盖退出竞争、权限错误与截断上限，不读取命令参数或写入生产字节码', t => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-diagnostics-cache-'))
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }))
  const source=`
import ctypes, errno, importlib.util, sys
from unittest.mock import patch
assert sys.dont_write_bytecode, 'production imports must not mutate measured inputs'
sys.pycache_prefix=${JSON.stringify(cache)}
spec=importlib.util.spec_from_file_location('diagnostics',${JSON.stringify(path.join(repository,'scripts/lib/ios-host-diagnostics.py'))})
d=importlib.util.module_from_spec(spec);spec.loader.exec_module(d)
class Fn:
 def __init__(self,fn):self.fn=fn
 def __call__(self,*args):return self.fn(*args)
class Lib:
 def __init__(self,mode):
  self.mode=mode;self.calls=[];self.proc_listallpids=Fn(self.pids);self.proc_pidinfo=Fn(self.info)
 def pids(self,buffer,size):
  if buffer is None:return 40000 if self.mode=='oversize' else 3
  if self.mode=='truncated':return size//ctypes.sizeof(ctypes.c_int)
  if self.mode=='invalid':return -1
  for i,pid in enumerate([100,101,102]):buffer[i]=pid
  return 3
 def info(self,pid,flavor,arg,buffer,size):
  assert flavor==13 and arg==0
  self.calls.append(pid)
  if pid==102:
   ctypes.set_errno(errno.EACCES if self.mode=='denied' else errno.ESRCH);return 0
  row=ctypes.cast(buffer,ctypes.POINTER(d.BsdInfo)).contents
  row.pid=pid;row.ppid=1 if pid==100 else 100;row.pgid=pid;return size
for mode in ['good','denied','truncated','oversize','invalid']:
 lib=Lib(mode)
 with patch.object(d.sys,'platform','darwin'),patch.object(d.ctypes,'CDLL',return_value=lib):
  if mode=='good':assert d.observer().process_tree()==[(100,1,100),(101,100,101)]
  else:
   try:d.observer().process_tree()
   except RuntimeError:pass
   else:raise AssertionError(mode+' must fail')
print('NATIVE_PROCESS_TREE_BOUNDARIES_VERIFIED')
`
  const result=spawnSync('python3',['-I','-B','-c',source],{encoding:'utf8',timeout:5000})
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stdout,/NATIVE_PROCESS_TREE_BOUNDARIES_VERIFIED/)
  assert.deepEqual(fs.readdirSync(cache), [], 'importing the real tool must not produce bytecode')
})

test('CI 非 Darwin 宿主即使存在 zsh 也使用 Node 放行器，不受 SDK 平台伪装影响', async t => {
  const p = fixture(t), parent = commandScope(p.root, {})
  parent.bind(process.pid)
  const originalType = os.type, originalExists = fs.existsSync
  let managed, output = ''
  try {
    os.type = () => 'Linux'
    fs.existsSync = file => file === '/bin/zsh' || originalExists(file)
    try {
      managed = spawnManaged(process.execPath, ['-e', "console.log('HOST_GATE_OK')"], {
        cwd: p.root, env: parent.env, detached: true, stdio: ['ignore', 'pipe', 'pipe']
      }, { root: p.root, graceMs: 0 })
    } finally {
      os.type = originalType
      fs.existsSync = originalExists
    }
    const { child } = managed
    const ended = new Promise((resolve, reject) => {
      child.once('error', reject); child.once('close', resolve)
    })
    child.stdout.on('data', data => { output += data })
    child.stderr.resume()
    try {
      assert.equal(child.spawnfile, process.execPath)
      assert.equal(await ended, 0)
      assert.equal(output, 'HOST_GATE_OK\n')
    } finally {
      managed.cleanup.finish()
      await ended
    }
  } finally {
    os.type = originalType
    fs.existsSync = originalExists
    parent.finish()
  }
})

test('CI Node 放行器在父死亡且控制管道仍被持有时退出，不等待 EOF 或启动工具', { timeout: 10000 }, async t => {
  const p = fixture(t), pids = path.join(p.root, 'pids.json')
  const ready = path.join(p.root, 'keeper-ready'), marker = path.join(p.root, 'tool-started')
  const gateReady = path.join(p.root, 'gate-ready'), exitRequested = path.join(p.root, 'gate-exit-requested')
  const gateError = path.join(p.root, 'gate-error.log'), gateTerminal = path.join(p.root, 'gate-terminal.json')
  const probe = p.write('exit-probe.mjs', `
import fs from 'node:fs';
const write=fs.writeSync;
fs.writeSync=(fd,data,...args)=>{
  if(fd===4&&String(data).includes(${JSON.stringify('"stage":"waiting"')}))fs.writeFileSync(${JSON.stringify(gateReady)},'ready');
  return write(fd,data,...args);
};
const exit=process.exit;
process.exit=code=>{fs.writeFileSync(${JSON.stringify(exitRequested)},JSON.stringify({code,pid:process.pid}));exit(code)};
`)
  const workerFile = p.write('gate-owner.mjs', `
import fs from 'node:fs';import {spawn} from 'node:child_process';
const ids={worker:process.pid};
const publish=()=>{fs.writeFileSync(${JSON.stringify(pids + '.tmp')},JSON.stringify(ids));fs.renameSync(${JSON.stringify(pids + '.tmp')},${JSON.stringify(pids)})};
const gate=spawn(process.execPath,[${JSON.stringify(path.join(repository, 'scripts/lib/ios-process-launch.mjs'))},process.execPath,'-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`)}],{
  detached:true,env:{...process.env,MYBILL_LAUNCH_OWNER:String(process.pid),NODE_OPTIONS:${JSON.stringify('--import=' + probe)}},stdio:['ignore','ignore','pipe','pipe','pipe','ipc']
});
gate.stderr.on('data',data=>fs.appendFileSync(${JSON.stringify(gateError)},data));gate.once('close',code=>fs.writeFileSync(${JSON.stringify(gateTerminal)},JSON.stringify({code})));
ids.gate=gate.pid;publish();
gate.stdio[3].on('error',()=>{});gate.stdio[4].on('error',()=>{});
const keeper=spawn(process.execPath,['-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000)`)}],{
  detached:true,stdio:['ignore','ignore','ignore',gate.stdio[3],gate.stdio[4]]
});
ids.keeper=keeper.pid;publish();setInterval(()=>{},1000);
`)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const worker = spawn(process.execPath, [workerFile], { cwd: p.root, env, detached: true, stdio: ['ignore','ignore','pipe'] })
  let workerError = ''
  worker.stderr.on('data', data => { workerError += data })
  const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
  try {
    try { await waitForProcessState(() => fs.existsSync(ready) && fs.existsSync(gateReady) && fs.existsSync(pids) && JSON.parse(fs.readFileSync(pids)).keeper) }
    catch (error) {
      throw new Error(error.message + JSON.stringify({ready:fs.existsSync(ready),gateReady:fs.existsSync(gateReady),workerError,
      gateError:fs.existsSync(gateError)?fs.readFileSync(gateError,'utf8'):undefined,terminal:fs.existsSync(gateTerminal)?fs.readFileSync(gateTerminal,'utf8'):undefined,
      exit:fs.existsSync(exitRequested)?fs.readFileSync(exitRequested,'utf8'):undefined}),{cause:error}) }
    const ids = JSON.parse(fs.readFileSync(pids))
    assert.ok(isRunningProcess(ids.gate))
    worker.kill('SIGKILL')
    await ended
    try { await waitForProcessState(() => !isRunningProcess(ids.gate)) }
    catch (error) { throw new Error(error.message + ' (exit requested=' + fs.existsSync(exitRequested) + ')', { cause:error }) }
    assert.equal(JSON.parse(fs.readFileSync(exitRequested)).code, 1)
    assert.ok(isRunningProcess(ids.keeper), '控制管道持有者仍活着，退出不能依赖 EOF')
    assert.equal(fs.existsSync(marker), false)
  } finally {
    if (fs.existsSync(pids)) for (const pid of Object.values(JSON.parse(fs.readFileSync(pids)))) killOwnedGroup(pid)
    killOwnedGroup(worker.pid)
    await ended
  }
})

test('CI Node 放行器缺失、非法或不符的父身份即使取得 GO 也拒绝启动', async t => {
  const p = fixture(t), marker = path.join(p.root, 'unexpected-tool')
  for (const { owner, ipc } of [
    ...[undefined, '1', 'not-a-pid', String(process.pid + 1)].map(owner => ({ owner, ipc:true })),
    { owner:String(process.pid), ipc:false }
  ]) {
    const env = { ...process.env }
    delete env.MYBILL_LAUNCH_OWNER
    if (owner !== undefined) env.MYBILL_LAUNCH_OWNER = owner
    const child = spawn(process.execPath, [path.join(repository, 'scripts/lib/ios-process-launch.mjs'),
      process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`],
    { env, detached: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])] })
    let stderr = ''
    child.stderr.on('data', data => { stderr += data })
    const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    child.stdio[3].on('error', () => {}); child.stdio[4].on('error', () => {})
    child.stdio[4].resume(); child.stdio[4].end(); child.stdio[3].end('GO\n')
    try {
      assert.equal(await ended, 1)
      assert.equal(stderr, '')
      assert.equal(fs.existsSync(marker), false)
    } finally { killOwnedGroup(child.pid); await ended }
  }
})

test('CI 放行帧不等待父流 EOF，半帧和非法帧拒绝，启动轨迹不污染命令输出', {timeout:12000}, async t => {
  for(const shellGate of fs.existsSync('/bin/zsh')?[false,true]:[false])
  for(const frame of ['GO\n','fragmented','G','','GO\nextra']) {
    const child=spawn(shellGate?'/bin/zsh':process.execPath,[...(shellGate?['-f']:[]),path.join(repository,'scripts/lib/ios-process-launch.'+(shellGate?'sh':'mjs')),process.execPath,'-e',"if(process.env.MYBILL_LAUNCH_OWNER||process.send)throw Error('internal owner leaked');console.log('CONTROLLED_GATE_TOOL '+process.pid)"],
      {detached:true,env:{...process.env,...(shellGate?{}:{MYBILL_LAUNCH_OWNER:String(process.pid)})},stdio:['ignore','pipe','pipe','pipe','pipe',...(shellGate?[]:['ipc'])]})
    let stdout='',stderr='',trace=''
    child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);child.stdio[4].on('data',b=>trace+=b)
    child.stdio[4].end()
    child.stdio[3].allowHalfOpen=true
    const ended=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code))})
    try {
      const valid=frame==='GO\n'||frame==='fragmented'
      if(valid) {
        if(frame==='fragmented') {
          child.stdio[3].write('G');await waitForProcessState(()=>trace.includes('\"bytes\":1'))
          child.stdio[3].write('O');await waitForProcessState(()=>trace.includes('\"bytes\":2'))
          child.stdio[3].write('\n')
        } else child.stdio[3].write(frame)
        await waitForProcessState(()=>stdout.includes('CONTROLLED_GATE_TOOL'))
        assert.equal(child.stdio[3].writableEnded,false,'实际父流尚未 EOF，工具已经启动')
        child.stdio[3].end()
      } else child.stdio[3].end(frame)
      const code=await ended
      assert.equal(code,valid?0:1,stderr)
      if(valid) {assert.match(stdout,/^CONTROLLED_GATE_TOOL \d+\n$/);if(shellGate)assert.equal(stdout,'CONTROLLED_GATE_TOOL '+child.pid+'\n','macOS 放行后 exec 原位替换，不额外创建 Node 或改变进程组长')} else assert.equal(stdout,'')
      const events=trace.trim().split('\n').map(JSON.parse)
      assert.equal(events[0].stage,'waiting');assert.ok(events.every(v=>v.pid===child.pid&&v.uid===process.getuid()))
      assert.equal(events.some(v=>v.stage==='started'),valid)
    } finally {
      child.stdio[3].destroy();killOwnedGroup(child.pid);await ended
    }
  }
})

test('CI 迟到启动轨迹不能复活已关闭登记', t => {
  const p=fixture(t),scope=commandScope(p.root,{})
  const directory=JSON.parse(scope.env.MYBILL_PROCESS_SCOPE).directory
  scope.bind(200701);scope.noteLauncher({stage:'waiting',pid:200701})
  scope.finish()
  assert.equal(fs.existsSync(directory),false)
  scope.noteLauncher({stage:'exited',pid:200701})
  assert.equal(fs.existsSync(directory),false)
})

test('CI 诊断撤销信号通过真实命令入口清理子进程，预先撤销不启动命令', async t => {
  const p=fixture(t)
  // 本例验证正常取消，不把 Darwin 的 Python/libproc 冷启动预算误缩为 100ms。
  const {error,controller}=await cancelReadyCommand(p,'abort')
  assert.match(error.message,/取消/)
  assert.ok(!(error instanceof AggregateError),'正常取消不能带清理失败')
  const log=path.join(p.root,'not-started.log')
  await assert.rejects(runCommand(p.root,process.execPath,['-e','process.exit(0)'],log,1000,{signal:controller.signal}),/启动前已取消/)
  assert.equal(fs.existsSync(log),false)
})

test('CI 取消的慢快照在正式预算内完成，短宽限超时仍保留取消主因和清理失败', async t => {
  const p=fixture(t),original=process.env.PATH,tool=process.platform==='darwin'?'python3':'ps'
  const executable=execFileSync('which',[tool],{encoding:'utf8'}).trim()
  const snapshot=path.join(p.root,'snapshot-started')
  const shim=p.write('bin/'+tool,`#!${process.execPath}
const fs=require('node:fs'),{spawnSync}=require('node:child_process'),args=process.argv.slice(2);
if(args.includes('--process-tree')||args.includes('-axo')){
  fs.writeFileSync(${JSON.stringify(snapshot)},'started');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200);
}
const result=spawnSync(${JSON.stringify(executable)},args,{stdio:'inherit'});process.exit(result.status??1);
`)
  fs.chmodSync(shim,0o755)
  process.env.PATH=path.join(p.root,'bin')+path.delimiter+original
  try {
    for (const shortened of [false,true]) {
      const label=shortened?'short':'production'
      fs.rmSync(snapshot,{force:true})
      const {error}=await cancelReadyCommand(p,label,shortened?{cleanupGraceMs:100}:{})
      if(shortened){
        assert.ok(error instanceof AggregateError)
        assert.equal(error.code,'IOS_PROCESS_CLEANUP_FAILED')
        assert.match(error.errors[0].message,/取消/)
        const snapshotFailure = errorLeaves(error.errors[1]).find(item => /无法读取受管进程树/.test(item.message))
        assert.ok(snapshotFailure, '清理汇总必须保留实际快照失败')
        assert.equal(snapshotFailure.cause.code,'ETIMEDOUT')
        assert.equal(snapshotFailure.cause.path,tool)
      }else{
        assert.match(error.message,/取消/)
        assert.ok(!(error instanceof AggregateError),'正式预算内的慢快照必须完成清理')
      }
      // 短宽限也可能耗在工具冷启动、尚未来得及写标记；其真实 ETIMEDOUT/path 已在上方强断言。
      if(!shortened)assert.ok(fs.existsSync(snapshot),'必须实际执行慢快照，不能提前取消绕过延迟')
    }
  }finally{process.env.PATH=original}
})

for(const shortened of [false,true])
  test('CI 取消监听失效必须被独立截止拒绝：'+(shortened?'短宽限':'正常取消'),async t=>{
    const p=fixture(t),started=performance.now()
    await assert.rejects(cancelReadyCommand(p,'ignored',{ignoreAbort:true,...(shortened?{cleanupGraceMs:100}:{})}),
      {code:'TEST_CANCEL_DEADLINE'})
    assert.ok(performance.now()-started<10000,'截止失败及受控进程收尾不能等到 10 秒执行超时')
  })

test('CI 活动进程登记按父子范围隔离，关闭后拒绝续建，错误令牌和链接不能越界', (t) => {
  const p = fixture(t), root = commandScope(p.root, {}), other = commandScope(p.root, {})
  const left = commandScope(p.root, root.env), right = commandScope(p.root, root.env)
  try {
    root.bind(200001); other.bind(200002); left.bind(200003); right.bind(200004)
    assert.deepEqual([...left.groups()], [200003])
    assert.deepEqual([...other.groups()], [200002])
    assert.deepEqual([...root.groups()].sort(), [200001, 200003, 200004])
    left.seal()
    assert.throws(() => commandScope(p.root, left.env), /已关闭/)
    const continuing = commandScope(p.root, right.env)
    continuing.bind(200005)
    assert.ok(root.groups().has(200005))
    continuing.finish()
    const uncertain = commandScope(p.root, right.env)
    uncertain.bind(200006)
    uncertain.finish(new Error('controlled cleanup failure'))
    uncertain.finish()
    assert.throws(() => uncertain.bind(200007), /已绑定或关闭/)
    assert.ok(root.groups().has(200006), '清理失败的组仍由外层持有，不提前摘除')
    assert.throws(() => commandScope(p.root, uncertain.env), /已关闭/)
    const wrong = JSON.parse(root.env.MYBILL_PROCESS_SCOPE)
    wrong.nonce = JSON.parse(other.env.MYBILL_PROCESS_SCOPE).nonce
    assert.throws(() => commandScope(p.root, { MYBILL_PROCESS_SCOPE: JSON.stringify(wrong) }), /不匹配/)
    const context = JSON.parse(other.env.MYBILL_PROCESS_SCOPE), target = p.write('unrelated.txt', 'PRESERVE')
    fs.symlinkSync(target, path.join(context.directory, '.closed-' + context.member))
    assert.throws(() => other.seal())
    assert.equal(fs.readFileSync(target, 'utf8'), 'PRESERVE')
  } finally {
    left.finish(); right.finish(); root.finish(); other.finish()
  }
  assert.throws(() => commandScope(p.root, root.env), /ENOENT/)
  const unsafe = fixture(t), outside = path.join(p.root, 'outside')
  fs.mkdirSync(outside)
  fs.mkdirSync(path.join(unsafe.root, '.local'))
  fs.symlinkSync(outside, path.join(unsafe.root, '.local/ios'))
  assert.throws(() => commandScope(unsafe.root, {}), /父目录不能经链接/)
  assert.deepEqual(fs.readdirSync(outside), [])
})

test('CI 正式 CLI 本地 plan→run→result 与非法参数回归，不访问旧端或远端', (t) => {
  const p = fixture(t)
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), {
    recursive: true
  })
  p.write(
    'scripts/ios-ci.mjs',
    fs.readFileSync(path.join(repository, 'scripts/ios-ci.mjs'), 'utf8')
  )
  p.commit()
  // 本用例模拟本地入口，不能继承实际托管宿主的 Actions 汇总上下文。
  const env = { ...process.env, GH_TOKEN: '', GITHUB_TOKEN: '', GITHUB_ACTIONS: 'false' }
  delete env.IOS_CI_PLAN_STATUS
  delete env.IOS_CI_CHECKS_STATUS
  const cli = (...args) =>
    spawnSync(process.execPath, ['scripts/ios-ci.mjs', ...args], {
      cwd: p.root,
      encoding: 'utf8',
      env
    })
  const planned = cli('plan', 'secrets')
  assert.equal(planned.status, 0, planned.stderr)
  const output = JSON.parse(planned.stdout),
    dir = output.directory
  assert.equal(cli('result', '--results', dir).status, 1)
  assert.equal(cli('run', '--results', dir, '--group', 'linux').status, 0)
  const result = cli('result', '--results', dir)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).status, 'passed')
  assert.notEqual(
    cli('run', '--results', dir, '--group', 'linux').status,
    0,
    '失败/完成现场不能覆盖'
  )
  for (const args of [
    ['result', 'junk', '--results', dir],
    ['result', '--results', dir, '--base', p.base],
    ['run', '--results', dir, '--unknown', '1'],
    ['plan', 'change']
  ])
    assert.notEqual(cli(...args).status, 0, args.join(' '))
})

test('CI 原报告语义对账拒绝空单测、跳过、阶段缺失，即使被重新计算摘要也不能冒充通过', async (t) => {
  const p = processFixture(t),
    proof = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-fixture')
  const appReport = path.join(proof, 'app-tests.json'),
    scriptLog = path.join(proof, 'script-tests.log')
  p.write('scripts/ios-app.sh', `#!/bin/sh\nprintf 'CI_RESULT=${proof}\\n'\n`)
  const source = p.write('app/src/sample.ts','export const value=1')
  const rawCoverage = { [source]:{path:source,s:{0:1},statementMap:{0:{start:{line:1,column:0},end:{line:1,column:20}}},f:{},fnMap:{},b:{},branchMap:{}} }
  const metrics = {lines:{total:1,covered:1,pct:100},statements:{total:1,covered:1,pct:100},functions:{total:0,covered:0,pct:100},branches:{total:0,covered:0,pct:100}}
  const summary = {total:metrics,[source]:metrics}
  const coverageProof = p.write(path.relative(p.root,path.join(proof,'coverage-proof.json')),coverageReport(p.root,rawCoverage,summary))
  p.write(path.relative(p.root,path.join(proof,'coverage-final.json')),rawCoverage)
  p.write(path.relative(p.root,path.join(proof,'coverage-summary.json')),summary)
  const { directory } = prepare(p, 'app-common')
  p.write(path.relative(p.root, appReport), {
    success: true,
    numTotalTests: 1,
    numPassedTests: 1,
    numFailedTests: 0,
    numPendingTests: 0
  })
  p.write(
    path.relative(p.root, scriptLog),
    '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  )
  const startedAt = Date.now() - 2000
  const phases = requiredModePhases('common').map(([stage, coverage], i) => {
    const log = coverage === 'check/script-tests' ? scriptLog :
      p.write(path.relative(p.root, path.join(proof, `phase-${i}.log`)), 'phase completed\n')
    return { stage, coverage: [coverage], log, status: 'passed', startedAt, finishedAt: startedAt + 100,
      ...(coverage === 'check/app-tests' ? { report: appReport } : coverage === 'check/app-coverage' ? {report:coverageProof} : {}) }
  })
  p.write(path.relative(p.root, path.join(proof, 'result.json')), {
    scope: 'engineering',
    status: 'passed',
    mode: 'common',
    startedAt, finishedAt: startedAt + 200,
    timings: phases
  })
  await executeGroup(p.root, directory, 'linux')
  assert.equal(reconcile(p.root, directory).status, 'passed')
  const receiptFile = path.join(directory, 'app-common/receipt.json'),
    receipt = JSON.parse(fs.readFileSync(receiptFile))
  const report = receipt.reports.find(
    (r) => r.role === 'primary' && r.path.endsWith('-app-tests.json')
  )
  const { digest } = await import('../lib/ios-ci-plan.mjs')
  const primaryReport = receipt.reports.find((r) => r.primary && r.role === 'primary')
  const primaryFile = path.join(directory, 'app-common', primaryReport.path)
  const original = JSON.parse(fs.readFileSync(primaryFile))
  const proofFile = path.join(proof, 'result.json')
  fs.writeFileSync(proofFile, JSON.stringify({ ...original, timings: phases.slice(1) }))
  const incomplete = prepare(p, 'app-common', 'incomplete-phase')
  await assert.rejects(executeGroup(p.root, incomplete.directory, 'linux'), /缺少必需阶段/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(incomplete.directory, 'group-linux.json'))).status, 'failed')
  fs.writeFileSync(proofFile, JSON.stringify(original))
  for (const missing of phases) {
    const bytes = Buffer.from(JSON.stringify({ ...original, timings: phases.filter((p) => p !== missing) }))
    fs.writeFileSync(primaryFile, bytes)
    primaryReport.hash = digest(bytes)
    fs.writeFileSync(receiptFile, JSON.stringify(receipt))
    assert.equal(reconcile(p.root, directory).status, 'incomplete', missing.coverage[0])
  }
  const restored = Buffer.from(JSON.stringify(original))
  fs.writeFileSync(primaryFile, restored)
  primaryReport.hash = digest(restored)
  fs.writeFileSync(receiptFile, JSON.stringify(receipt))
  assert.equal(reconcile(p.root, directory).status, 'passed')
  for (const mutation of [
    { success: true, numTotalTests: 0, numPassedTests: 0, numFailedTests: 0, numPendingTests: 0 },
    { success: true, numTotalTests: 2, numPassedTests: 1, numFailedTests: 0, numPendingTests: 1 },
    { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0,
      testResults: [{ name: path.join(p.root, 'app/src/sample.spec.ts'),
        assertionResults: [{ fullName: 'actual failure', status: 'failed' }] }] }
  ]) {
    const bytes = Buffer.from(JSON.stringify(mutation))
    fs.writeFileSync(path.join(directory, 'app-common', report.path), bytes)
    report.hash = digest(bytes)
    fs.writeFileSync(receiptFile, JSON.stringify(receipt))
    assert.equal(reconcile(p.root, directory).status, 'incomplete')
  }
})

test('CI 纯单测和局部草稿组件不误选全部 UI，固定候选不能删除安全/原生门禁', (t) => {
  const p = fixture(t),
    r = registry(p.root)
  assert.deepEqual(
    selectSuites(r, 'change', ['app/src/composables/useLedgerDraft.spec.ts']).map((s) => s.name),
    ['secrets', 'app-common', 'workflow-quality']
  )
  const draft = selectSuites(r, 'change', ['app/src/components/DraftBackupNotice.vue']).map(
    (s) => s.name
  )
  assert.ok(draft.includes('ui-personal'))
  assert.ok(!draft.includes('ui-reports'))
  r.profiles.final = ['secrets']
  p.write('config/ios-ci.json', r)
  assert.throws(() => registry(p.root), /缺少必需/)
})

test('CI 计划和原报告可跨检出目录对账，不依赖生成报告主机的绝对路径', async (t) => {
  const p = fixture(t),
    { directory } = prepare(p)
  await executeGroup(p.root, directory, 'linux')
  const second = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-ci-portable-')))
  t.after(() => fs.rmSync(second, { recursive: true, force: true }))
  fs.cpSync(p.root, second, {
    recursive: true,
    filter: (source) => !path.relative(p.root, source).startsWith('.local')
  })
  const dest = resultsDirectory(second, '.local/ios/tmp/ai-agent/ios-ci-copy', true)
  fs.cpSync(directory, dest, { recursive: true })
  assert.equal(reconcile(second, dest).status, 'passed')
})

test('CI 新 Swift UI 用例必须接入选择器和专项，数据层修改不额外运行页面触摸', (t) => {
  const p = fixture(t),
    r = registry(p.root)
  const data = selectSuites(r, 'change', ['app/src/data/entries/lifecycleService.ts']).map(
    (s) => s.name
  )
  assert.ok(data.includes('native-sqlite'))
  assert.ok(!data.some((name) => name.startsWith('ui-')))
  const dictionaries = selectSuites(r, 'change', [
    'app/src/views/me/dictionaries/DictionaryDetailView.vue'
  ]).map((s) => s.name)
  assert.ok(dictionaries.includes('ui-dictionary-0') && dictionaries.includes('ui-dictionary-7'))
  fs.appendFileSync(
    path.join(p.root, 'app/ios/App/UITests/DictionaryTouchTests.swift'),
    '\nfunc testNewUnregisteredCase() {}\n'
  )
  assert.throws(() => registry(p.root), /新用例未接入/)
})

test('CI 源码摘要包含被 Git 忽略但仍被 App 消费的文件，不把生成资源当源码漂移', (t) => {
  const p = fixture(t)
  fs.appendFileSync(path.join(p.root, '.gitignore'), 'app/src/local.ts\napp/ios/App/App/public/\n')
  p.write('app/src/local.ts', 'before')
  const plan = createPlan(p.root, 'secrets')
  p.write('app/ios/App/App/public/generated.js', 'generated')
  assert.doesNotThrow(() => assertPlan(p.root, plan))
  p.write('app/src/local.ts', 'after')
  assert.throws(() => assertPlan(p.root, plan), /失效/)
})

test('CI 原页面与本地 API 消费接线命中实际领域专项，避免猜测的组件名漏检', (t) => {
  const p = fixture(t),
    r = registry(p.root)
  for (const file of [
    'app/src/components/ExpenseAdjustmentForm.vue',
    'app/src/views/LedgerView.vue',
    'app/src/api/ledgerLifecycle.ts',
    'app/src/api/expenseAdjustments.ts'
  ])
    assert.ok(
      selectSuites(r, 'change', [file]).some((s) => s.name === 'ui-lifecycle'),
      file
    )
  for (const [file, target] of [
    ['app/src/api/incomes.ts', 'ui-entry'],
    ['app/src/api/preferences.ts', 'ui-personal'],
    ['app/src/api/reports.ts', 'ui-reports'],
    ['app/src/api/dictionaries.ts', 'ui-dictionary-0']
  ])
    assert.ok(
      selectSuites(r, 'change', [file]).some((s) => s.name === target),
      file
    )
})

test('CI attempt 独立归档，最新失败不回退旧绿色，重复对账不覆盖原现场', async (t) => {
  const p = fixture(t),
    first = prepare(p, 'secrets', 'first-attempt')
  await executeGroup(p.root, first.directory, 'linux')
  const { archiveGroup } = await import('../lib/ios-ci-run.mjs')
  const base = archiveGroup(p.root, first.directory, 'linux', 1)
  const collected = prepare(p, 'secrets', 'collected')
  fs.cpSync(base, path.join(collected.directory, 'archives'), { recursive: true })
  assert.equal(reconcile(p.root, collected.directory).status, 'passed')
  assert.equal(reconcile(p.root, collected.directory).status, 'passed', '同一归档可只读重复对账')
  const failed = prepare(p, 'secrets', 'second-attempt')
  await assert.rejects(
    executeGroup(p.root, failed.directory, 'linux', {
      command: async () => {
        throw new Error('latest failed')
      }
    })
  )
  archiveGroup(p.root, failed.directory, 'linux', 2)
  const latest = prepare(p, 'secrets', 'latest-collected')
  fs.cpSync(base, path.join(latest.directory, 'archives'), { recursive: true })
  const result = reconcile(p.root, latest.directory)
  assert.equal(result.status, 'incomplete')
  assert.equal(result.suites[0].status, 'failed')
  assert.match(result.suites[0].reason, /latest failed/)
  assert.ok(fs.existsSync(path.join(latest.directory, 'archives/linux-1/secrets/receipt.json')))
  assert.equal(
    reconcile(p.root, collected.directory, 'failure').status,
    'incomplete',
    '无新归档但 job 失败仍不能通过'
  )
})

test('CI 最新 attempt 缺失/错误计划不能回退旧组，机器回执不可用旧源码冒充', async (t) => {
  const p = fixture(t),
    first = prepare(p, 'secrets', 'first')
  await executeGroup(p.root, first.directory, 'linux')
  const { archiveGroup } = await import('../lib/ios-ci-run.mjs')
  const base = archiveGroup(p.root, first.directory, 'linux', 1)
  const second = path.join(base, 'linux-2')
  fs.mkdirSync(second)
  fs.writeFileSync(
    path.join(second, 'attempt.json'),
    JSON.stringify({ group: 'linux', attempt: 2 })
  )
  const target = prepare(p, 'secrets', 'missing-latest')
  fs.cpSync(base, path.join(target.directory, 'archives'), { recursive: true })
  assert.throws(() => reconcile(p.root, target.directory), /ENOENT/)
  fs.writeFileSync(
    path.join(target.directory, 'archives/linux-2/ci-plan.json'),
    JSON.stringify({ id: 'old' })
  )
  assert.throws(() => reconcile(p.root, target.directory), /不是当前计划/)
})

test('CI prepare 固定计划制品名供失败组重跑使用，错误汇总刷新旧绿色而不伪报成功', (t) => {
  const p = fixture(t)
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), {
    recursive: true
  })
  p.write(
    'scripts/ios-ci.mjs',
    fs.readFileSync(path.join(repository, 'scripts/ios-ci.mjs'), 'utf8')
  )
  p.commit()
  const event = p.write('.local/dispatch.json', { inputs: { verification: 'scripts' } }),
    output = p.write('.local/output', '')
  const env = {
    ...process.env,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: event,
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ID: '1234',
    GITHUB_RUN_ATTEMPT: '1'
  }
  const planned = spawnSync(process.execPath, ['scripts/ios-ci.mjs', 'prepare'], {
    cwd: p.root,
    encoding: 'utf8',
    env
  })
  assert.equal(planned.status, 0, planned.stderr)
  assert.match(fs.readFileSync(output, 'utf8'), /artifact=ios-ci-plan-1/)
  const { directory } = JSON.parse(planned.stdout),
    absolute = path.join(p.root, directory)
  const plan = JSON.parse(fs.readFileSync(path.join(absolute, 'ci-plan.json')))
  plan.suites = []
  fs.writeFileSync(path.join(absolute, 'ci-plan.json'), JSON.stringify(plan))
  fs.writeFileSync(
    path.join(absolute, 'ci-result.json'),
    JSON.stringify({ status: 'passed', completeCandidate: true })
  )
  const result = spawnSync(
    process.execPath,
    ['scripts/ios-ci.mjs', 'result', '--results', directory],
    { cwd: p.root, encoding: 'utf8', env }
  )
  assert.equal(result.status, 1)
  assert.equal(JSON.parse(result.stdout).completeCandidate, false)
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(absolute, 'ci-result.json'))).status,
    'incomplete'
  )
})

test('CI 普通 iOS 工具测试自动接入，同一叶子入口实际执行，不混入旧端测试或跟随链接', (t) => {
  const p = fixture(t)
  p.write(
    'scripts/lib/ios-checks.mjs',
    fs.readFileSync(path.join(repository, 'scripts/lib/ios-checks.mjs'), 'utf8')
  )
  p.write('scripts/lib/ios-test-reports.mjs', fs.readFileSync(path.join(repository, 'scripts/lib/ios-test-reports.mjs'), 'utf8'))
  p.write('scripts/lib/ios-script-files.mjs', fs.readFileSync(path.join(repository, 'scripts/lib/ios-script-files.mjs'), 'utf8'))
  p.write(
    'scripts/tests/ios-added.test.mjs',
    "import {test} from 'node:test';test('auto registered',()=>{});\n"
  )
  p.write('scripts/tests/web-legacy.test.mjs', "throw new Error('old endpoint must not run')\n")
  const result = spawnSync(process.execPath, ['scripts/lib/ios-checks.mjs', 'run-script-tests'], {
    cwd: p.root,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /auto registered/)
  const definition = checkDefinition(p.root, p.root, 'script-tests')
  assert.deepEqual(definition.args, ['scripts/lib/ios-checks.mjs', 'run-script-tests'])
  p.write('scripts/tests/ios-added.test.mjs', "import {test} from 'node:test';test('runs',()=>{});test.todo('required regression');\n")
  const pending = spawnSync(process.execPath, definition.args, { cwd: p.root, encoding: 'utf8' })
  assert.notEqual(pending.status, 0)
  assert.match(pending.stderr, /TODO/)
  p.write('scripts/tests/ios-added.test.mjs', "import {test} from 'node:test';test('runs',()=>{});test.skip('unregistered skip');\n")
  const skipped = spawnSync(process.execPath, definition.args, { cwd: p.root, encoding: 'utf8' })
  assert.notEqual(skipped.status, 0)
  assert.match(skipped.stderr, /跳过/)
  fs.symlinkSync(
    path.join(p.root, 'scripts/tests/ios-added.test.mjs'),
    path.join(p.root, 'scripts/tests/ios-link.test.mjs')
  )
  const rejected = spawnSync(process.execPath, ['scripts/lib/ios-checks.mjs', 'run-script-tests'], {
    cwd: p.root,
    encoding: 'utf8'
  })
  assert.notEqual(rejected.status, 0)
})


test('工具回归叶子在未完成时实时保留进度，终态仍拒绝实际失败', async (t) => {
  const p = fixture(t)
  for (const name of ['ios-checks.mjs', 'ios-test-reports.mjs', 'ios-script-files.mjs'])
    p.write('scripts/lib/' + name, fs.readFileSync(path.join(repository, 'scripts/lib', name), 'utf8'))
  const release = path.join(p.root, 'release')
  p.write('scripts/tests/ios-progress.test.mjs', `
    import { test } from 'node:test';
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    test('progress before terminal', { timeout: 5000 }, async () => {
      console.log('REGRESSION_READY');
      while (!fs.existsSync(${JSON.stringify(release)}))
        await new Promise(resolve => setTimeout(resolve, 10));
      assert.fail('intentional terminal failure');
    });
  `)
  const child = spawn(process.execPath, ['scripts/lib/ios-checks.mjs', 'run-script-tests'], {
    cwd: p.root, stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = '', errors = '', timer
  const completed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  child.stderr.on('data', chunk => { errors += chunk })
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('progress buffered until completion')), 3500)
      child.stdout.on('data', chunk => {
        output += chunk
        if (output.includes('REGRESSION_READY')) resolve()
      })
    })
    assert.equal(child.exitCode, null, '进度须在测试结束之前可读')
  } finally {
    clearTimeout(timer)
    fs.writeFileSync(release, 'continue')
    const exit = await completed
    assert.notEqual(exit, 0, output + errors)
  }
  assert.match(output, /intentional terminal failure/)
})


test('T11 报表专项覆盖新计算和原页面消费者，完整触摸要求多维实际执行与回读', t => {
  const r = registry(fixture(t).root)
  for(const file of ['app/src/data/reports/dimensionReports.ts','app/src/data/reports/reportMath.ts',
    'app/test-support/dimensionReportScenarios.ts','app/src/composables/useReportData.ts','app/src/views/ReportView.vue']) {
    assert.ok(selectSuites(r,'change',[file]).some(s=>s.name==='ui-report-dimensions'),file)
  }
  assert.ok(!selectSuites(r,'change',['app/src/data/reports/dimensionReports.spec.ts']).some(s=>s.kind==='ui'))
  const phases = requiredModePhases('ios-touch')
  assert.ok(phases.some(([, , log])=>log==='touch-dimensions.log'))
  assert.ok(phases.some(([, , log])=>log==='touch-dimensions-readback.log'))
})

test('T12 文件/数据管理分流使用同一专项，完整报告缺失文件触摸或回读均拒绝', t => {
  const r=registry(fixture(t).root)
  for(const file of ['app/src/components/DataManagementActions.vue','app/src/api/exports.ts','app/src/data/management/dataManagement.ts','app/src/platform/ledgerTransfers.ts','app/src/data/entries/querySql.ts','app/src/data/ledgerDatabase.ts','app/src/Views/ProfileView.vue'.replace('Views','views')]) {
    const selected = selectSuites(r,'change',[file]).map(s=>s.name)
    assert.ok(selected.includes('ui-data-management'),file)
    assert.ok(!selected.includes('touch'),file)
  }
  assert.ok(!selectSuites(r,'change',['app/src/data/management/dataManagement.spec.ts']).some(s=>s.name==='ui-data-management'))
  assert.equal(r.suites['ui-data-management'].scenario,'data-cycle')
  const phases=requiredModePhases('ios-touch')
  assert.ok(phases.some(([,,log])=>log==='touch-data.log'))
  assert.ok(phases.some(([,,log])=>log==='touch-data-readback.log'))
})


test('T12 CSV 索引迁移和受管续作分别进入原生与脚本套件，不自动扩大完整触摸', t => {
  const r=registry(fixture(t).root)
  for(const file of ['app/src/data/migrations/0009_csv_export.sql','app/src/data/migrations/0009_schema.json']) {
    const names=selectSuites(r,'change',[file]).map(s=>s.name)
    assert.ok(names.includes('app-common')&&names.includes('native-sqlite'))
    assert.ok(!names.includes('touch'))
  }
  for(const file of ['scripts/fixtures/ios-ui-baseline.py','scripts/fixtures/ios_data_management.py','scripts/fixtures/dictionary-touch.py']) {
    const names=selectSuites(r,'change',[file]).map(s=>s.name)
    assert.ok(names.includes('scripts')&&names.includes('scripts-macos'),file)
    assert.ok(!names.includes('touch'),file)
  }
})


test('CI 预热宿主观察器保留主退出码，仅记录本轮树的实际 PGID 和 UID', {timeout:15000}, async t => {
  for(const managed of [false,true])await t.test(managed?'观察至管理完成':'启动即停止',async t=>{
  const p=fixture(t)
  const code=`
    const fs=require('node:fs'),path=require('node:path');
    (async()=>{
      const {commandScope}=await import(${JSON.stringify(new URL('../lib/ios-process-scope.mjs',import.meta.url).href)});
      const own=commandScope(process.cwd(),{});own.bind(process.pid);
      const foreign=commandScope(process.cwd(),{});foreign.bind(process.ppid);
      const directory=JSON.parse(foreign.env.MYBILL_PROCESS_SCOPE).directory;
      const header=path.join(directory,'scope.json'),value=JSON.parse(fs.readFileSync(header));
      value.owner=process.ppid;fs.writeFileSync(header,JSON.stringify(value));
      const base=path.join(process.cwd(),'.local/ios/tmp/ai-agent');
      const until=Date.now()+8000;
      let published=false, managedAt=0;
      const timer=setInterval(()=>{
        const file=fs.readdirSync(base).find(n=>n.startsWith('ios-host-processes-'));
        const text=file?fs.readFileSync(path.join(base,file),'utf8'):'';
        if(process.platform!=='darwin') {clearInterval(timer);process.exit(7)}
        if(text.includes('"process": {"pid": '+process.pid)&&!published) {
          const boot=path.join(base,'ios-debug-owned');fs.mkdirSync(boot);
          fs.writeFileSync(path.join(boot,'boot-readiness.json'),JSON.stringify({scope:'environment',status:'passed',afterBoot:${managed}?'close':undefined}));published=true;
          if(${managed}){managedAt=Date.now();fs.writeFileSync(path.join(boot,'boot-lifecycle.json'),JSON.stringify({status:'running',commands:[{pid:process.pid,startedAt:Date.now()}]}))}
        }
        if(${managed}&&managedAt>0){
          if(text.includes('"observationComplete": "boot-ready"')){clearInterval(timer);process.exit(9)}
          if(Date.now()-managedAt>750){fs.writeFileSync(path.join(base,'ios-debug-owned/boot-lifecycle.json'),JSON.stringify({status:'passed'}));managedAt=-1}
        }
        if(text.includes('"observationComplete": "boot-ready"')) {clearInterval(timer);process.exit(7)}
        else if(Date.now()>until){clearInterval(timer);process.exit(8)}
      },20);
    })();
  `
  const child=spawn('python3',[path.join(repository,'scripts/lib/ios-host-diagnostics.py'),'--',process.execPath,'-e',code],
    {cwd:p.root,detached:true,stdio:['ignore','pipe','pipe']})
  let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdout.resume()
  const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
  assert.equal(status,7,stderr)
  const base=path.join(p.root,'.local/ios/tmp/ai-agent')
  const file=fs.readdirSync(base).find(n=>n.startsWith('ios-host-processes-'))
  const rows=fs.readFileSync(path.join(base,file),'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(rows.at(-1).commandExit,7)
  if(process.platform==='darwin') {
    assert.equal(rows[0].self.pid,child.pid)
    assert.equal(rows[0].self.uid,process.getuid())
    assert.equal(rows[0].self.ppid,process.pid)
    assert.equal(rows[0].self.pgid,child.pid)
    assert.ok(rows.some(r=>r.process?.ppid===child.pid&&r.process.uid===process.getuid()&&r.process.pgid>1))
    assert.ok(rows.every(r=>r.process?.pid!==child.pid),'外部父进程不能被登记冒充为本轮命令树')
    const stopped=rows.findIndex(r=>r.observationComplete==='boot-ready')
    assert.ok(stopped>0)
    assert.ok(rows.slice(stopped+1).every(r=>!r.process&&!r.load),'预检通过后不干扰后续测量')
  } else assert.match(rows[0].unavailable,/requires Darwin/)
  })
})


test('CI 宿主聚合必须显式请求且只在托管 macOS 开放，本机拒绝前不启动命令', t => {
  const p=fixture(t),marker=path.join(p.root,'should-not-run')
  for(const env of [{GITHUB_ACTIONS:'false',RUNNER_OS:'macOS'},{GITHUB_ACTIONS:'true',RUNNER_OS:'Linux'}]) {
    const result=spawnSync('python3',[path.join(repository,'scripts/lib/ios-host-diagnostics.py'),'--host-summary','--',
      process.execPath,'-e',`require('node:fs').writeFileSync(${JSON.stringify(marker)},'unexpected')`],
      {cwd:p.root,env:{...process.env,...env},encoding:'utf8',timeout:3000})
    assert.equal(result.status,1,result.stderr)
    assert.match(result.stderr,/host summary requires/)
    assert.equal(fs.existsSync(marker),false)
  }
})


test('CI 冷启动前解析官方 simctl 原生工具，校验版本、许可准备和来源且不执行安装', async () => {
  const framework='/Library/Developer/PrivateFrameworks/CoreSimulator.framework'
  const target=framework+'/Versions/A/Resources/bin/simctl'
  const entry='/Applications/Xcode.app/Contents/Developer/usr/bin/simctl'
  const wrapper='#!/bin/bash\nEXPECTED_VERSION="1171.7"\nexec "'+target+'" "${@}"\n'
  for(const mode of ['valid','equal','sdk-user-owned','quote-variant','old','bad-version','bad-owner','writable','bad-target','outside','unknown','binary']) {
    const calls=[],closed=[]
    const bytes=file=>file===entry&&mode!=='binary'?Buffer.from(mode==='unknown'?'#!/bin/sh\nexec custom-tool "$@"':mode==='quote-variant'?wrapper.replace('EXPECTED_VERSION="1171.7"',"EXPECTED_VERSION='1171.7'").replace('"${@}"','"$@"'):wrapper):
      Buffer.from(mode==='bad-target'?'not executable':'cffaedfe','hex')
    const files={existsSync:()=>true,statSync:file=>({isFile:()=>true,uid:file===target&&mode==='bad-owner'?process.getuid()+1:file===entry&&mode==='sdk-user-owned'?process.getuid():0,
      mode:file===target&&mode==='writable'?0o100777:file===entry&&mode==='sdk-user-owned'?0o100775:0o100755}),
      realpathSync:()=>mode==='outside'?'/tmp/other':target,
      openSync:file=>file,closeSync:file=>closed.push(file),
      readSync:(file,buffer)=>{const value=bytes(file);value.copy(buffer);return value.length}}
    const command=async(program,args)=>{
      calls.push([program,...args])
      if(program==='xcrun')return {text:entry}
      if(program==='/usr/libexec/PlistBuddy')return {text:mode==='old'?'1171.6':mode==='equal'?'1171.7.0':mode==='bad-version'?'invalid':'1174.21'}
      assert.equal(program,'xcodebuild');assert.deepEqual(args,['-checkFirstLaunchStatus']);return {text:''}
    }
    if(['old','bad-version','bad-owner','writable','bad-target','outside'].includes(mode))
      await assert.rejects(resolveSimctl(command,{files}),/CoreSimulator/)
    else {
      const result=await resolveSimctl(command,{files})
      assert.equal(result.program,mode==='unknown'?'xcrun':mode==='binary'?entry:target)
      assert.deepEqual(result.prefix,mode==='unknown'?['simctl']:[])
      if(['valid','equal','sdk-user-owned','quote-variant'].includes(mode))assert.equal(calls.filter(c=>c[0]==='xcodebuild').length,1)
      if(mode==='unknown')assert.equal(result.reason,'unrecognized-wrapper')
    }
    assert.ok(!calls.some(c=>c.includes('-runFirstLaunch')))
    assert.equal(closed.filter(f=>f===entry).length,1)
    calls.length=0
    if(['old','bad-version','bad-owner','writable','bad-target','outside'].includes(mode))
      await assert.rejects(resolveSimctl(command,{files,firstLaunch:false}),/CoreSimulator/)
    else await resolveSimctl(command,{files,firstLaunch:false})
    assert.ok(!calls.some(c=>c[0]==='xcodebuild'),'关闭/暂停仍校验工具来源和版本，但不重复首次启动检查')
  }
})


test('原生启动终态必须匹配单个本轮 UUID，未完成、错误设备及空日志不能通过', () => {
  const id='11111111-1111-4111-8111-111111111111'
  const header='Monitoring boot status for owned ('+id+').\n'
  const finished='Status=4294967295, isTerminal=YES, Elapsed=00:01.\n\tFinished\n'
  assert.equal(assertBootStatus(header+finished,id),'Booted')
  assert.equal(assertBootStatus(header+'Device already booted, nothing to do.\n',id),'Booted')
  for(const text of ['',finished,header+'Status=0, isTerminal=NO\n',header+finished+header,header+finished+'Status=0, isTerminal=NO\n',
    (header+finished).replace(id,'22222222-2222-4222-8222-222222222222')])assert.throws(()=>assertBootStatus(text,id),/原生启动成功终态/)
  assert.throws(()=>assertBootStatus('x'.repeat(262145),id),/过大/)
})


test('CI 纯环境先关闭再查源码，关闭失败只尝试一次且源码漂移仍被拒绝', async t => {
  const originalPlatform=Object.getOwnPropertyDescriptor(process,'platform'),originalPath=process.env.PATH
  const realGit=execFileSync('which',['git'],{encoding:'utf8'}).trim()
  Object.defineProperty(process,'platform',{value:'darwin'})
  try {
    for(const mode of ['passed','close-failed','source-changed']) {
      const p=fixture(t), hot=path.join(p.root,'.local/hot'),violation=path.join(p.root,'.local/git-while-hot')
      const git=p.write('bin/git',`#!${process.execPath}
const fs=require('node:fs');if(fs.existsSync(${JSON.stringify(hot)})){
 fs.writeFileSync(${JSON.stringify(violation)},'unexpected');process.exit(19);
}
const r=require('node:child_process').spawnSync(${JSON.stringify(realGit)},process.argv.slice(2),{stdio:'inherit'});process.exit(r.status??1);
`)
      fs.chmodSync(git,0o755)
      const {directory}=prepare(p,'simulator-boot','close-'+mode),{session}=environmentSession(p)
      process.env.PATH=path.join(p.root,'bin')+path.delimiter+originalPath
      let closes=0
      const command=async(_root,_program,args)=>{
        assert.equal(args[2],'create');assert.equal(args.at(-1),'close');fs.writeFileSync(hot,'owned');closes++
        if(mode==='close-failed')throw new Error('CONTROLLED_CLOSE_FAILURE')
        fs.unlinkSync(hot)
        if(mode==='source-changed')p.write('app/src/changed.ts','changed after closing')
        return 'SESSION='+session+'\n'
      }
      if(mode==='passed') {
        await executeGroup(p.root,directory,'macos',{command})
        assert.equal(reconcile(p.root,directory).status,'passed')
      } else await assert.rejects(executeGroup(p.root,directory,'macos',{command}),mode==='close-failed'?/CONTROLLED_CLOSE_FAILURE/:/源码/)
      assert.equal(closes,1);assert.equal(fs.existsSync(violation),false)
      process.env.PATH=originalPath
    }
  } finally {Object.defineProperty(process,'platform',originalPlatform);process.env.PATH=originalPath}
})

test('CI 含原生业务先暂停再复用同一会话，环境专项不提前删除设备', async t => {
  const original=Object.getOwnPropertyDescriptor(process,'platform');Object.defineProperty(process,'platform',{value:'darwin'})
  try {
    const p=fixture(t),config=JSON.parse(fs.readFileSync(path.join(p.root,'config/ios-ci.json')))
    config.profiles.app.unshift('simulator-boot');p.write('config/ios-ci.json',config)
    const {directory}=prepare(p,'app','quiesce'),{session}=environmentSession(p,'suspend'),calls=[]
    await assert.rejects(executeGroup(p.root,directory,'macos',{command:async(_root,_program,args)=>{
      calls.push(args)
      if(args[2]==='create'){assert.equal(args.at(-1),'suspend');return 'SESSION='+session+'\n'}
      if(args[2]==='suspend'||args[2]==='close'){assert.equal(args.at(-1),session);return ''}
      assert.equal(args[1],'ios-build');assert.equal(calls.some(a=>a[2]==='close'),false)
      throw new Error('CONTROLLED_AFTER_ENVIRONMENT')
    }}),/CONTROLLED_AFTER_ENVIRONMENT/)
    assert.deepEqual(calls.map(a=>a[2]??a[1]),['create','ios-build','close'])
  } finally {Object.defineProperty(process,'platform',original)}
})


test('CI 停滞短栈只读取本轮同用户原生命令，采样失败不覆盖主结果且仅清理自建采样器', t => {
  const p=fixture(t)
  const source=`
import importlib.util, os
from pathlib import Path
spec=importlib.util.spec_from_file_location('diagnostics',${JSON.stringify(path.join(repository,'scripts/lib/ios-host-diagnostics.py'))})
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Child:
 def __init__(self): self.code=None; self.kills=0
 def poll(self): return self.code
 def kill(self): self.kills+=1; self.code=-9
 def wait(self,timeout): return self.code
rows=[]; calls=[]; clock=[100]; children=[]
def factory(args,**kwargs):
 calls.append(args); c=Child(); children.append(c); return c
s=m.StallSample(Path(${JSON.stringify(p.root)}),rows.append,factory,lambda:clock[0])
info={'pid':2001,'uid':os.getuid(),'comm':'simctl'}
for owned,state,at in [(False,info,0),(True,{**info,'uid':os.getuid()+1},0),(True,{**info,'comm':'other-task'},0),(True,info,99000),(True,info,float('nan')),(True,{**info,'pid':9999},0)]:
 s.poll(2001,state,owned,at,lambda:100)
assert not calls
s.poll(2001,info,True,0,lambda:100)
assert len(calls)==1 and calls[0][:4]==['/usr/bin/sample','2001','1','10']
s.poll(2001,info,True,0,lambda:100); assert len(calls)==1
clock[0]=106;s.reap();assert children[0].kills==1 and s.active is None
s.poll(2001,info,True,0,lambda:100);assert len(calls)==1
s.poll(2002,{**info,'pid':2002},True,0,lambda:100);s.reap(final=True);assert children[-1].kills==1
s=m.StallSample(Path(${JSON.stringify(p.root)}),rows.append,lambda *a,**k:(_ for _ in ()).throw(OSError('controlled sample unavailable')))
s.poll(2003,{**info,'pid':2003},True,0,lambda:100);assert rows[-1]['stallSample']=='unavailable'
print('SCOPED_STALL_SAMPLE_VERIFIED')
`
  const out=spawnSync('python3',['-B','-c',source],{encoding:'utf8',timeout:3000})
  assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/SCOPED_STALL_SAMPLE_VERIFIED/)
})

test('完整入口销毁只调用 delete，借用只暂停，删除失败及原主失败均保留', t => {
  const p=fixture(t)
  const source=fs.readFileSync(path.join(repository,'scripts/lib/ios-app-full.sh'),'utf8')
  const cleanup=source.match(/^cleanup\(\) \{[\s\S]*?^\}/m)?.[0]
  assert.ok(cleanup)
  for(const [name,borrowed,state,deleteExit,prior,expected,operations] of [
    ['owned',0,'Booted',0,0,0,['delete']],
    ['borrowed',1,'Booted',0,0,0,['list','shutdown']],
    ['suspended',1,'Shutdown',0,0,0,['list']],
    ['delete-failed',0,'Booted',7,0,1,['delete']],
    ['primary-failed',0,'Booted',0,7,7,['delete']]
  ]) {
    const log=path.join(p.root,name+'.log'),id='11111111-1111-4111-8111-111111111111'
    const script=`SIMULATOR_ID=${id}\nSIMULATOR_BORROWED=${borrowed}\nCRASH_TEST_PID=''\nRUN_DIRECTORY=${JSON.stringify(p.root)}
xcrun() {
 printf '%s\\n' "$2" >> ${JSON.stringify(log)}
 if [[ "$2" = list ]]; then printf '%s\\n' '${JSON.stringify({devices:{runtime:[{udid:id,state}]}})}'; fi
 if [[ "$2" = delete ]]; then return ${deleteExit}; fi
 return 0
}
${cleanup}
(exit ${prior})
cleanup
`
    const out=spawnSync('/bin/bash',['--noprofile','--norc','-c',script],{encoding:'utf8',timeout:3000})
    assert.equal(out.status,expected,out.stderr)
    assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n'),operations,name)
  }
})

test('本地按变更与远端常规分流不丢专项，最终仍包含完整原生与容量且拒绝篡改位置', t => {
  const p=fixture(t),r=registry(p.root)
  for(const file of ['app/src/App.vue','app/src/data/ledgerDatabase.ts','scripts/lib/ios-processes.mjs']) {
    const remote=selectSuites(r,'pull-request',[file])
    assert.ok(remote.every(s=>['secrets','quality','check','engineering','audit'].includes(s.kind)),file)
    const local=selectSuites(r,'change',[file],{execution:'local'})
    assert.ok(local.some(s=>['full','ui','environment'].includes(s.kind)),file)
    assert.ok(local.every(s=>!r.onDemandSuites.includes(s.name)),file)
  }
  for(const name of ['simulator-boot','native-sqlite','touch','recovery','scale-10000','final','install-gate']) {
    assert.throws(()=>createPlan(p.root,name,{execution:'remote'}),/远端仅运行常规/)
    assert.throws(()=>requestedScope('workflow_dispatch',{inputs:{verification:name}}),/远端仅接受/)
    assert.throws(()=>requestedScope('push',{ref:'refs/tags/ios-ci/'+name+'/candidate'}))
  }
  const final=createPlan(p.root,'final')
  assert.equal(final.execution,'local')
  for(const n of ['native-sqlite','touch','scale-10000','scale-100000'])assert.ok(final.suites.some(s=>s.name===n),n)
  const altered=structuredClone(final);altered.execution='remote'
  assert.throws(()=>assertPlan(p.root,altered),/远端仅运行常规|失效/)
  p.write('app/src/views/LedgerView.vue','changed')
  const plan=createPlan(p.root,'pull-request',{base:p.base})
  assert.ok(plan.localRequired.some(s=>s.name==='ui-query-input'))
  const directory=resultsDirectory(p.root,'.local/ios/tmp/ai-agent/ios-ci-remote-report',true)
  fs.writeFileSync(path.join(directory,'ci-plan.json'),JSON.stringify(plan))
  const report=reconcile(p.root,directory,'success','success')
  assert.equal(report.status,'incomplete','未执行的常规检查不能通过')
  assert.equal(report.execution,'remote')
  assert.equal(report.completeCandidate,false)
  assert.ok(report.localRequired.some(s=>s.suite==='ui-query-input' && s.status==='not-verified-here'))
  assert.match(fs.readFileSync(path.join(directory,'ci-result.md'),'utf8'),/本地专项（本运行未验证）/)
  const alteredLocal=structuredClone(plan);alteredLocal.localRequired=[]
  assert.throws(()=>assertPlan(p.root,alteredLocal),/失效/)
  p.write('app/src/views/LedgerView.vue','changed again')
  assert.throws(()=>assertPlan(p.root,plan),/失效/)
})

test('真实远端入口在任何启动前拒绝本地模拟器计划，result 不沿用旧绿色',t=>{
  const p=processFixture(t)
  p.write('scripts/ios-ci.mjs',fs.readFileSync(path.join(repository,'scripts/ios-ci.mjs'),'utf8'))
  p.commit()
  const directory=path.join(p.root,'.local/ios/tmp/ai-agent/ios-ci-remote-native-reject')
  // Generate the fixture through its own CLI/module graph before exercising the remote refusal.
  const prepared=spawnSync(process.execPath,['scripts/ios-ci.mjs','plan','simulator-boot','--execution','local','--results',directory],{
    cwd:p.root,env:{...process.env,GITHUB_ACTIONS:'false'},encoding:'utf8'})
  assert.equal(prepared.status,0,prepared.stderr)
  const plan=JSON.parse(fs.readFileSync(path.join(directory,'ci-plan.json')))
  assert.equal(plan.execution,'local')
  assert.deepEqual(plan.suites.map(s=>s.name),['simulator-boot'])
  assert.doesNotThrow(()=>assertPlan(p.root,plan),'父进程与真实 CLI 的计划须一致，不能先被失效计划遮蔽')
  const invoke=mode=>spawnSync(process.execPath,['scripts/ios-ci.mjs',mode,'--results',directory,...(mode==='run'?['--group','macos']:[])],{
    cwd:p.root,env:{...process.env,GITHUB_ACTIONS:'true',IOS_CI_PLAN_STATUS:'success',IOS_CI_CHECKS_STATUS:'success'},encoding:'utf8'})
  const run=invoke('run');assert.equal(run.status,1);assert.match(run.stderr,/远端拒绝本地计划/)
  assert.deepEqual(fs.readdirSync(directory),['ci-plan.json'],'拒绝前不创建执行组、套件或设备')
  p.write(path.relative(p.root,path.join(directory,'ci-result.json')),{status:'passed',completeCandidate:true})
  const result=invoke('result');assert.equal(result.status,1,result.stderr)
  const value=JSON.parse(result.stdout);assert.equal(value.status,'incomplete');assert.equal(value.completeCandidate,false)
})


test('本地必需证据核验重读原报告，拒绝遗漏、失败、篡改、远端冒充及输入失效并保留历史', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    const p = processFixture(t)
    const base = p.commit()
    p.write('scripts/lib/ios-processes.mjs', '// controlled changed implementation')
    const expected = prepare(p, 'change', 'required', { base })
    const evidence = prepare(p, 'simulator-boot', 'proof')
    const { session } = environmentSession(p)
    const command = async (_root, _program, args) => args[2] === 'create' ? 'SESSION=' + session + '\n' : ''
    await executeGroup(p.root, evidence.directory, 'macos', { command })
    const manifest = p.write('.local/ios/local-evidence.json', [])
    const gate = () => localGate(p.root, expected.directory, manifest)
    const lock = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', 'preserve full failure')
    assert.equal(gate().status, 'incomplete')
    p.write('.local/ios/local-evidence.json', [evidence.directory])
    assert.equal(gate().status, 'passed')
    assert.equal(gate().completeCandidate, false)
    const receiptFile = path.join(evidence.directory, 'simulator-boot/receipt.json')
    const receipt = JSON.parse(fs.readFileSync(receiptFile))
    for (const status of ['failed', 'cancelled', 'running']) {
      fs.writeFileSync(receiptFile, JSON.stringify({ ...receipt, status }))
      assert.equal(gate().status, 'incomplete', status)
    }
    fs.writeFileSync(receiptFile, JSON.stringify(receipt))
    const raw = path.join(evidence.directory, 'simulator-boot/boot-status.log')
    const bytes = fs.readFileSync(raw)
    fs.appendFileSync(raw, 'tamper')
    assert.equal(gate().status, 'incomplete')
    fs.writeFileSync(raw, bytes)
    assert.equal(gate().status, 'passed')
    p.write('.local/ios/local-evidence.json', [evidence.directory, evidence.directory])
    assert.equal(gate().status, 'incomplete', '重复目录不能混用')
    const remote = prepare(p, 'secrets', 'remote-proof', { execution: 'remote' })
    p.write('.local/ios/local-evidence.json', [remote.directory])
    assert.match(gate().error, /本地执行/)
    p.write('.local/ios/local-evidence.json', [evidence.directory])
    p.write('scripts/lib/source-drift.mjs', '// source changed')
    assert.equal(gate().status, 'incomplete')
    assert.equal(JSON.parse(fs.readFileSync(path.join(expected.directory, 'local-readiness.json'))).status, 'incomplete')
    assert.ok(fs.readdirSync(expected.directory).filter(n => /^local-readiness-/.test(n)).length >= 9)
    assert.equal(fs.readFileSync(lock, 'utf8'), 'preserve full failure')
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
})

test('本地核验真实 CLI 拒绝远端调用、缺参及无效清单，不启动检查或模拟器', t => {
  const p = processFixture(t)
  p.write('scripts/ios-ci.mjs', fs.readFileSync(path.join(repository, 'scripts/ios-ci.mjs'), 'utf8'))
  p.commit()
  const { directory } = prepare(p, 'change', 'cli-local', { base: p.base })
  const input = p.write('.local/ios/manifest.json', 'not json')
  const invoke = (args, remote = false) => spawnSync(process.execPath, ['scripts/ios-ci.mjs', 'local-gate', ...args], {
    cwd: p.root, env: { ...process.env, GITHUB_ACTIONS: remote ? 'true' : 'false' }, encoding: 'utf8'
  })
  assert.equal(invoke([]).status, 1)
  const args = ['--results', directory, '--input', input]
  assert.match(invoke(args, true).stderr, /可信本机/)
  const failed = invoke(args)
  assert.equal(failed.status, 1, failed.stderr)
  assert.equal(JSON.parse(failed.stdout).status, 'incomplete')
  assert.ok(!fs.readdirSync(directory).some(name => name.startsWith('group-')))
})

test('自动本地门禁：无关文档、脚本及纯单测不读取原生环境，混合实现变更不漏选', t => {
  for (const file of ['agent-works/note.md', 'README.md', 'scripts/docs-helper.mjs', 'app/src/components/AmountField.spec.ts']) {
    const p = processFixture(t)
    p.commit()
    const base = p.git('rev-parse', 'HEAD')
    p.write(file, '// unrelated change')
    p.commit()
    const gate = automaticLocalGate(p.root, base, { readEnvironment: () => { throw new Error('must not invoke native tools') } })
    assert.equal(gate.result.status, 'passed', file)
    assert.deepEqual(gate.plan.localRequired, [], file)
  }
  const p = processFixture(t), base = p.commit()
  p.write('app/src/components/AmountField.spec.ts', '// unit')
  p.write('app/src/components/AmountField.vue', '<template>implementation</template>')
  p.commit()
  const gate = automaticLocalGate(p.root, base, { readEnvironment: () => { throw new Error('no report means no toolchain lookup') } })
  assert.equal(gate.result.status, 'incomplete')
  assert.deepEqual(gate.missing, ['ui-entry'])
  assert.deepEqual(requiredLocalSuites(p.root, base, p.git('rev-parse', 'HEAD')).map(s => s.name), ['ui-entry'])
})

test('自动本地门禁：计划写入及索引读取异常也结束活动登记，保留失败原因和旧失败屏障', t => {
  const previous = process.env.GITHUB_ACTIONS
  process.env.GITHUB_ACTIONS = 'false'
  try {
    for (const failure of ['plan-write', 'catalog-read', 'plan-and-finish']) {
      const p = processFixture(t)
      p.write('config/ios-artifacts.json', fs.readFileSync(path.join(repository, 'config/ios-artifacts.json'), 'utf8'))
      const base = p.commit()
      p.write('app/src/components/AmountField.vue', '<template>changed</template>')
      p.commit()
      const historical = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', JSON.stringify({ history: [{ status: 'failed', error: 'original failure' }] }))
      const original = fs.readFileSync(historical)
      const catalog = p.write('.local/ios/tmp/ai-agent/ios-ci-local-index/attempt-11111111-1111-4111-8111-111111111111.json', 'invalid catalog')
      const write = fs.writeFileSync
      let rejectedPlan = false, caught
      try {
        if (failure !== 'catalog-read') fs.writeFileSync = function (file, ...args) {
          if (String(file).includes('ios-ci-gate-') && String(file).includes('ci-plan.json')) {
            rejectedPlan = true
            throw new Error('CONTROLLED_PLAN_WRITE_FAILURE')
          }
          if (failure === 'plan-and-finish' && rejectedPlan && String(file).includes('artifacts.json'))
            throw new Error('CONTROLLED_FINISH_WRITE_FAILURE')
          return write.call(this, file, ...args)
        }
        assert.throws(() => automaticLocalGate(p.root, base), error => {
          caught = error
          return failure === 'catalog-read' ? /JSON|Unexpected/.test(error.message) :
            failure === 'plan-and-finish' ? error instanceof AggregateError : /CONTROLLED_PLAN_WRITE_FAILURE/.test(error.message)
        })
      } finally { fs.writeFileSync = write }
      const records = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json'))).records
      assert.equal(records.length, 1)
      if (failure === 'plan-and-finish') {
        assert.deepEqual(caught.errors.map(error => error.message), ['CONTROLLED_PLAN_WRITE_FAILURE', 'CONTROLLED_FINISH_WRITE_FAILURE'])
        assert.equal(records[0].state, 'active', '持久化本身失败时保守保留占用，不能伪造成功收尾')
      } else {
        assert.equal(records[0].state, 'ready')
        assert.equal(records[0].completed, true)
        assert.equal(records[0].failed, true)
      }
      assert.deepEqual(fs.readFileSync(historical), original)
      assert.equal(fs.readFileSync(catalog, 'utf8'), 'invalid catalog')
    }
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = previous
  }
})

test('自动本地门禁：有效证据跨提交与文档变化复用，原报告不改写，输入/环境变化及最近失败拒绝', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    const p = processFixture(t)
    p.write('README.md', 'existing documentation before measurement')
    p.write('AGENTS.md', 'existing collaboration entry')
    p.write('agent-works/testing/guide.md', 'existing verification guide')
    const base = p.commit()
    p.write('scripts/lib/ios-processes.mjs', '// controlled lifecycle change')
    p.commit()
    const first = prepare(p, 'simulator-boot', 'reuse-first'), { session } = environmentSession(p)
    const environment = JSON.parse(JSON.parse(fs.readFileSync(path.join(session, 'boot-readiness.json'))).environment)
    const pair = generateKeyPairSync('ed25519')
    const options = { readEnvironment: () => environment, cache: {file:path.join(p.root,'.git/deep-readiness.json'),
      privateKey:pair.privateKey,publicKey:pair.publicKey} }
    let calls = 0
    const command = async (_root, _program, args) => { calls++; return args[2] === 'create' ? 'SESSION=' + session + '\n' : '' }
    await executeGroup(p.root, first.directory, 'macos', { command })
    assert.equal(reconcile(p.root, first.directory).status, 'passed')
    rememberLocalResult(p.root, first.directory)
    const raw = fs.readFileSync(path.join(first.directory, 'ci-result.json'))
    const unrelated=p.write('.local/ios/tmp/ai-agent/ios-verification-state.json',JSON.stringify({
      schema:2,attempts:{},history:[],localFailures:{},localAttempts:{broken:'unrelated UI history'}}))
    const unrelatedBytes=fs.readFileSync(unrelated)
    const prepared = prepareLocalGate(p.root, base, options)
    assert.equal(prepared.result.status, 'passed','启动环境核验不扫描无关页面历史')
    assert.deepEqual(fs.readFileSync(unrelated),unrelatedBytes)

    assert.throws(() => sealEvidence(p.root, base, 'example/bill', 'test-mac', pair.privateKey, Date.now(), {...options,prepared:structuredClone(prepared)}), /深度核验能力/)
    const envelope = sealEvidence(p.root, base, 'example/bill', 'test-mac', pair.privateKey, Date.now(), {...options,prepared})
    const identity = { repository: 'example/bill', head: p.git('rev-parse', 'HEAD'), base,
      tree: p.git('rev-parse', 'HEAD^{tree}'), required: requiredLocalSuites(p.root, base, p.git('rev-parse', 'HEAD')),
      signers: { 'test-mac': pair.publicKey.export({ type: 'spki', format: 'pem' }) } }
    assert.equal(verifyEnvelope(envelope, identity).status, 'passed')
    const remote = path.join(p.root, '.local/signed-remote.git')
    p.git('init', '--bare', '-q', remote); p.git('remote', 'add', 'origin', remote)
    publishEnvelope(p.root, 'origin', envelope, identity.signers)
    const noteHead = p.git('ls-remote', 'origin', notesRef)
    const renewed = structuredClone(envelope); renewed.payload.issuedAt++
    renewed.payload.previousNotesSha = noteHead.split(/\s/)[0]
    renewed.signature = sign(null, Buffer.from(JSON.stringify(renewed.payload)), pair.privateKey).toString('base64')
    assert.equal(publishEnvelope(p.root, 'origin', renewed, identity.signers).status, 'reused')
    assert.equal(p.git('ls-remote', 'origin', notesRef), noteHead, '相同有效回执不生成重复 notes 提交')
    p.write('README.md', 'documentation changed after measurement')
    p.write('AGENTS.md', 'updated collaboration entry')
    p.write('agent-works/testing/guide.md', 'updated operation description')
    p.commit()
    const gateCount=()=>fs.readdirSync(path.join(p.root,'.local/ios/tmp/ai-agent')).filter(n=>n.startsWith('ios-ci-gate-')).length
    const count=gateCount()
    const next = prepareLocalGate(p.root, base, options)
    assert.equal(gateCount(),count,'相同观测输入的新 HEAD 复用深核，不再扫描历史或新建对账目录')
    assert.equal(next.result.status, 'passed')
    assert.notEqual(next.plan.source.commit, first.plan.source.commit)
    assert.deepEqual(fs.readFileSync(path.join(first.directory, 'ci-result.json')), raw, '不重写原报告的提交身份')
    assert.equal(calls, 1, '自动核验未重新执行启动命令')
    assert.equal(automaticLocalGate(p.root, base, { readEnvironment: () => ({ ...environment, runtime: 'changed' }) }).result.status, 'incomplete')
    const originalLock = JSON.stringify({schema:2,attempts:{},history:[{mode:'ios-touch',status:'failed'}],localFailures:{},cacheRepairs:{}})
    const lock = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', originalLock)
    const currentPrepared = prepareLocalGate(p.root, base, options)
    const interrupted = prepare(p, 'simulator-boot', 'reuse-interrupted')
    rememberLocalResult(p.root, interrupted.directory)
    assert.throws(() => sealEvidence(p.root, base, 'example/bill', 'test-mac', pair.privateKey, Date.now(), {...options,prepared:currentPrepared}), /变化|新增|丢失/)
    assert.equal(prepareLocalGate(p.root, base, options).result.status, 'incomplete', '缓存不能遮蔽开始后强杀的未完成记录')
    const second = prepare(p, 'simulator-boot', 'reuse-failed')
    await assert.rejects(executeGroup(p.root, second.directory, 'macos', { command: async () => { throw new Error('controlled boot failure') } }))
    rememberLocalResult(p.root, second.directory)
    rememberLocalResult(p.root, first.directory)
    assert.equal(automaticLocalGate(p.root, base, options).result.status, 'incomplete', '旧绿色不能遮蔽同输入的新失败')
    const third = prepare(p, 'simulator-boot', 'reuse-repaired')
    await executeGroup(p.root, third.directory, 'macos', { command })
    rememberLocalResult(p.root, third.directory)
    assert.equal(automaticLocalGate(p.root, base, options).result.status, 'passed')
    assert.equal(fs.readFileSync(lock, 'utf8'), originalLock)
    const log = path.join(third.directory, 'simulator-boot/boot-status.log')
    fs.appendFileSync(log, 'tampered')
    assert.equal(automaticLocalGate(p.root, base, options).result.status, 'incomplete', '重读原日志，不能只信索引绿色')
    p.write('app/vitest.config.ts', '// changed execution configuration')
    assert.equal(automaticLocalGate(p.root, base, options).result.status, 'incomplete', '无关配置变化不能掩盖前序原日志篡改')
  } finally { Object.defineProperty(process, 'platform', descriptor) }
})

test('自动本地门禁：签名绑定提交/基线与精确专项，缺失、取消、跳过、旧回执及伪造签名拒绝', t => {
  const p = processFixture(t), base = p.commit()
  p.write('app/src/components/AmountField.vue', '<template>changed</template>')
  const head = p.commit(), required = requiredLocalSuites(p.root, base, head)
  const pair = generateKeyPairSync('ed25519'), now = Date.now()
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' })
  const identity = { repository: 'example/bill', head, base, tree: p.git('rev-parse', 'HEAD^{tree}'), required, signers: { mac: publicKey }, now }
  const { name, reasons, ...suite } = required[0]
  const payload = { schema: 1, repository: identity.repository, head, base, tree: identity.tree, keyId: 'mac', issuedAt: now,
    status: 'passed', completeCandidate: false,
    suites: [{ name, status: 'passed', definition: digest(suite), input: 'a'.repeat(64), reportHash: 'b'.repeat(64),
      host: 'c'.repeat(64), environmentHash: 'd'.repeat(64), completedAt: now - 1 }] }
  const seal = p => ({ payload: structuredClone(p), signature: sign(null, Buffer.from(JSON.stringify(p)), pair.privateKey).toString('base64') })
  assert.equal(verifyEnvelope(seal(payload), identity).status, 'passed')
  assert.throws(() => verifyEnvelope(undefined, identity), /缺失/)
  for (const change of [p => p.head = base, p => p.base = head, p => p.tree = base,
    p => p.repository = 'other/repo', p => p.keyId = 'unregistered', p => p.issuedAt -= 8 * 86400000,
    p => p.status = 'cancelled', p => p.status = 'skipped', p => p.status = 'failed',
    p => p.suites = [], p => p.suites.push(p.suites[0]), p => p.suites[0].definition = 'wrong',
    p => p.suites[0].reportHash = '', p => p.suites[0].completedAt = now + 1]) {
    const altered = structuredClone(payload); change(altered)
    assert.throws(() => verifyEnvelope(seal(altered), identity))
  }
  const tampered = seal(payload); tampered.payload.status = 'passed-again'
  assert.throws(() => verifyEnvelope(tampered, identity), /签名/)
  assert.throws(() => verifyEnvelope(seal({ ...payload, previousNotesSha: base }), { ...identity, previousNotesSha: head }), /重放/)
  assert.equal(verifyEnvelope(undefined, { ...identity, required: [] }).applicable, false)
  for (const state of ['failure', 'cancelled', 'skipped', '', undefined]) assert.throws(() => requireJobs('success', 'success', state, true), /回执未通过/)
  assert.doesNotThrow(() => requireJobs('success', 'success', 'success', true))
})

test('自动本地门禁：签发途中提交变化仍固定原提交的 tree，不混用当前 HEAD', t => {
  const p = processFixture(t), base = p.commit()
  p.write('README.md', 'original delivery documentation')
  const head = p.commit(), tree = p.git('rev-parse', head + '^{tree}')
  const prepared = prepareLocalGate(p.root, base)
  assert.equal(prepared.result.status, 'passed')
  const pair = generateKeyPairSync('ed25519'), originalExec = childProcess.execFileSync
  let armed = true
  t.mock.method(childProcess, 'execFileSync', (program, args, options) => {
    if (armed && program === 'git' && options?.cwd === p.root && args[0] === 'rev-parse' && args.at(-1).endsWith('^{tree}')) {
      armed = false
      p.write('README.md', 'concurrent delivery documentation')
      p.commit()
    }
    return originalExec(program, args, options)
  })
  syncBuiltinESMExports()
  let envelope
  try {
    envelope = sealEvidence(p.root, base, 'example/bill', 'test-mac', pair.privateKey, Date.now(), { prepared })
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.equal(armed, false, '实际触发签发中的提交变化')
  assert.notEqual(p.git('rev-parse', 'HEAD'), head)
  assert.notEqual(p.git('rev-parse', 'HEAD^{tree}'), tree)
  assert.equal(envelope.payload.head, head)
  assert.equal(envelope.payload.tree, tree)
  assert.equal(envelope.payload.base, base)
})

test('自动本地门禁：远端合并基线与改名双向选测，PR 不能靠修改登记删除本地必需项', t => {
  const p = processFixture(t), base = p.commit()
  p.git('mv', 'scripts/lib/ios-processes.mjs', 'agent-note.mjs')
  let head = p.commit()
  assert.deepEqual(requiredLocalSuites(p.root, base, head).map(s => s.name), ['simulator-boot'])
  const r = registry(p.root)
  r.rules = r.rules.filter(rule => !rule.suites.includes('simulator-boot'))
  p.write('config/ios-ci.json', r)
  head = p.commit()
  assert.deepEqual(requiredLocalSuites(p.root, base, head).map(s => s.name), ['simulator-boot'], '保留受保护基线策略的要求')
})

test('自动本地门禁：Git notes 正常快进发布、回读、历史保留及其他引用保护', t => {
  const p = processFixture(t)
  const remote = path.join(p.root, '.local/remote.git')
  p.git('init', '--bare', '-q', remote)
  p.git('remote', 'add', 'origin', remote)
  const head = p.git('rev-parse', 'HEAD'), first = { payload: { head, status: 'failed', previousNotesSha: null }, signature: 'fixture' }
  publishEnvelope(p.root, 'origin', first)
  const initial = p.git('ls-remote', 'origin', notesRef).split(/\s/)[0]
  const second = { payload: { head, status: 'passed', previousNotesSha: initial }, signature: 'fixture-next' }
  publishEnvelope(p.root, 'origin', second)
  p.git('fetch', 'origin', notesRef + ':refs/notes/ios-local-test-read')
  assert.deepEqual(readEnvelope(p.root, 'refs/notes/ios-local-test-read', head), second)
  assert.equal(p.git('merge-base', '--is-ancestor', initial, 'refs/notes/ios-local-test-read'), '')
  assert.equal(p.git('for-each-ref', '--format=%(refname)', 'refs/notes/ios-local-publish-'), '')
  assert.equal(p.git('rev-parse', 'HEAD'), head)
  p.write('README.md', 'another PR'); const other = p.commit()
  const prior = p.git('ls-remote', 'origin', notesRef).split(/\s/)[0]
  publishEnvelope(p.root, 'origin', { payload: { head: other, previousNotesSha: prior, status: 'failed' }, signature: 'other' })
  p.git('fetch', 'origin', notesRef + ':refs/notes/ios-local-test-read')
  assert.equal(noteParent(p.root, 'refs/notes/ios-local-test-read', head), initial, '其他 PR 发布不使当前回执的父版本失效')
  assert.throws(() => publishEnvelope(p.root, 'origin', second), /历史已更新/, '并发更新不能覆盖')
})

test('CI 查询直接读取配置，配置合法性与完整范围下限保留；定时仍仅审计', t => {
  const p = fixture(t)
  fs.cpSync(path.join(repository, 'scripts'), path.join(p.root, 'scripts'), { recursive: true })
  const file = p.write('agent-works/testing/guide.md', '# 手写验证说明\n')
  const invoke = command => spawnSync(process.execPath, ['scripts/ios-ci.mjs', command], {
    cwd: p.root, encoding: 'utf8' })
  const checked = invoke('check'), listed = invoke('list')
  assert.equal(checked.status, 0, checked.stderr)
  assert.deepEqual(JSON.parse(checked.stdout), { status: 'passed', suites: 51 })
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(JSON.parse(listed.stdout), registry(p.root).suites)
  assert.equal(fs.readFileSync(file, 'utf8'), '# 手写验证说明\n')
  fs.unlinkSync(file)
  assert.equal(invoke('check').status, 0, '配置检查不依赖文档副本')
  const before = registry(p.root), invalid = structuredClone(before)
  invalid.profiles.common = invalid.profiles.common.filter(name => name !== 'app-common')
  p.write('config/ios-ci.json', invalid)
  const missing = invoke('check')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /固定范围缺少必需门禁/)
  p.write('config/ios-ci.json', { ...before, schema: 99 })
  const malformed = invoke('list')
  assert.equal(malformed.status, 1)
  assert.match(malformed.stderr, /登记结构无效/)
  assert.deepEqual(requestedScope('schedule', {}), { profile: 'dependency-audit' })
  const trusted = fs.readFileSync(path.join(repository, '.github/workflows/local-evidence.yml'), 'utf8')
  assert.match(trusted, /pull_request_target:/)
  assert.match(trusted, /ref: \$\{\{ github.event.pull_request.base.sha \|\| github.sha \}\}/)
  assert.doesNotMatch(trusted, /ref: .*head.sha|npm .* ci|ios-app.sh|simctl|pull_request:\n/)
  assert.match(trusted, /statuses: write/)
  assert.match(trusted, /cancel-in-progress: false/)
})

test('自动本地门禁：真实提交/推送 hook 保留暂存配置校验、完整范围与既有拒绝，不启动模拟器', t => {
  const p = processFixture(t)
  p.write('scripts/ios-local.mjs', fs.readFileSync(path.join(repository, 'scripts/ios-local.mjs'), 'utf8'))
  p.write('agent-works/testing/guide.md', '# 验证说明\n')
  p.git('branch', '-M', 'main')
  p.commit()
  const remote = path.join(p.root, '.local/hooks-remote.git')
  p.git('init', '--bare', '-q', remote)
  p.git('remote', 'add', 'origin', remote)
  p.git('push', '-u', 'origin', 'main')
  p.git('switch', '-c', 'feature')
  p.write('README.md', 'documentation only')
  const head = p.commit()
  p.write('.git/codex/local-gate.json', { schema: 1, base: 'main', remote: 'origin', remoteUrl: remote,
    repository: 'example/bill', previousHooks: null, signer: {} })
  const invoke = (mode, args = [], input) => spawnSync(process.execPath, ['scripts/ios-local.mjs', mode, ...args], {
    cwd: p.root, input, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'false' } })
  // Uncommitted runtime work is not part of the documentation commit being pushed.
  p.write('app/src/components/AmountField.vue', '<template>uncommitted work</template>')
  const post = invoke('post-commit')
  assert.equal(post.status, 0, post.stderr); assert.match(post.stdout, /不适用/)
  const input = `refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\n`
  const push = invoke('pre-push', ['origin', remote], input)
  assert.equal(push.status, 0, push.stderr)
  assert.match(push.stdout, /没有重复测试/)
  assert.equal(invoke('pre-push', ['other', remote], input).status, 1)
  const mixed = input + `refs/notes/source ${head} ${notesRef} ${'0'.repeat(40)}\n`
  assert.equal(invoke('pre-push', ['origin', remote], mixed).status, 1)
  assert.equal(invoke('pre-push', ['origin', remote], input.replaceAll('refs/heads/feature', 'refs/heads/main')).status, 1)
  const before = registry(p.root), staged = structuredClone(before)
  staged.suites.secrets.description += ' staged'
  p.write('config/ios-ci.json', staged); p.git('add', 'config/ios-ci.json')
  p.write('config/ios-ci.json', { ...before, schema: 99 })
  assert.equal(invoke('pre-commit').status, 0, '有效暂存配置不依赖工作树配置或生成文档')
  const rejects = [
    ['{ invalid JSON', /JSON|property name/],
    [{ ...before, schema: 99 }, /登记结构无效/],
    [{ ...before, changeBase: ['unknown-suite'] }, /未知、重复或空套件/]
  ]
  for (const [scope, missing] of [['scripts', 'scripts-macos'], ['common', 'dependency-audit'],
    ['app', 'native-sqlite'], ['final', 'scale-100000']]) {
    const invalid = structuredClone(before)
    invalid.profiles[scope] = invalid.profiles[scope].filter(name => name !== missing)
    rejects.push([invalid, /固定范围缺少必需门禁/])
  }
  for (const [invalid, message] of rejects) {
    p.write('config/ios-ci.json', invalid); p.git('add', 'config/ios-ci.json')
    p.write('config/ios-ci.json', before)
    const rejected = invoke('pre-commit')
    assert.equal(rejected.status, 1, '正确工作树不能掩盖非法暂存配置')
    assert.match(rejected.stderr, message)
  }
  p.git('add', 'config/ios-ci.json')
  p.git('rm', '--cached', 'config/ios-ci.json')
  assert.equal(invoke('pre-commit').status, 1, '提交中删除必需配置不能靠工作树副本放行')
  p.git('add', 'config/ios-ci.json')
  const gh = p.write('bin/gh', '#!/bin/sh\ncase "$2" in *"/pulls?"*) printf \'[{"number":3}]\\n\';; repos/example/bill) printf \'{"default_branch":"legacy"}\\n\';; *) exit 2;; esac\n')
  fs.chmodSync(gh, 0o755)
  const bootstrapPush = spawnSync(process.execPath, ['scripts/ios-local.mjs', 'push'], { cwd: p.root, encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'false', PATH: path.dirname(gh) + path.delimiter + process.env.PATH } })
  assert.equal(bootstrapPush.status, 0, bootstrapPush.stderr)
  assert.match(bootstrapPush.stdout, /由 PR 事件自动触发/)
  assert.equal(p.git('ls-remote', 'origin', 'refs/heads/feature').split(/\s/)[0], head)
  const previous = p.write('.local/previous-hooks/pre-commit', '#!/bin/sh\nexit 37\n'); fs.chmodSync(previous, 0o755)
  p.write('.git/codex/local-gate.json', { schema: 1, base: 'main', remote: 'origin', remoteUrl: remote,
    repository: 'example/bill', previousHooks: path.dirname(previous), signer: {} })
  assert.match(invoke('pre-commit').stderr, /既有 Git hook 拒绝/)
})

test('自动可信核验：真实 Git 区分新分支、新提交和无变化，推送失败仍报错', t => {
  const p = fixture(t), remote = path.join(p.root, '.local/automatic-remote.git')
  p.git('branch', '-M', 'main')
  p.git('init', '--bare', '-q', remote)
  p.git('remote', 'add', 'origin', remote)
  p.git('push', 'origin', 'main')
  p.git('switch', '-c', 'feature')
  const config = { base:'main', remote:'origin', repository:'example/bill' }
  assert.deepEqual(pushSourceBranch(p.root, config), {updated:true})
  p.write('README.md','new source commit');const head=p.commit()
  assert.deepEqual(pushSourceBranch(p.root, config), {updated:true})
  assert.deepEqual(pushSourceBranch(p.root, config), {updated:false})
  assert.equal(p.git('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feature')
  assert.equal(p.git('ls-remote','origin','refs/heads/feature').split(/\s/)[0],head)
  p.git('remote','set-url','origin',path.join(p.root,'missing.git'))
  assert.throws(()=>pushSourceBranch(p.root,config))
})

test('自动可信核验：推送前和连接期间 amend 不改推送目标，正常分支跟踪仍保留', t => {
  const p = fixture(t), remote = path.join(p.root, '.local/pinned-source.git')
  p.git('branch', '-M', 'main')
  p.git('init', '--bare', '-q', remote)
  p.git('remote', 'add', 'origin', remote)
  p.git('push', 'origin', 'main')
  p.git('switch', '-c', 'feature')
  const config = { base: 'main', remote: 'origin' }
  pushSourceBranch(p.root, config)
  const first = p.git('rev-parse', 'HEAD')
  p.write('README.md', 'planned source')
  const planned = p.commit()
  assert.throws(() => pushSourceBranch(p.root, config, { source: { head: first, branch: 'feature' } }), /变化/)
  assert.equal(p.git('ls-remote', 'origin', 'refs/heads/feature').split(/\s/)[0], first)
  const hook = p.write('.git/hooks/pre-push', '#!/bin/sh\ngit -c core.hooksPath=/dev/null -c commit.gpgsign=false commit --amend -m changed-during-push >/dev/null\n')
  fs.chmodSync(hook, 0o755)
  assert.throws(() => pushSourceBranch(p.root, config, { source: { head: planned, branch: 'feature' } }), /变化/)
  const amended = p.git('rev-parse', 'HEAD')
  assert.notEqual(amended, planned)
  assert.equal(p.git('ls-remote', 'origin', 'refs/heads/feature').split(/\s/)[0], planned, '只发送准备好的 SHA')
  fs.unlinkSync(hook)
  assert.throws(() => pushSourceBranch(p.root, config), /git push/, 'amend 仍受非快进保护，不自动强推')
  p.git('-c', 'commit.gpgsign=false', 'merge', '--no-edit', 'refs/remotes/origin/feature')
  assert.deepEqual(pushSourceBranch(p.root, config), { updated: true })
  assert.equal(p.git('ls-remote', 'origin', 'refs/heads/feature').split(/\s/)[0], p.git('rev-parse', 'HEAD'))
  assert.equal(p.git('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feature')
})

test('自动可信核验：同提交刷新严格绑定 PR 和默认主线，失败可重试且不触及失败锁、原件和新缓存', t => {
  const p=fixture(t),head=p.git('rev-parse','HEAD'),config={base:'main',repository:'example/bill'}
  const ready=p.write('.git/codex/push-readiness.json','derived cache')
  const lock=p.write('.local/ios/tmp/ai-agent/ios-verification-state.json','preserve failure')
  const raw=p.write('.local/original.json','preserve original')
  for(const mode of ['valid','no-pr','other-head','malformed','bad-list','multiple','other-base','dispatch-error','concurrent-cache']){
    p.write('.git/codex/push-readiness.json','derived cache')
    const calls=[]
    const github=args=>{
      calls.push(args)
      if(args[0]==='workflow'){
        if(mode==='concurrent-cache')fs.writeFileSync(ready,'newer cache')
        if(['dispatch-error','concurrent-cache'].includes(mode))throw new Error('controlled dispatch failure')
        return ''
      }
      if(args[1].includes('/pulls?'))return JSON.stringify(mode==='bad-list'?{}:mode==='no-pr'?[]:
        mode==='multiple'?[{number:1},{number:2}]:[{number:7,head:{sha:mode==='other-head'?'a'.repeat(40):mode==='malformed'?undefined:head}}])
      return JSON.stringify({default_branch:mode==='other-base'?'legacy':'main'})
    }
    if(['malformed','bad-list','multiple','other-base','dispatch-error','concurrent-cache'].includes(mode))
      assert.throws(()=>refreshPullRequest(p.root,config,{github}),/无效|多个|默认分支|controlled dispatch failure/,mode)
    else assert.equal(refreshPullRequest(p.root,config,{github}),mode==='valid',mode)
    const dispatch=calls.filter(args=>args[0]==='workflow')
    assert.equal(dispatch.length,['valid','dispatch-error','concurrent-cache'].includes(mode)?1:0,mode)
    if(dispatch.length)assert.deepEqual(dispatch[0],['workflow','run','local-evidence.yml','--repo','example/bill','--ref','main','-f','pr_number=7'])
    if(mode==='dispatch-error')assert.equal(fs.existsSync(ready),false,'失败失效快验缓存，明确重试仍会准备刷新')
    if(mode==='concurrent-cache')assert.equal(fs.readFileSync(ready,'utf8'),'newer cache','旧请求不能移除其他请求的新缓存')
    assert.equal(fs.readFileSync(lock,'utf8'),'preserve failure')
    assert.equal(fs.readFileSync(raw,'utf8'),'preserve original')
  }
})


test('自动可信核验：旧 head 与旧基线不误拦新源码推送，同 head 基线不符仍拒绝刷新', t => {
  const p = fixture(t), head = p.git('rev-parse', 'HEAD')
  p.git('update-ref', 'refs/remotes/origin/main', p.base)
  const config = { base: 'main', remote: 'origin', repository: 'example/bill' }
  const source = { head, branch: p.git('branch', '--show-current'), base: p.base }
  const ready = p.write('.git/codex/push-readiness.json', 'derived cache')
  const raw = p.write('.local/original.json', 'preserve original')
  const lock = p.write('.local/failure-lock.json', 'preserve failure')
  for (const mode of ['old-head', 'stale-base', 'matching']) {
    p.write('.git/codex/push-readiness.json', 'derived cache')
    const calls = []
    const github = args => {
      calls.push(args)
      if (args[0] === 'workflow') return ''
      if (args[1].includes('/pulls?')) return JSON.stringify([{ number: 7,
        head: { sha: mode === 'old-head' ? 'a'.repeat(40) : head },
        base: { sha: mode === 'matching' ? p.base : 'b'.repeat(40) } }])
      return JSON.stringify({ default_branch: 'main' })
    }
    if (mode === 'stale-base') {
      assert.throws(() => refreshPullRequest(p.root, config, { source, github }), /PR 基线已变化/)
      assert.equal(fs.existsSync(ready), false)
    } else {
      assert.equal(refreshPullRequest(p.root, config, { source, github }), mode === 'matching')
      assert.equal(fs.readFileSync(ready, 'utf8'), 'derived cache')
    }
    assert.equal(calls.filter(args => args[0] === 'workflow').length, mode === 'matching' ? 1 : 0)
    if (mode === 'old-head') assert.equal(calls.length, 1, '新源码由 synchronize 事件核验，不提前派发')
    assert.equal(fs.readFileSync(raw, 'utf8'), 'preserve original')
    assert.equal(fs.readFileSync(lock, 'utf8'), 'preserve failure')
  }
})

function automaticRefreshFixture(t) {
  const p=processFixture(t), pair=generateKeyPairSync('ed25519')
  p.write('scripts/ios-local.mjs',fs.readFileSync(path.join(repository,'scripts/ios-local.mjs'),'utf8'))
  // Only publication data is controlled. The CLI, real Git push, signed fast-check
  // cache and GitHub dispatch routing execute normally, without a device or keychain.
  p.write('scripts/lib/ios-local-delivery.mjs',`
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
export * from ${JSON.stringify(new URL('../lib/ios-local-delivery.mjs',import.meta.url).href)};
export const requiredLocalSuites=()=>[{name:'controlled-local'}];
export const prepareLocalGate=()=>({missing:[],result:{status:'passed'}});
export const sealEvidence=(_root,base)=>({payload:{head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),base,
 tree:execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(),
 status:fs.existsSync('.local/local-failure')?'failed':'passed',suites:[{name:'controlled-local',status:'failed'}]}});
export function publishEnvelope(_root,_remote,envelope){fs.writeFileSync('.local/published.json',JSON.stringify(envelope));return {issuedAt:Date.now()}}
`)
  p.write('scripts/lib/ios-evidence-inputs.mjs',`
import fs from 'node:fs';
export * from ${JSON.stringify(new URL('../lib/ios-evidence-inputs.mjs',import.meta.url).href)};
export const nativeEnvironment=()=>({controlled:fs.existsSync('.local/toolchain-version')?fs.readFileSync('.local/toolchain-version','utf8'):'host'});
`)
  p.write('scripts/lib/ios-local-signing.mjs',`
import fs from 'node:fs';import {createPrivateKey} from 'node:crypto';import {execFileSync} from 'node:child_process';
export const createSigner=()=>{throw new Error('setup is not part of this test')};
export function loadSigner(){
 if(fs.existsSync('.local/amend-after-request-signing')&&fs.existsSync('.local/request-completed')){
  fs.unlinkSync('.local/amend-after-request-signing');
  execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','commit','--amend','-m','amend during keychain response']);
 }
 return createPrivateKey(fs.readFileSync('.local/test-key.pem'));
}
`)
  p.write('scripts/lib/ios-push-readiness.mjs', `
import fs from 'node:fs';import {execFileSync} from 'node:child_process';
export * from ${JSON.stringify(new URL('../lib/ios-push-readiness.mjs',import.meta.url).href)};
import {writeReadiness as actualWrite} from ${JSON.stringify(new URL('../lib/ios-push-readiness.mjs',import.meta.url).href)};
export function writeReadiness(file,...args){
 actualWrite(file,...args);
 if(file.endsWith('/push-readiness.json')&&fs.existsSync('.local/amend-after-cache')){
  fs.unlinkSync('.local/amend-after-cache');
  execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','commit','--amend','-m','amend immediately after cache publication']);
 }
}
`)
  p.write('.local/test-key.pem',pair.privateKey.export({type:'pkcs8',format:'pem'}))
  p.git('branch','-M','main');p.commit()
  const remote=path.join(p.root,'.local/cli-remote.git');p.git('init','--bare','-q',remote);p.git('remote','add','origin',remote);p.git('push','origin','main');p.git('switch','-c','feature')
  p.write('README.md','controlled source change');p.commit()
  p.write('.git/codex/local-gate.json',{schema:1,base:'main',remote:'origin',remoteUrl:remote,repository:'example/bill',previousHooks:null,
    signer:{keyId:'test',publicKey:pair.publicKey.export({type:'spki',format:'pem'})}})
  const gh=p.write('bin/gh',`#!/usr/bin/env node
const fs=require('node:fs'),cp=require('node:child_process'),args=process.argv.slice(2);
const git=(...args)=>cp.execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false',...args],{encoding:'utf8'}).trim();
function mutate(stage){
 const file='.local/publication-mutation.json';
 if(!fs.existsSync(file))return;
 const mutation=JSON.parse(fs.readFileSync(file));
 if(mutation.stage!==stage)return;
 fs.unlinkSync(file);
 if(mutation.action==='amend')git('commit','--amend','-m','concurrent amendment');
 else if(mutation.action==='base')git('update-ref','refs/remotes/origin/main',mutation.target);
 else if(mutation.action==='remote-base')git('--git-dir=.local/cli-remote.git','update-ref','refs/heads/main',mutation.target);
 else if(mutation.action==='branch')git('switch','-c','concurrent-branch');
 else if(mutation.action==='environment')fs.writeFileSync('.local/toolchain-version','changed toolchain');
 else if(mutation.action==='notes')git('update-ref','refs/notes/ios-local-evidence',mutation.target);
 else if(mutation.action==='dirty')fs.writeFileSync('README.md','uncommitted during request');
 else if(mutation.action==='remote')git('remote','set-url','origin','.local/wrong-remote.git');
}
if(args[0]==='workflow'){
 fs.appendFileSync('.local/dispatches.jsonl',JSON.stringify(args)+'\\n');
 mutate('request');
 fs.writeFileSync('.local/request-completed','accepted');
 if(fs.existsSync('.local/interrupt-after-request')){
  process.kill(process.ppid,'SIGKILL');
  process.exit(1);
 }
 if(fs.existsSync('.local/create-failure-on-request'))fs.writeFileSync('.local/local-failure','late failure');
 if(fs.existsSync('.local/reject-dispatch'))process.exit(1);
}else if(args[1]?.includes('/pulls?')){
 mutate('query');
 if(fs.existsSync('.local/interrupt-before-request')){
  process.kill(process.ppid,'SIGKILL');
  process.exit(1);
 }
 const branch=new URL('https://fixture.invalid/'+args[1]).searchParams.get('head').split(':').slice(1).join(':');
 const head=cp.execFileSync('git',['ls-remote','origin','refs/heads/'+branch],{encoding:'utf8'}).trim().split(/\\s/)[0];
 const base=cp.execFileSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'}).trim().split(/\\s/)[0];
 console.log(JSON.stringify(head?[{number:7,head:{sha:head},base:{sha:base}}]:[]));
}
else console.log(JSON.stringify({default_branch:'main'}));
`);fs.chmodSync(gh,0o755);p.commit()
  const invoke=mode=>spawnSync(process.execPath,['scripts/ios-local.mjs',mode],{cwd:p.root,encoding:'utf8',timeout:15000,
    env:{...process.env,GITHUB_ACTIONS:'false',PATH:path.dirname(gh)+path.delimiter+process.env.PATH}})
  const count=()=>fs.existsSync(path.join(p.root,'.local/dispatches.jsonl'))?fs.readFileSync(path.join(p.root,'.local/dispatches.jsonl'),'utf8').trim().split('\n').length:0
  const ready=path.join(p.root,'.git/codex/push-readiness.json')
  return { p, pair, invoke, count, ready }
}

test('自动可信核验：真实 CLI 新提交走自动事件，同提交签发刷新、无变化复用、失败重试及负面记录刷新', t => {
  const { p, invoke, count, ready } = automaticRefreshFixture(t)
  let result=invoke('push');assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/由 PR 事件自动触发/);assert.equal(count(),0)
  p.write('README.md', 'another source commit');p.commit()
  result=invoke('push');assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/由 PR 事件自动触发/)
  assert.equal(count(),0,'已有 PR 仍指向旧提交，新源码更新只走自动 synchronize')
  result=invoke('push');assert.equal(result.status,0,result.stderr);assert.equal(count(),0,'无变化推送不重复请求')
  fs.unlinkSync(ready)
  result=invoke('verify');assert.equal(result.status,0,result.stderr);assert.equal(count(),1,'同提交显式验证重新签发后刷新')
  result=invoke('push');assert.equal(result.status,0,result.stderr);assert.equal(count(),1,'验证后推送复用准备，不再次刷新')
  fs.unlinkSync(ready);p.write('.local/reject-dispatch','reject')
  result=invoke('push');assert.equal(result.status,1);assert.equal(fs.existsSync(ready),false,'请求失败只失效派生快验缓存')
  fs.unlinkSync(path.join(p.root,'.local/reject-dispatch'))
  result=invoke('push');assert.equal(result.status,0,result.stderr);assert.equal(count(),3,'明确重试重新请求一次')
  fs.unlinkSync(ready);p.write('.local/local-failure','failed')
  result=invoke('push');assert.equal(result.status,1);assert.match(result.stderr,/本地专项缺失或失效/);assert.equal(count(),4,'负面记录发布后刷新，不能保留远端旧绿色')
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.root,'.local/published.json'))).payload.status,'failed')
  assert.equal(fs.readFileSync(path.join(p.root,'.local/local-failure'),'utf8'),'failed')
})

test('自动可信核验：同提交推送被拒及请求前后强杀可恢复，旧协议缓存不遮蔽刷新且不改原件或失败锁', t => {
  const { p, pair, invoke, count, ready } = automaticRefreshFixture(t)
  const lock = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', 'preserve failure')
  const raw = p.write('.local/original.json', 'preserve original')
  let result = invoke('push')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(count(), 0, '新分支交给自动 PR 事件')

  fs.unlinkSync(ready)
  const hook = p.write('.git/hooks/pre-push', '#!/bin/sh\nexit 37\n')
  fs.chmodSync(hook, 0o755)
  result = invoke('push')
  assert.equal(result.status, 1, result.stderr)
  assert.equal(count(), 1, '推送被拒前，同提交的新记录已经请求核验')
  assert.ok(fs.existsSync(ready), '缓存只在请求成功之后发布')
  fs.unlinkSync(hook)
  result = invoke('push')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(count(), 1, '推送重试复用已完成的请求，不重复触发')

  for (const [marker, expected] of [['interrupt-before-request', 1], ['interrupt-after-request', 3]]) {
    fs.unlinkSync(ready)
    const interruption = p.write('.local/' + marker, 'interrupt')
    result = invoke('push')
    assert.equal(result.signal, 'SIGKILL', marker)
    assert.equal(fs.existsSync(ready), false, '中断不得发布可复用的准备缓存')
    assert.equal(count(), expected, marker)
    fs.unlinkSync(interruption)
    result = invoke('verify')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(count(), expected + 1, '显式重试补齐请求')
    result = invoke('push')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(count(), expected + 1, '补齐后不再次请求')
  }

  const legacy = JSON.parse(fs.readFileSync(ready, 'utf8'))
  delete legacy.payload.identity.publicationProtocol
  legacy.signature = sign(null, Buffer.from(JSON.stringify(legacy.payload)), pair.privateKey).toString('base64')
  fs.writeFileSync(ready, JSON.stringify(legacy))
  const beforeLegacy = count()
  result = invoke('push')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(count(), beforeLegacy + 1, '旧协议的合法签名缓存不能证明请求已经完成')
  assert.equal(JSON.parse(fs.readFileSync(ready, 'utf8')).payload.identity.publicationProtocol, 2)

  fs.unlinkSync(ready)
  const lateFailure = p.write('.local/create-failure-on-request', 'inject')
  result = invoke('push')
  assert.equal(result.status, 1, '请求期间的新失败必须阻断准备缓存发布')
  assert.match(result.stderr, /新增|变化/)
  assert.equal(fs.existsSync(ready), false)
  fs.unlinkSync(lateFailure)
  result = invoke('push')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /本地专项缺失或失效/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.root, '.local/published.json'))).payload.status, 'failed')
  assert.equal(fs.readFileSync(path.join(p.root, '.local/local-failure'), 'utf8'), 'late failure')
  assert.equal(fs.readFileSync(lock, 'utf8'), 'preserve failure')
  assert.equal(fs.readFileSync(raw, 'utf8'), 'preserve original')
})

for (const [name, stage, action] of [
  ['请求期间 amend', 'request', 'amend'],
  ['PR 查询期间 amend', 'query', 'amend'],
  ['请求期间本地基线变化', 'request', 'base'],
  ['远端基线变化但本机未 fetch', 'query', 'remote-base'],
  ['请求期间切换分支', 'request', 'branch'],
  ['请求期间工具链变化', 'request', 'environment'],
  ['请求期间 notes 变化', 'request', 'notes'],
  ['请求期间远端配置变化', 'request', 'remote'],
  ['请求期间出现未提交修改', 'request', 'dirty']
]) {
  test('自动可信核验：' + name + ' 拒绝错绑缓存，恢复后正常签发且保留原记录', t => {
    const { p, invoke, count, ready } = automaticRefreshFixture(t)
    let result = invoke('push')
    assert.equal(result.status, 0, result.stderr)
    const head = p.git('rev-parse', 'HEAD'), base = p.git('rev-parse', 'refs/remotes/origin/main')
    const lock = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', 'preserve failure')
    const raw = p.write('.local/original.json', 'preserve original')
    fs.unlinkSync(ready)
    p.write('.local/publication-mutation.json', { stage, action, target: head })
    result = invoke('verify')
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /变化|不符|干净提交/)
    assert.equal(fs.existsSync(ready), false, '不为变化后的身份发布新缓存')
    const published = JSON.parse(fs.readFileSync(path.join(p.root, '.local/published.json'))).payload
    assert.equal(published.head, head, '原记录仍属于最初提交')
    assert.equal(published.base, base, '原记录仍属于最初基线')
    assert.equal(count(), stage === 'query' ? 0 : 1, '查询阶段已变化则不请求核验')

    if (action === 'base') p.git('update-ref', 'refs/remotes/origin/main', base)
    if (action === 'branch') p.git('switch', 'feature')
    if (action === 'environment') fs.unlinkSync(path.join(p.root, '.local/toolchain-version'))
    if (action === 'notes') p.git('update-ref', '-d', notesRef)
    if (action === 'remote') p.git('remote', 'set-url', 'origin', path.join(p.root, '.local/cli-remote.git'))
    if (action === 'dirty') p.git('checkout', '--', 'README.md')
    // An amended published commit is not a fast-forward. Re-sign it locally;
    // Git history reconciliation remains separate and never gets a force-push bypass.
    const retryMode = action === 'amend' ? 'verify' : 'push'
    result = invoke(retryMode)
    assert.equal(result.status, 0, result.stderr)
    const identity = JSON.parse(fs.readFileSync(ready, 'utf8')).payload.identity
    assert.equal(identity.head, p.git('rev-parse', 'HEAD'))
    assert.equal(identity.base, p.git('rev-parse', 'refs/remotes/origin/main'))
    const requests = count()
    result = invoke(retryMode)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(count(), requests, '正常重试不重复请求')
    assert.equal(fs.readFileSync(lock, 'utf8'), 'preserve failure')
    assert.equal(fs.readFileSync(raw, 'utf8'), 'preserve original')
  })
}

for (const phase of ['amend-after-request-signing', 'amend-after-cache']) {
  test('自动可信核验：' + phase + ' 不会把旧记录标为新提交的有效准备', t => {
    const { p, pair, invoke, ready } = automaticRefreshFixture(t)
    let result = invoke('push')
    assert.equal(result.status, 0, result.stderr)
    const head = p.git('rev-parse', 'HEAD')
    fs.unlinkSync(ready)
    p.write('.local/' + phase, 'inject')
    result = invoke('verify')
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /变化/)
    const currentHead = p.git('rev-parse', 'HEAD')
    assert.notEqual(currentHead, head)
    if (phase === 'amend-after-cache') {
      const saved = JSON.parse(fs.readFileSync(ready, 'utf8'))
      assert.equal(saved.payload.identity.head, head, '已落盘缓存仍只属于原身份')
      assert.throws(() => verifyReadiness(p.root, ready, { ...saved.payload.identity, head: currentHead }, pair.publicKey), /失效/)
    } else assert.equal(fs.existsSync(ready), false)
    result = invoke('verify')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(fs.readFileSync(ready, 'utf8')).payload.identity.head, currentHead)
    assert.equal(JSON.parse(fs.readFileSync(path.join(p.root, '.local/published.json'))).payload.head, currentHead)
  })
}

test('自动本地门禁：真实远端回执入口拦截漏验和错误签名，无本地专项明确不适用，不调用设备', t => {
  const p = processFixture(t)
  p.write('scripts/ios-evidence.mjs', fs.readFileSync(path.join(repository, 'scripts/ios-evidence.mjs'), 'utf8'))
  const base = p.commit()
  const remote = path.join(p.root, '.local/remote-cli.git')
  p.git('init', '--bare', '-q', remote); p.git('remote', 'add', 'origin', remote)
  p.write('README.md', 'documentation only'); const docsHead = p.commit()
  p.git('push', 'origin', 'HEAD:refs/heads/feature')
  const invoke = (head, signers = {}) => spawnSync(process.execPath, ['scripts/ios-evidence.mjs'], {
    cwd: p.root, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: 'example/bill', IOS_EVIDENCE_HEAD: head, IOS_EVIDENCE_BASE: base,
      IOS_EVIDENCE_PUBLISH: 'false', IOS_LOCAL_EVIDENCE_SIGNERS: JSON.stringify(signers) } })
  const noLocal = invoke(docsHead)
  assert.equal(noLocal.status, 0, noLocal.stderr); assert.equal(JSON.parse(noLocal.stdout).applicable, false)
  p.write('app/src/components/AmountField.vue', '<template>changed runtime</template>'); const head = p.commit()
  p.git('push', 'origin', 'HEAD:refs/heads/feature')
  const missing = invoke(head)
  assert.equal(missing.status, 1); assert.match(missing.stderr, /缺少本地必需专项/)
  const pair = generateKeyPairSync('ed25519'), now = Date.now(), required = requiredLocalSuites(p.root, base, head)
  const { name, reasons, ...suite } = required[0]
  const payload = { schema: 1, repository: 'example/bill', head, base, tree: p.git('rev-parse', 'HEAD^{tree}'),
    keyId: 'controlled', issuedAt: now, previousNotesSha: null, status: 'passed', completeCandidate: false,
    suites: [{ name, status: 'passed', definition: digest(suite), input: 'a'.repeat(64), reportHash: 'b'.repeat(64),
      host: 'c'.repeat(64), environmentHash: 'd'.repeat(64), completedAt: now - 1 }] }
  const manualPayload = { schema: 1, keyId: 'controlled', result: 'passed', productionInput: manualRequirement(p.root, base, head).input,
    source: head, artifactHash: 'a'.repeat(64), feedbackHash: 'b'.repeat(64), installationHash: 'c'.repeat(64),
    deviceHash: 'd'.repeat(64), version: '0.2.0', build: '4', model: 'iPhone 14 Pro Max', os: '27.2.1',
    scope: ['实际业务反馈测试替身'], installedAt: now - 2, acceptedAt: now - 1 }
  payload.manualAcceptance = { payload: manualPayload,
    signature: sign(null, Buffer.from(JSON.stringify(manualPayload)), pair.privateKey).toString('base64') }
  const signers = { controlled: pair.publicKey.export({ type: 'spki', format: 'pem' }) }
  const withoutManual = { ...payload, manualAcceptance: undefined }
  publishEnvelope(p.root, 'origin', { payload: withoutManual,
    signature: sign(null, Buffer.from(JSON.stringify(withoutManual)), pair.privateKey).toString('base64') })
  const manualMissing = invoke(head, signers)
  assert.equal(manualMissing.status, 1);
  assert.match(manualMissing.stderr, /人工真机验收/)
  payload.previousNotesSha = p.git('ls-remote', 'origin', notesRef).split(/\s/)[0]
  const envelope = { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), pair.privateKey).toString('base64') }
  publishEnvelope(p.root, 'origin', envelope)
  assert.equal(invoke(head).status, 1, '未登记签名者拒绝')
  const accepted = invoke(head, signers)
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.deepEqual(JSON.parse(accepted.stdout).suites, ['ui-entry'])
  for (const status of ['failure', 'cancelled', 'skipped', '', undefined, 'success']) {
    const run = spawnSync(process.execPath, [path.join(repository, 'scripts/ios-ci.mjs'), 'require-jobs'], {
      encoding: 'utf8', env: { ...process.env, IOS_CI_PLAN_STATUS: 'success', IOS_CI_CHECKS_STATUS: 'success',
        IOS_CI_IS_PR: 'true', IOS_CI_LOCAL_STATUS: status } })
    assert.equal(run.status, status === 'success' ? 0 : 1, String(status))
  }
})

test('自动本地门禁：随包测试名资源和源码说明文档在本地登记与真实远端入口使用同一人工验收判定', t => {
  const p = processFixture(t)
  for (const file of ['scripts/ios-local.mjs', 'scripts/ios-evidence.mjs'])
    p.write(file, fs.readFileSync(path.join(repository, file), 'utf8'))
  p.write('app/src/Help.vue', `<template><p v-for="URL of URLs">{{URL}}</p><p v-for="item of [import('./help/actual.md?raw')]">{{item}}</p></template>`)
  p.write('app/src/help/actual.md', 'bundled loop resource')
  p.git('branch', '-M', 'main')
  const base = p.commit(), remote = path.join(p.root, '.local/classifier-remote.git')
  p.git('init', '--bare', '-q', remote)
  p.git('remote', 'add', 'origin', remote)
  p.git('push', '-q', 'origin', 'main')
  p.git('switch', '-qc', 'feature')
  const pair = generateKeyPairSync('ed25519'), keyId = 'classification'
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' })
  p.write('.git/codex/local-gate.json', { schema: 1, base: 'main', remote: 'origin', remoteUrl: remote,
    repository: 'example/bill', previousHooks: null, signer: { keyId, publicKey } })
  for (const [file, expected] of [['app/src/domain/README.md', false], ['app/src/help/actual.md', true], ['app/public/rules.test.json', true]]) {
    p.write(file, file.endsWith('.md') ? 'developer documentation' : '{"business":true}')
    const head = p.commit()
    const local = spawnSync(process.execPath, ['scripts/ios-local.mjs', 'post-commit'], {
      cwd: p.root, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'false' } })
    assert.equal(local.status, 0, local.stderr)
    const candidate = JSON.parse(fs.readFileSync(path.join(p.root, '.git/codex/local-candidate.json')))
    assert.equal(candidate.manual.required, expected, file)
    p.git('push', '-q', 'origin', 'HEAD:refs/heads/feature')
    const required = requiredLocalSuites(p.root, base, head), now = Date.now()
    const payload = { schema: 1, repository: 'example/bill', head, base, tree: p.git('rev-parse', 'HEAD^{tree}'),
      keyId, issuedAt: now, previousNotesSha: p.git('ls-remote', 'origin', notesRef).split(/\s/)[0] || null,
      status: 'passed', completeCandidate: false,
      suites: required.map(({ name, reasons, ...suite }) => ({ name, status: 'passed', definition: digest(suite),
        input: 'a'.repeat(64), reportHash: 'b'.repeat(64), host: 'c'.repeat(64), environmentHash: 'd'.repeat(64), completedAt: now - 1 })) }
    publishEnvelope(p.root, 'origin', { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), pair.privateKey).toString('base64') })
    const result = spawnSync(process.execPath, ['scripts/ios-evidence.mjs'], { cwd: p.root, encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'example/bill', IOS_EVIDENCE_HEAD: head,
        IOS_EVIDENCE_BASE: base, IOS_EVIDENCE_PUBLISH: 'false', IOS_LOCAL_EVIDENCE_SIGNERS: JSON.stringify({ [keyId]: publicKey }) } })
    assert.equal(result.status, expected ? 1 : 0, result.stderr)
    if (expected) assert.match(result.stderr, /人工真机验收/)
  }
})

test('自动本地门禁：干净检出首次生成 Python 字节码不使计划失效，源文件及可执行权限变化仍拒绝', t => {
  const p = processFixture(t)
  p.write('.gitignore', '.local/\nnode_modules/\n__pycache__/\n*.py[cod]\n')
  const source = p.write('scripts/fixtures/cache_input.py', 'value = 1\n')
  p.commit()
  const plan = createPlan(p.root, 'scripts')
  const env = { ...process.env }; delete env.PYTHONDONTWRITEBYTECODE; delete env.PYTHONPYCACHEPREFIX
  const child = spawnSync('python3', ['-c', 'import importlib.util,sys;s=importlib.util.spec_from_file_location("fixture",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);assert m.value == 1', source], { env, encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.ok(fs.readdirSync(path.join(p.root, 'scripts/fixtures/__pycache__')).some(n => n.endsWith('.pyc')), '首次导入确实生成字节码')
  assert.doesNotThrow(() => assertPlan(p.root, plan), '生成物不改变测量源码')
  fs.chmodSync(source, 0o755)
  assert.throws(() => assertPlan(p.root, plan), /失效/, '源文件执行位受保护')
  fs.chmodSync(source, 0o644)
  p.write('scripts/fixtures/cache_input.py', 'value = 2\n')
  assert.throws(() => assertPlan(p.root, plan), /失效/, '不能排除真实 Python 源码')
})

function hookInstallationFixture(t) {
  const p = processFixture(t)
  for (const file of ['scripts/ios-local.mjs', 'scripts/ios-local.sh', 'scripts/toolchain.sh',
    '.githooks/pre-commit', '.githooks/post-commit', '.githooks/pre-push']) {
    p.write(file, fs.readFileSync(path.join(repository, file), 'utf8'))
    if (file.startsWith('.githooks/')) fs.chmodSync(path.join(p.root, file), 0o755)
  }
  p.write('.nvmrc', process.version.slice(1))
  p.git('branch', '-M', 'main'); const base = p.commit()
  p.git('update-ref', 'refs/remotes/origin/main', base)
  const origin = path.join(p.root, ".local/original hooks' directory")
  fs.mkdirSync(origin, { recursive: true })
  const config = { schema: 1, base: 'main', remote: 'origin', remoteUrl: 'fixture', repository: 'example/bill', previousHooks: origin, signer: {} }
  const configFile = p.write('.git/codex/local-gate.json', config), gitDirectory = path.join(p.root, '.git')
  p.git('config', 'core.hooksPath', origin)
  const hook = (name, body) => { const file = p.write(path.relative(p.root, path.join(origin, name)), '#!/bin/sh\n' + body); fs.chmodSync(file, 0o755); return file }
  return { ...p, origin, config, configFile, gitDirectory, hook,
    install: options => installLocalHooks(p.root, gitDirectory, configFile, JSON.parse(fs.readFileSync(configFile)), options) }
}

test('受管 hook：真实 Git 保留其他类型、原始路径资源、参数/stdin/退出码，并只串联一次', t => {
  const p = hookInstallationFixture(t), events = path.join(p.root, '.local/hook-events')
  const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'"
  p.hook('pre-commit', 'printf "pre\\n" >> ' + quote(events) + '\n')
  p.hook('post-commit', 'printf "post\\n" >> ' + quote(events) + '\n')
  const message = p.hook('commit-msg', 'printf "\\noriginal-message\\n" >> "$1"\ncat "$(dirname "$0")/support.txt" >> "$1"\n')
  p.write(path.relative(p.root, path.join(p.origin, 'support.txt')), 'original-directory-resource\n')
  p.hook('reference-transaction', 'printf "reference:%s\\n" "$1" >> ' + quote(events) + '\ncat >> ' + quote(events) + '\n')
  p.hook('post-rewrite', 'printf "%s\\n" "$1" > ' + quote(events + '.args') + '\ncat > ' + quote(events + '.stdin') + '\nexit 7\n')
  const original = fs.readFileSync(message), installed = p.install()
  assert.deepEqual(installed.forwarded, ['commit-msg', 'post-rewrite', 'reference-transaction'])
  assert.equal(p.install().directory, installed.directory, '同配置重装不新增 generation')
  p.write('note.txt', 'committed work'); p.git('add', 'note.txt')
  const env = { ...process.env, GITHUB_ACTIONS: 'false' }
  const committed = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'actual hook integration'], { cwd: p.root, env, encoding: 'utf8' })
  assert.equal(committed.status, 0, committed.stderr)
  const body = p.git('log', '-1', '--format=%B')
  assert.match(body, /original-message\noriginal-directory-resource/)
  const lines = fs.readFileSync(events, 'utf8').split('\n')
  assert.equal(lines.filter(s => s === 'pre').length, 1)
  assert.equal(lines.filter(s => s === 'post').length, 1)
  assert.ok(lines.includes('reference:prepared') && lines.includes('reference:committed'))
  assert.ok(lines.some(s => s.includes('refs/heads/main')), '引用事务 stdin 未丢失')
  const rewritten = spawnSync(path.join(installed.directory, 'post-rewrite'), ['rebase'], { cwd: p.root, input: 'old new\n', encoding: 'utf8' })
  assert.equal(rewritten.status, 7)
  assert.equal(fs.readFileSync(events + '.args', 'utf8'), 'rebase\n')
  assert.equal(fs.readFileSync(events + '.stdin', 'utf8'), 'old new\n')
  assert.deepEqual(fs.readFileSync(message), original, '不修改原 hook')
  p.hook('commit-msg', 'exit 23\n'); const head = p.git('rev-parse', 'HEAD')
  p.write('note.txt', 'should refuse'); p.git('add', 'note.txt')
  const refused = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'must refuse'], { cwd: p.root, env, encoding: 'utf8' })
  assert.notEqual(refused.status, 0)
  assert.equal(p.git('rev-parse', 'HEAD'), head, '原 hook 的拒绝仍阻断提交')
})

test('受管 hook：完整写入后才激活，配置切换失败保留意图并复用完整 generation 恢复', t => {
  const p = hookInstallationFixture(t)
  p.hook('commit-msg', 'exit 29\n')
  assert.throws(() => p.install({ activate: () => { throw new Error('activation failed') } }), /activation failed/)
  const interrupted = JSON.parse(fs.readFileSync(p.configFile))
  assert.equal(p.git('config', '--local', '--get', 'core.hooksPath'), p.origin)
  assert.equal(interrupted.hookActivation.from, p.origin)
  assert.equal(fs.readdirSync(interrupted.hooksPath).length, 4)
  const resumed = p.install()
  assert.equal(resumed.reused, true)
  assert.equal(resumed.directory, interrupted.hooksPath)
  assert.equal(p.git('config', '--local', '--get', 'core.hooksPath'), resumed.directory)
  assert.equal(JSON.parse(fs.readFileSync(p.configFile)).hookActivation, undefined)
  assert.equal(spawnSync(path.join(resumed.directory, 'commit-msg'), ['unused'], { cwd: p.root }).status, 29)
})

test('受管 hook：半写失败不切换或覆盖原配置，孤立残缺目录不阻塞重试，外部改动不覆盖', t => {
  const p = hookInstallationFixture(t), before = fs.readFileSync(p.configFile)
  let writes = 0
  assert.throws(() => p.install({ write: (...args) => { if (++writes === 2) throw new Error('partial write'); fs.writeFileSync(...args) } }), /partial write/)
  assert.deepEqual(fs.readFileSync(p.configFile), before)
  assert.equal(p.git('config', '--local', '--get', 'core.hooksPath'), p.origin)
  const orphan = path.join(p.gitDirectory, 'codex/hooks-orphan')
  fs.mkdirSync(orphan); fs.writeFileSync(path.join(orphan, 'pre-commit'), 'partial')
  const installed = p.install()
  assert.notEqual(installed.directory, orphan)
  const file = path.join(installed.directory, 'pre-commit'); fs.appendFileSync(file, '# external change\n')
  const modified = fs.readFileSync(file)
  assert.throws(() => p.install(), /外部改动/)
  assert.deepEqual(fs.readFileSync(file), modified)
  assert.equal(p.git('config', '--local', '--get', 'core.hooksPath'), installed.directory)
})

test('CI 完整原生入口保留多份局部修复证据、独立归档且拒绝重复和无效回执', async t => {
  const original=Object.getOwnPropertyDescriptor(process,'platform')
  Object.defineProperty(process,'platform',{value:'darwin'})
  try {
    const p=processFixture(t)
    p.write('app/src/fixture.ts','export const fixture=true')
    p.write('app/test-support/fixture.ts','export const fixture=true')
    for(const relative of controlInputs) if(!fs.existsSync(path.join(p.root,relative))) {
      fs.mkdirSync(path.dirname(path.join(p.root,relative)),{recursive:true})
      fs.cpSync(path.join(repository,relative),path.join(p.root,relative),{recursive:true})
    }
    for(const relative of ['app/package.json','app/capacitor.config.ts','app/vite.config.ts','app/tsconfig.json','app/tsconfig.tools.json','scripts/normalize-capacitor-spm.mjs'])
      if(!fs.existsSync(path.join(p.root,relative)))p.write(relative,'fixture')
    const {session}=environmentSession(p,'suspend')
    p.commit()
    const makeProof=name=>{
      const relative='.local/ios/tmp/ai-agent/ios-check-'+name
      const run=path.join(p.root,relative),startedAt=Date.now()-100
      const invocation='.local/ios/tmp/ai-agent/ios-invocation-'+name+'/result.json'
      const definition=checkDefinition(p.root,run,'resources',{target:'source'})
      const result={scope:'partial',status:'passed',check:'resources',options:{target:'source'},inputHash:inputHash(p.root),
        ownerPid:process.pid,invocation,startedAt,completedAt:startedAt+20,coverage:definition.coverage,
        command:{exit:0,program:path.basename(definition.program),args:definition.args},
        timings:[{stage:definition.stage,status:'passed',coverage:definition.coverage,log:definition.log,
          startedAt:startedAt+1,finishedAt:startedAt+19}]}
      p.write(invocation,{scope:'invocation',mode:'debug check',status:'passed',cleanupCompleted:true,
        ownerPid:process.pid,startedAt:startedAt-1,finishedAt:startedAt+21,
        check:{run:relative,name:'resources',inputHash:result.inputHash}})
      p.write(relative+'/result.json',result);p.write(relative+'/check.log','controlled source resource proof')
      return path.join(p.root,relative)
    }
    const precondition=makeProof('precondition'),repairs=[makeProof('one'),makeProof('two')]
    const {directory}=prepare(p,'native-sqlite','multiple-repairs')
    const calls=[]
    const command=async(_root,_program,args)=>{
      calls.push(args)
      if(args[1]==='debug'&&args[2]==='check')return 'EVIDENCE='+precondition+'\n'
      if(args[1]==='ios-smoke'){
        assert.deepEqual(args,['scripts/ios-app.sh','ios-smoke','--session',session,'--from',precondition,...repairs.flatMap(r=>['--from',r])])
        throw new Error('CONTROLLED_NATIVE_HANDOFF')
      }
      return ''
    }
    await assert.rejects(executeGroup(p.root,directory,'macos',{session,evidence:repairs,command}),/CONTROLLED_NATIVE_HANDOFF/)
    const receipt=JSON.parse(fs.readFileSync(path.join(directory,'native-sqlite/receipt.json')))
    assert.equal(receipt.status,'failed')
    assert.deepEqual(receipt.reports.filter(r=>r.primary).map(r=>r.role),['precondition','repair-0','repair-1'])
    for(const row of receipt.reports)assert.ok(fs.existsSync(path.join(directory,'native-sqlite',row.path)))
    for(const evidence of [[repairs[0],repairs[0]],Array(32).fill(repairs[0])]) {
      const run=prepare(p,'native-sqlite','invalid-'+evidence.length)
      await assert.rejects(executeGroup(p.root,run.directory,'macos',{session,evidence,command:()=>{throw new Error('must not execute')}}),/额外局部修复证据/)
    }
    p.write(path.relative(p.root,path.join(repairs[0],'result.json')),{status:'failed'})
    const invalid=prepare(p,'native-sqlite','failed-repair')
    let reached=false
    await assert.rejects(executeGroup(p.root,invalid.directory,'macos',{session,evidence:[repairs[0]],command:async(...args)=>{
      if(args[2][1]==='ios-smoke')reached=true
      return command(...args)
    }}),/执行器回执未通过/)
    assert.equal(reached,false,'失败证据必须在进入完整原生流程前拒绝')
  } finally {Object.defineProperty(process,'platform',original)}
})


test('业务失败后独立关闭会话，清理异常追加而不覆盖主因', async t => {
  const platform=Object.getOwnPropertyDescriptor(process,'platform')
  Object.defineProperty(process,'platform',{value:'darwin'})
  try {
    for (const closeFails of [false,true]) {
      const p=processFixture(t),run=prepare(p,'native-sqlite','business-close'),calls=[]
      const command=async(_root,_program,args,_log,timeout,options)=>{
        calls.push(args)
        if(args[2]==='create') return 'SESSION='+path.join(p.root,'.local/owned-session')+'\n'
        if(args[2]==='close') {
          assert.equal(timeout,120000)
          assert.equal(options.cleanupGraceMs,0)
          if(closeFails) throw new Error('CONTROLLED_CLOSE_FAILED')
          return ''
        }
        throw Object.assign(new Error('CONTROLLED_FUNCTIONAL_FAILED'),{code:'IOS_FUNCTIONAL_FAILED'})
      }
      await assert.rejects(executeGroup(p.root,run.directory,'macos',{command}),error=>{
        const primary=error instanceof AggregateError?error.errors[0]:error
        assert.equal(primary.code,'IOS_FUNCTIONAL_FAILED')
        if(closeFails)assert.match(error.errors[1].message,/CONTROLLED_CLOSE_FAILED/)
        return true
      })
      assert.equal(calls.at(-1)[2],'close')
      const group=JSON.parse(fs.readFileSync(path.join(run.directory,'group-macos.json')))
      assert.equal(group.status,'failed')
      assert.equal(group.failureCategory.category,'functional')
    }
  } finally {Object.defineProperty(process,'platform',platform)}
})


test('取消后的迟到超时回调不能覆盖先发生的取消，生产执行预算保持不变', async t => {
  const p=fixture(t),ready=path.join(p.root,'cancel-ready')
  const controller=new AbortController(),original=setTimeout
  let lateTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    if(ms===10000)lateTimeout=fn
    return original(fn,ms,...args)
  })
  const pending=runCommand(p.root,process.execPath,['-e',
    "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync("+JSON.stringify(ready)+",'ready');setInterval(()=>{},1000)"],
    path.join(p.root,'cancel.log'),10000,{cleanupGraceMs:500,signal:controller.signal})
  const outcome=pending.then(()=>undefined,error=>error)
  await waitForProcessState(()=>fs.existsSync(ready))
  assert.equal(typeof lateTimeout,'function')
  controller.abort()
  lateTimeout() // Model an already queued callback, without shortening any execution timer.
  const error=await outcome,primary=error instanceof AggregateError?error.errors[0]:error
  assert.equal(primary.code,'IOS_CANCELLED')
})

// Registration validates a whole selector, never a union of successful cases.
test('UI 原件登记保留完整选择、终态与原始时间边界', () => {
  const suite = registry(repository).suites['ui-ios-interaction']
  const now = Date.now()
  const valid = { scope: 'partial', status: 'passed', startedAt: now - 20, completedAt: now - 10,
    requested: { kind: 'scenario', name: suite.scenario },
    executedCases: selection('--scenario', suite.scenario, []).cases }
  assert.doesNotThrow(() => assertRegisteredUiTarget(suite, valid, valid.startedAt))
  for (const delta of [{ status: 'failed' }, { cancelled: true }, { failure: {} },
    { completedAt: undefined }, { completedAt: now - 30 }, { executedCases: valid.executedCases.slice(1) },
    { requested: { kind: 'scenario', name: 'keyboard-ready' } }])
    assert.throws(() => assertRegisteredUiTarget(suite, { ...valid, ...delta }, valid.startedAt))
  assert.throws(() => assertRegisteredUiTarget({ kind: 'scenario', scenario: suite.scenario }, valid, valid.startedAt))
})

test('可信读取兼容：原生单例仅接受已知用例和 macOS，不激活登记或降低既有范围', () => {
  const original = registry(repository), policy = structuredClone(original)
  const native = { kind: 'native', case: 'NativeTests/NativeSqliteTests/testIosStatusBarTheme',
    runner: 'macos', description: '受约束的原生单例读取契约' }
  policy.suites['native-reader-contract'] = native
  assert.equal(registry(repository, policy).suites['native-reader-contract'].case, native.case)
  for (const mutation of [
    { runner: 'linux' }, { case: 'NativeTests/NativeSqliteTests/testUnknown' },
    { case: 'DictionaryUITests/DictionaryTouchTests/test00DebugKeyboardReady' },
    { case: undefined }, { scenario: 'scale-10000' }, { kind: 'unknown-native' }
  ]) {
    const invalid = structuredClone(policy)
    invalid.suites['native-reader-contract'] = { ...native, ...mutation }
    assert.throws(() => registry(repository, invalid), /CI 套件定义无效/)
  }
  assert.deepEqual(registry(repository), original, '能力读取不能改写实际登记')
  const files = ['app/src/platform/appearance.ts']
  const before = selectSuites(original, 'change', files, { root: repository, execution: 'local' })
  const after = selectSuites(policy, 'change', files, { root: repository, execution: 'local' })
  assert.deepEqual(after, before, '仅认识类型不得移除旧策略的实际必需项')
  assert.ok(after.some(suite => suite.name === 'native-sqlite'))
  assert.deepEqual(policy.profiles.final, original.profiles.final)
})
