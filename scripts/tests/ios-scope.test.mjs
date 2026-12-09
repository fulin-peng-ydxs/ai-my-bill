import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { bootProgramInput } from '../lib/ios-boot-scope.mjs'
import { relevantChange } from '../lib/ios-measurement-scope.mjs'
import { suiteMeasurement, caseMeasurement } from '../lib/ios-execution-inputs.mjs'
import { registry, selectSuites, requiredLocalFromPolicies, consolidateRecovery, createPlan } from '../lib/ios-ci-plan.mjs'
import { requiredModePhases, assertModePhases, assertPairedRecovery } from '../lib/ios-test-reports.mjs'
import { automaticLocalGate } from '../lib/ios-local-delivery.mjs'
import { capacityExecutionIsolated } from '../lib/ios-capacity-scope.mjs'

const repository = fs.realpathSync(new URL('../../', import.meta.url).pathname)
const program = 'scripts/ios-app.mjs'
const cli = fs.readFileSync(path.join(repository, program), 'utf8')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-scope-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  for (const file of [program, 'scripts/lib/ios-execution-policy.mjs', 'app/ios/App/UITests/DictionaryTouchTests.swift',
    'app/ios/App/NativeTests/NativeSqliteTests.swift',
    'scripts/lib/ios-scale-run.mjs', 'scripts/lib/ios-scenario-evidence.mjs', 'scripts/lib/ios-simulator-performance.mjs'])
    write(file, fs.readFileSync(path.join(repository, file)))
  return { root, write }
}

test('范围修复：恢复面板不按 Ledger 前缀误选搜索，原明细消费者及共享根仍保留跨页', () => {
  const r = registry(repository)
  const names = file => selectSuites(r, 'change', [file], { execution: 'local', root: repository }).map(s => s.name)
  const panel = names('app/src/components/LedgerRecoveryDialog.vue')
  assert.ok(panel.includes('ui-recovery-snapshot') && panel.includes('ui-recovery-startup'))
  assert.ok(panel.includes('ui-data-management'))
  assert.ok(!panel.includes('ui-query') && !panel.includes('ui-query-input'))
  for (const file of ['app/src/components/LedgerListItem.vue', 'app/src/components/LedgerContextActions.vue'])
    assert.ok(names(file).includes('ui-query'), file)
  for (const name of ['ui-entry', 'ui-query', 'ui-reports', 'ui-personal', 'ui-recovery-startup'])
    assert.ok(names('app/src/App.vue').includes(name), name)
})

test('范围修复：启动按可证明的 debug-create 调度判断，恢复正文与完整 Shell 不误选', () => {
  const after = cli.replace('async function runPartial(session, selected, toolchain, requested) {',
    'async function runPartial(session, selected, toolchain, requested) {\n  throw new Error("changed App test body")')
  assert.notEqual(after, cli)
  assert.equal(bootProgramInput(after), bootProgramInput(cli))
  const suite = { kind: 'environment' }
  assert.equal(relevantChange(suite, program, new Map([[program, { before: cli, after }]])), false)
  assert.equal(relevantChange(suite, 'scripts/lib/ios-app-full.sh', new Map([[program, { before: cli, after }]])), false)
  for (const changed of [cli.replace('budgets.boot', 'budgets.boot + 1'), cli.replace("'bootstatus'", "'bootstatus-changed'"),
    cli.replace("const afterBoot=boot && args[4]", "const afterBoot=boot && 'close'")]) {
    assert.notEqual(changed, cli)
    assert.equal(relevantChange(suite, program, new Map([[program, { before: cli, after: changed }]])), true)
  }
  for (const changed of [cli.replace("args[1] === 'create'", "args[1] === 'cre ate'"),
    cli + '\nrunPartial()\n', cli + '\ninvalid ::::']) {
    assert.equal(bootProgramInput(changed), undefined)
    assert.equal(relevantChange(suite, program, new Map([[program, { before: cli, after: changed }]])), true)
  }
  assert.equal(relevantChange(suite, 'scripts/lib/ios-app-full.sh', undefined), true, '无法证明 dispatch 时保守选中')
})

test('范围修复：启动证据不因 App 测试正文失效，预算和清理变化仍失效', t => {
  const p = fixture(t), measure = () => suiteMeasurement(p.root, { kind: 'environment' })
  const before = measure()
  p.write(program, cli.replace('async function runPartial(session, selected, toolchain, requested) {',
    'async function runPartial(session, selected, toolchain, requested) {\n  throw new Error("App-only")'))
  p.write('scripts/lib/ios-app-full.sh', 'changed full runner')
  assert.equal(measure(), before)
  p.write(program, cli.replace('terminationGraceMs = 10_000', 'terminationGraceMs = 11_000'))
  assert.notEqual(measure(), before)
})

test('范围修复：真实 Git 规划向启动分流提供 mjs 差异，CI 消费修改不误选而执行修改仍选中', t => {
  const p = fixture(t)
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: p.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('config', 'user.name', 'scope')
  git('config', 'user.email', 'scope@example.invalid')
  p.write('.gitignore', '.local/\n')
  p.write('config/ios-ci.json', fs.readFileSync(path.join(repository, 'config/ios-ci.json')))
  p.write('app/package-lock.json', '{"packages":{}}')
  const file = 'scripts/lib/ios-ci-run.mjs', original = fs.readFileSync(path.join(repository, file), 'utf8')
  p.write(file, original)
  git('add', '.')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  p.write(file, original.replace('局部归档结果与原始封存结果不一致。', 'changed consumer rejection'))
  assert.ok(!createPlan(p.root, 'pull-request', { base }).localRequired.some(s => s.name === 'simulator-boot'))
  p.write(file, original.replace('const remaining = () => deadline.remaining()', 'const remaining = () => { throw new Error("producer changed"); }'))
  assert.ok(createPlan(p.root, 'pull-request', { base }).localRequired.some(s => s.name === 'simulator-boot'))
})

test('范围修复：容量函数与阈值不失效普通页面和 SQLite，容量自身仍绑定全部正文', t => {
  const p = fixture(t), id = 'DictionaryUITests/DictionaryTouchTests/test08MergeCancel'
  const measure = () => [caseMeasurement(p.root, id), suiteMeasurement(p.root, { kind: 'full', mode: 'ios-smoke' }),
    suiteMeasurement(p.root, { kind: 'scenario', scenario: 'scale-10000' })]
  const before = measure(), file = 'scripts/lib/ios-scale-run.mjs'
  const original = fs.readFileSync(path.join(p.root, file), 'utf8')
  p.write(file, original.replace('export function readScaleEvent(file,label) {',
    'export function readScaleEvent(file,label) {\n  throw new Error("capacity changed")'))
  p.write('config/ios-simulator-performance.json', '{"changedThreshold":true}')
  const after = measure()
  assert.deepEqual(after.slice(0, 2), before.slice(0, 2))
  assert.notEqual(after[2], before[2])
  p.write(file, original + '\nglobalThis.unexpectedModuleLoad = true\n')
  assert.notEqual(measure()[0], before[0], '模块加载副作用不得被忽略')
  p.write(file, original + '\nimport "./scope-helper.mjs"\n')
  p.write('scripts/lib/scope-helper.mjs', 'globalThis.helper = 1')
  const imported = measure()[0]
  p.write('scripts/lib/scope-helper.mjs', 'globalThis.helper = 2')
  assert.notEqual(measure()[0], imported, '新导入及其真实依赖不能成为盲区')
  p.write(file, original + '\ninvalid ::::')
  assert.notEqual(measure()[0], before[0], '未知语法保守绑定')
})

test('范围修复：容量隔离必须正向证明，弱化 guard、共享导入及未知动态依赖均绑定真实正文', t => {
  const p = fixture(t), id = 'DictionaryUITests/DictionaryTouchTests/test08MergeCancel'
  assert.equal(capacityExecutionIsolated(p.root), true)
  for (const program of [cli.replace("selected.scheme === 'Capacity' && selected.capacity", 'selected.capacity'),
    cli + '\nimport {runScaleSimulator} from "./lib/ios-scale-run.mjs"\n',
    cli + '\nawait import("./other-helper.mjs")\n']) {
    p.write('scripts/ios-app.mjs', program)
    assert.equal(capacityExecutionIsolated(p.root), false)
    const before = caseMeasurement(p.root, id)
    const file = 'scripts/lib/ios-scale-run.mjs', raw = fs.readFileSync(path.join(p.root, file), 'utf8')
    p.write(file, raw.replace('export function readScaleEvent(file,label) {',
      'export function readScaleEvent(file,label) {\n throw Error("no proven isolation")'))
    assert.notEqual(caseMeasurement(p.root, id), before)
    p.write(file, raw)
  }
})

test('范围修复：成对恢复只由完整 SQLite 严格覆盖，双策略并集不删除其他专项', () => {
  const r = registry(repository), native = { name: 'native-sqlite', ...r.suites['native-sqlite'] }
  const recovery = { name: 'recovery', ...r.suites.recovery }
  assert.deepEqual(consolidateRecovery([native, recovery]), [native])
  assert.deepEqual(consolidateRecovery([recovery]), [recovery])
  for (const changed of [{ ...native, mode: 'ios-touch' }, { ...native, kind: 'engineering' }, { ...native, runner: 'linux' }])
    assert.equal(consolidateRecovery([changed, recovery]).length, 2)
  assert.equal(consolidateRecovery([native, { ...recovery, scenario: 'interruption-snapshot-ready' }]).length, 2)
  const head = structuredClone(r)
  head.rules = head.rules.filter(rule => !rule.suites.includes('native-sqlite'))
  const rows = requiredLocalFromPolicies(r, head, ['app/src/data/ledgerDatabase.ts'], undefined, repository)
  assert.ok(rows.some(s => s.name === 'native-sqlite'), '不能靠 PR 登记删除基线的完整原生要求')
  assert.ok(!rows.some(s => s.name === 'recovery'), '相同三阶段已经包含在完整原生中')
  const phases = requiredModePhases('ios-smoke').map(([stage, key, log], i) =>
    ({ stage, coverage: [key], status: 'passed', log: log ?? String(i) }))
  for (const phase of ['snapshot-ready', 'migration-recorded', 'upgrade-committed']) {
    assert.equal(phases.filter(p => p.coverage.includes('recovery/' + phase)).length, 2)
    const missing = phases.find(p => p.log === 'recovery-' + phase + '.log')
    assert.throws(() => assertModePhases('ios-smoke', phases.filter(p => p !== missing), () => '** TEST BUILD SUCCEEDED **'), /必需阶段/)
  }
})

test('范围修复：整组代替恢复须真实阶段回读，缺阶段、假成功、乱序及失败均拒绝', () => {
  const phases = [], logs = new Map()
  for (const [i, name] of ['snapshot-ready', 'migration-recorded', 'upgrade-committed'].entries()) {
    phases.push({ stage: 'test', coverage: ['recovery/' + name], log: 'interruption-' + name + '.log',
      status: 'passed', expectedFailure: true, finishedAt: 10 + i * 10 })
    phases.push({ stage: 'test', coverage: ['recovery/' + name], log: 'recovery-' + name + '.log',
      status: 'passed', expectedFailure: false, startedAt: 11 + i * 10 })
    logs.set('interruption-' + name + '.log', 'owned interruption')
    logs.set('recovery-' + name + '.log', "Test Case '-[NativeTests.NativeSqliteTests testRecoverProcessInterruption]' passed\n" +
      'Executed 1 test, with 0 failures\n** TEST SUCCEEDED **\nLEDGER_PROCESS_INTERRUPTION_RECOVERED ' + name)
  }
  const read = file => { if (!logs.has(file)) throw new Error('missing raw log'); return logs.get(file) }
  assert.doesNotThrow(() => assertPairedRecovery(phases, read))
  for (const index of [0, 1, 2, 3, 4, 5]) {
    assert.throws(() => assertPairedRecovery(phases.filter((_, i) => i !== index), read))
    const changed = structuredClone(phases)
    changed[index].status = 'cancelled'
    assert.throws(() => assertPairedRecovery(changed, read))
  }
  const reversed = structuredClone(phases)
  reversed[1].startedAt = 1
  assert.throws(() => assertPairedRecovery(reversed, read))
  const valid = logs.get(phases[1].log)
  for (const changed of [valid.replace('snapshot-ready', 'snapshot-ready-extra'),
    valid + '\nLEDGER_PROCESS_INTERRUPTION_RECOVERED snapshot-ready', valid.replace('** TEST SUCCEEDED **', '')]) {
    logs.set(phases[1].log, changed)
    assert.throws(() => assertPairedRecovery(phases, read))
  }
  logs.set(phases[1].log, 'Executed 1 test, with 0 failures')
  assert.throws(() => assertPairedRecovery(phases, read), /真实成功/)
})

test('范围修复：合并恢复覆盖仍承接新失败与未完成登记，旧成功及输入变化不能消除屏障', t => {
  const p = fixture(t)
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: p.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('config', 'user.name', 'scope')
  git('config', 'user.email', 'scope@example.invalid')
  p.write('.gitignore', '.local/\n')
  p.write('config/ios-ci.json', fs.readFileSync(path.join(repository, 'config/ios-ci.json')))
  p.write('app/package-lock.json', '{"packages":{}}')
  p.write('scripts/lib/ios-local-partials.mjs', "export { partialMeasurement, registerPartial } from './ios-local-measurement.mjs'\n")
  p.write('scripts/lib/ios-local-measurement.mjs', 'export function partialMeasurement() {}\nexport function registerPartial() {}\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  p.write('app/src/data/ledgerDatabase.ts', 'export const changed = true')
  const now = Date.now() - 1000
  const file = '.local/ios/tmp/ai-agent/ios-ci-local-index/attempt-' + randomUUID() + '.json'
  const failure = { suite: 'recovery', status: 'failed', startedAt: now, completedAt: now + 10, order: '1', input: 'old input' }
  p.write(file, JSON.stringify({ schema: 1, entries: [failure, { ...failure, status: 'passed', completedAt: now + 5 }] }))
  const original = fs.readFileSync(path.join(p.root, file))
  const gate = automaticLocalGate(p.root, base)
  assert.ok(!gate.plan.localRequired.some(s => s.name === 'recovery'))
  assert.equal(gate.result.suites.find(s => s.suite === 'native-sqlite').requiredAfter, now + 10)
  assert.equal(gate.result.status, 'incomplete')
  assert.deepEqual(fs.readFileSync(path.join(p.root, file)), original)
  p.write(file, JSON.stringify({ schema: 1, entries: [{ ...failure, completedAt: 'unknown' }] }))
  assert.throws(() => automaticLocalGate(p.root, base), /恢复失败登记时间无效/)
})
