import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { registry, selectSuites, consolidateRecovery, requiredLocalFromPolicies, remoteSuite } from '../lib/ios-ci-plan.mjs'
import { relevantChange } from '../lib/ios-measurement-scope.mjs'
import { bootProgramInput } from '../lib/ios-boot-scope.mjs'
import { assertPairedRecovery } from '../lib/ios-test-reports.mjs'

const root = fs.realpathSync(new URL('../../', import.meta.url).pathname)
const swift = 'app/ios/App/UITests/DictionaryTouchTests.swift'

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
  const file = 'scripts/lib/ios-ci-run.mjs', before = fs.readFileSync(path.join(root, file), 'utf8')
  const files = [file, 'scripts/lib/ios-ci-plan.mjs', 'scripts/lib/ios-measurement-scope.mjs',
    'scripts/lib/ios-boot-scope.mjs', 'scripts/lib/ios-success-path-compat.mjs', 'scripts/lib/ios-test-reports.mjs',
    'scripts/tests/ios-trusted-selection.test.mjs', 'agent-works/testing/guide.md']
  const rows = selectSuites(registry(root), 'change', files, { root, execution: 'local',
    changes: new Map([[file, { before, after: before + '\n// consumer validation\n' }]]) })
  assert.ok(rows.length > 0)
  assert.ok(rows.every(remoteSuite))
})
