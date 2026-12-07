import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { registry, selectSuites, consolidateRecovery, requiredLocalFromPolicies, remoteSuite } from '../lib/ios-ci-plan.mjs'
import { relevantChange } from '../lib/ios-measurement-scope.mjs'
import { bootProgramInput, bootGroupInput } from '../lib/ios-boot-scope.mjs'
import { bootCiProducerInput, ciProducerInput } from '../lib/ios-execution-inputs.mjs'
import { assertPairedRecovery } from '../lib/ios-test-reports.mjs'

const root = fs.realpathSync(new URL('../../', import.meta.url).pathname)
const swift = 'app/ios/App/UITests/DictionaryTouchTests.swift'

test('CI 启动选测仅排除显式 Linux 且不含启动套件的叶子，原生生产者仍完整绑定', () => {
  const file = 'scripts/lib/ios-ci-run.mjs', before = fs.readFileSync(path.join(root, file), 'utf8')
  assert.ok(bootGroupInput(ciProducerInput(before)))
  const boot = { kind: 'environment' }
  for (const after of [before.replace('documentTestArgs()', 'documentTestArgs({ changed: true })'),
    before.replace('appTestCommands(dest)', 'appTestCommands(dest, { changed: true })'),
    before.replace('src/app/designContract.spec.ts', 'src/app/another.spec.ts'),
    before.replace('文档引用或登记检查范围不符。', '文档报告说明变化')]) {
    assert.notEqual(after, before)
    assert.equal(bootCiProducerInput(after), bootCiProducerInput(before))
    assert.equal(relevantChange(boot, file, new Map([[file, { before, after }]]), root), false)
  }
  const leaf = before.replace('documentTestArgs()', 'documentTestArgs({ changed: true })')
  assert.notEqual(ciProducerInput(leaf), ciProducerInput(before), '完整原生/其他执行范围不能借启动投影缩减')
  const selected = selectSuites(registry(root), 'change', [file], {
    changes: new Map([[file, { before, after: leaf }]]), root
  })
  assert.ok(selected.some(s => s.name === 'scripts'))
  assert.ok(selected.some(s => s.name === 'scripts-macos'))
  assert.ok(!selected.some(s => s.name === 'simulator-boot'))
})

test('CI 启动选测保留启动、预算、共享调度、归属、收尾及未知分流变化', () => {
  const file = 'scripts/lib/ios-ci-run.mjs', before = fs.readFileSync(path.join(root, file), 'utf8')
  const mutations = [
    text => text.replace("'create', '--boot'", "'create', '--changed-boot'"),
    text => text.replace('createExecutionDeadline(Infinity)', 'createExecutionDeadline(1000)'),
    text => text.replace('executionGroup(s) === group', "executionGroup(s) === 'linux'"),
    text => text.replace("borrowedSession?'suspend':'close'", "borrowedSession?'close':'suspend'"),
    text => text.replace('readiness.runId !== owned.context.runId', 'readiness.runId === owned.context.runId'),
    text => text.replace('if (session && !closeAttempted)', 'if (session && closeAttempted)'),
    text => text.replace('completedAt: Date.now(),', 'completedAt: Date.now() + 1,'),
    text => text.replace("'--script-files'", "'--changed-script-files'"),
    text => text.replace("group === 'linux' && !suites.some", "group === 'macos' && !suites.some"),
    text => text.replace("!suites.some(item => item.kind === 'environment')", 'true'),
    text => text.replace("item.kind === 'environment'", "item.kind === 'environ ment'"),
    text => text.replace("if (suite.kind === 'environment')", "if (suite.kind === 'unknown')"),
    text => text.replace('const suites =', "group = 'linux'; const suites ="),
    text => text.replace('const needsSession =', "for (group of ['linux']) {} const needsSession ="),
    text => text.replace('const needsSession =', 'suites.reverse(); const needsSession ='),
    text => text.replace('const needsSession =', 'unknownAlias(suites); const needsSession ='),
    text => text.replace('const needsSession =', 'eval("group = 1"); const needsSession ='),
    text => text.replace('const needsSession =', 'new Function("return 1")(); const needsSession ='),
    text => "import './unknown-initializer.mjs'\n" + text,
    text => 'globalThis.__bootScopeUnknown = true\n' + text,
    text => text.replace('// CI_CONSUMER_BOUNDARY:', '// UNKNOWN_BOUNDARY:'),
    text => text + '\n// CI_CONSUMER_BOUNDARY: duplicate\n',
    text => text.replace('const needsSession =', 'const needsSession = (')
  ]
  for (const mutate of mutations) {
    const after = mutate(before)
    assert.notEqual(after, before, mutate.toString())
    assert.notEqual(bootCiProducerInput(after), bootCiProducerInput(before), mutate.toString())
    assert.equal(relevantChange({ kind: 'environment' }, file, new Map([[file, { before, after }]]), root), true, mutate.toString())
  }
  assert.equal(globalThis.__bootScopeUnknown, undefined, '候选源码仅作为数据解析，不能执行其初始化')
  assert.equal(relevantChange({ kind: 'environment' }, file, new Map([[file, { before: null, after: before }]]), root), true)
})

test('CI 启动可信基线要求取并集，候选删除启动规则不能免除真实启动改动', () => {
  const base = registry(root), head = structuredClone(base), file = 'scripts/lib/ios-ci-run.mjs'
  head.rules = head.rules.filter(rule => !rule.suites.includes('simulator-boot'))
  const before = fs.readFileSync(path.join(root, file), 'utf8')
  const leaf = before.replace('documentTestArgs()', 'documentTestArgs({ changed: true })')
  const changes = after => new Map([[file, { before, after }]])
  assert.ok(!requiredLocalFromPolicies(base, head, [file], changes(leaf), root).some(s => s.name === 'simulator-boot'))
  const startup = before.replace("'create', '--boot'", "'create', '--changed-boot'")
  assert.ok(requiredLocalFromPolicies(base, head, [file], changes(startup), root).some(s => s.name === 'simulator-boot'))
  assert.ok(requiredLocalFromPolicies(head, base, [file], changes(startup), root).some(s => s.name === 'simulator-boot'))
})

test('启动投影升级按基线能力分别判定，旧基线要求进入本地签发范围', () => {
  const current = registry(root), legacy = structuredClone(current), file = 'scripts/lib/ios-ci-run.mjs'
  delete legacy.ciBootScope
  const before = fs.readFileSync(path.join(root, file), 'utf8')
  const after = before.replace('documentTestArgs()', 'documentTestArgs({ changed: true })')
  const changes = new Map([[file, { before, after }]])
  const needed = (base, head) => requiredLocalFromPolicies(base, head, [file], changes, root).some(s => s.name === 'simulator-boot')
  assert.equal(needed(current, current), false)
  assert.equal(needed(legacy, current), true, '候选能力标记不能豁免旧基线')
  assert.equal(needed(current, legacy), true, '策略回退同样不能静默丢掉要求')
  const explicit = structuredClone(legacy); explicit.ciBootScope = 1
  assert.equal(needed(explicit, current), true)
  const malformed = structuredClone(current); malformed.ciBootScope = 99
  assert.throws(() => registry(root, malformed), /启动投影版本/)
})

test('动态分流别名、括号调用及计算全局访问不允许排除 Linux 叶子', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/lib/ios-ci-run.mjs'), 'utf8')
  for (const setup of ['(eval)("unknown routing");',
    'const invoke = eval; invoke("unknown routing");',
    'const build = Function; build("unknown routing")();',
    'const invoke = globalThis["ev" + "al"]; invoke("unknown routing");']) {
    const before = source.replace('const needsSession =', setup + ' const needsSession =')
    const after = before.replace('documentTestArgs()', 'documentTestArgs({ changed: true })')
    assert.equal(bootGroupInput(ciProducerInput(before)), undefined, setup)
    assert.notEqual(bootCiProducerInput(before), bootCiProducerInput(after), setup)
    const file = 'scripts/lib/ios-ci-run.mjs'
    assert.equal(relevantChange({ kind: 'environment' }, file, new Map([[file, { before, after }]]), root), true, setup)
  }
})

test('文档套件引入前后的启动路径相同，旧可信判据仍保留其原要求', () => {
  const file = 'scripts/lib/ios-ci-run.mjs'
  const before = execFileSync('git', ['show', '0813b01df377feb9c8854458280cb49f9f6ca310:' + file], { cwd: root, encoding: 'utf8' })
  // Pin the actual documentation/projection transition. The current producer
  // may legitimately change shared dispatch or cleanup after that transition.
  const after = execFileSync('git', ['show', 'ad7a536da507bce9525c767139bf546af48fc1d7:' + file], { cwd: root, encoding: 'utf8' })
  assert.equal(bootCiProducerInput(after), bootCiProducerInput(before))
  assert.equal(relevantChange({ kind: 'environment' }, file, new Map([[file, { before, after }]]), root), false)
  // 旧可信代码仍比较完整生产者；候选不能靠新规则自称旧基线已豁免。
  assert.notEqual(ciProducerInput(after), ciProducerInput(before))
})

test('可信旧基线遇到新增用例和场景保守选中，不执行或要求识别 PR 的新选择器', () => {
  const r = registry(root), before = fs.readFileSync(path.join(root, swift), 'utf8')
  const changes = new Map([[swift, { before, after: before + '\n// new tests registered by PR\n' }]])
  for (const selection of [{ case: 'DictionaryUITests/DictionaryTouchTests/testNewRecovery' }, { scenario: 'new-recovery' }]) {
    const suite = { kind: 'ui', runner: 'macos', ...selection }
    assert.equal(relevantChange(suite, swift, changes), true)
    const head = structuredClone(r)
    head.suites['ui-new-recovery'] = suite
    head.rules.push({ paths: [swift], suites: ['ui-new-recovery'] })
    assert.ok(requiredLocalFromPolicies(r, head, [swift], changes, root).some(s => s.name === 'ui-new-recovery'))
  }
  assert.equal(relevantChange(r.suites['ui-merge'], swift, new Map([[swift, { before, after: before }]])), false)
})

test('启动分流只排除不可达 App 正文；调度和预算变化仍选中', () => {
  const before = fs.readFileSync(path.join(root, 'scripts/ios-app.mjs'), 'utf8')
  assert.ok(bootProgramInput(before))
  const body = before.replace('async function runPartial(session, selected, toolchain, requested) {',
    'async function runPartial(session, selected, toolchain, requested) { throw Error("App-only");')
  assert.equal(bootProgramInput(before), bootProgramInput(body))
  assert.equal(relevantChange({ kind: 'environment' }, 'scripts/ios-app.mjs',
    new Map([['scripts/ios-app.mjs', { before, after: body }]]), root), false)
  for (const after of [before.replace("args[1] === 'create'", "args[1] === 'other'"),
    before.replace('terminationGraceMs = 10_000', 'terminationGraceMs = 11_000')]) {
    assert.notEqual(bootProgramInput(before), bootProgramInput(after))
    assert.equal(relevantChange({ kind: 'environment' }, 'scripts/ios-app.mjs',
      new Map([['scripts/ios-app.mjs', { before, after }]]), root), true)
  }
})

test('完整原生覆盖成对恢复时去重，其他模式、runner 和显式恢复均保留', () => {
  const r = registry(root), native = { name: 'native-sqlite', ...r.suites['native-sqlite'] }
  const recovery = { name: 'recovery', ...r.suites.recovery }
  assert.deepEqual(consolidateRecovery([native, recovery]), [native])
  for (const changed of [{ ...native, mode: 'ios-touch' }, { ...native, kind: 'check' }, { ...native, runner: 'linux' }])
    assert.equal(consolidateRecovery([changed, recovery]).length, 2)
  assert.deepEqual(consolidateRecovery([recovery]), [recovery])
  assert.ok(selectSuites(r, 'recovery').some(s => s.name === 'recovery'))
})

test('成对恢复必须真实有序、精确阶段回读，缺失或伪造不能由完整模式名称冒领', () => {
  const phases = [], logs = new Map()
  for (const name of ['snapshot-ready', 'migration-recorded', 'upgrade-committed']) {
    for (const [prefix, expectedFailure, startedAt] of [['interruption', true, 100], ['recovery', false, 200]]) {
      const log = '/owned/' + prefix + '-' + name + '.log'
      phases.push({ stage: 'test', status: 'passed', coverage: ['recovery/' + name], log, expectedFailure, startedAt, finishedAt: startedAt + 10 })
      logs.set(log, prefix === 'interruption' ? 'interrupted' :
        `LEDGER_PROCESS_INTERRUPTION_RECOVERED ${name}\nTest Case '-[NativeTests.NativeSqliteTests testRecoverProcessInterruption]' passed\nExecuted 1 test, with 0 failures\n** TEST EXECUTE SUCCEEDED **\n`)
    }
  }
  assert.doesNotThrow(() => assertPairedRecovery(phases, log => logs.get(log)))
  for (const mutate of [rows => rows.pop(), rows => { rows[1].startedAt = 50 }, rows => { rows[1].expectedFailure = true }]) {
    const rows = structuredClone(phases); mutate(rows)
    assert.throws(() => assertPairedRecovery(rows, log => logs.get(log)))
  }
  assert.throws(() => assertPairedRecovery(phases, log => logs.get(log).replace('snapshot-ready', 'wrong-stage')))
})

test('可信核验器自身的兼容补丁只选常规，不触发模拟器专项', () => {
  const files = ['scripts/lib/ios-ci-plan.mjs', 'scripts/lib/ios-measurement-scope.mjs',
    'scripts/lib/ios-boot-scope.mjs', 'scripts/lib/ios-success-path-compat.mjs', 'scripts/lib/ios-test-reports.mjs',
    'scripts/tests/ios-trusted-selection.test.mjs', 'scripts/tests/ios-ci.test.mjs', 'agent-works/testing/guide.md']
  // 无源码精简信息的保守路径并集也不能命中启动执行器，兼容尚未升级的可信基线。
  const rows = selectSuites(registry(root), 'change', files, { execution: 'local' })
  assert.ok(rows.length > 0)
  assert.ok(rows.every(remoteSuite))
})
