import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { inputHash, controlInputs } from '../lib/ios-verification.mjs'
import { touchStageNames, touchStageInputs, snapshotTouchInputs, readTouchInputs, touchStageCases } from '../lib/ios-touch-inputs.mjs'
import { swiftTestMethods } from '../lib/ios-swift-selection.mjs'

const repository = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const ui = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const shell = 'scripts/lib/ios-app-full.sh'
const python = 'scripts/fixtures/dictionary-touch.py'
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-touch-inputs-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, value, { mode: 0o600 })
  }
  for (const name of controlInputs) if (name !== 'scripts/lib') write(name, 'fixture')
  for (const name of ['app/src', 'app/native-tests', 'app/test-support', 'app/ios/App', 'scripts/lib', 'scripts/tests'])
    fs.mkdirSync(path.join(root, name), { recursive: true })
  for (const name of ['app/package.json', 'app/package-lock.json', 'app/capacitor.config.ts', 'app/vite.config.ts',
    'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs']) write(name, '{}')
  for (const name of [ui, shell, 'app/ios/App/NativeTests/NativeSqliteTests.swift',
    'app/test-support/reportTouchFixture.json']) write(name, fs.readFileSync(path.join(repository, name)))
  for (const name of fs.readdirSync(path.join(repository, 'scripts/fixtures')).filter(name => name.endsWith('.py')))
    write('scripts/fixtures/' + name, fs.readFileSync(path.join(repository, 'scripts/fixtures', name)))
  write('scripts/lib/runtime-helper.mjs', 'export const value = 1')
  const mutateMethod = name => {
    const file = path.join(root, ui), before = fs.readFileSync(file, 'utf8')
    const signature = new RegExp('func ' + name + '\\([^{}]*?\\)\\s*(?:throws\\s*)?(?:->[^{}]+)?\\{').exec(before)?.[0]
    assert.ok(signature)
    write(ui, before.replace(signature, signature + '\n        XCTAssertTrue(1 == 1)'))
  }
  return { root, write, mutateMethod }
}
function changedFrom(before, after, index) {
  for (let i = 0; i < touchStageNames.length; i++)
    assert.equal(before[touchStageNames[i]] === after[touchStageNames[i]], i < index, touchStageNames[i])
}

for (const [name, index] of [['test15ExpensePrepareSave', 3], ['test53IosLandscapeCandidates', 1],
  ['test37ReportTimeGrains', 7], ['test31LedgerPagingSearch', 6], ['test33LedgerEditReturn', 6],
  ['test34LedgerUnicodeInput', 6], ['test35LedgerUnicodePaste', 6], ['scrollLedgerEnd', 6], ['reportFixtureScope', 7],
  ['test00DebugKeyboardReady', 3], ['test00PrepareReportApp', 7], ['test00PrepareDimensionReport', 8], ['password', 9], ['test50DataExternalRestore', 9],
  ['recoverInternalSnapshot', 10], ['test55StartupSnapshotRecovery', 11]])
  test('阶段依赖仅使该 Swift 用例及后续账本阶段失效：' + name, t => {
    const f = fixture(t), before = touchStageInputs(f.root)
    f.mutateMethod(name)
    changedFrom(before, touchStageInputs(f.root), index)
  })

test('共享 Swift、执行器与生产数据依赖保守失效，开发检查和生成物不扩散', t => {
  const f = fixture(t), before = touchStageInputs(f.root)
  for (const [name, value] of [
    ['scripts/tests/ios-another.test.mjs', 'changed'], ['app/src/unchanged.spec.ts', 'changed'],
    ['app/vitest.config.ts', 'changed'], ['app/ios/capacitor-cordova-ios-plugins/generated.podspec', 'changed'],
    ['scripts/lib/ios-touch-inputs.mjs', 'consumer-only'], ['scripts/lib/ios-touch-checkpoints.mjs', 'consumer-only'], ['scripts/lib/ios-swift-evidence.mjs', 'consumer-only']
  ]) f.write(name, value)
  assert.deepEqual(touchStageInputs(f.root), before)
  f.write('scripts/lib/runtime-helper.mjs', 'export const value = 2')
  changedFrom(before, touchStageInputs(f.root), 0)
})

test('共享原生上下文影响准备阶段，UI 前置共享 helper 纳入准备阶段', t => {
  const f = fixture(t), before = touchStageInputs(f.root)
  const source = fs.readFileSync(path.join(f.root, ui), 'utf8')
  f.write(ui, source.replace('private func tap(_ label: String) {', 'private func tap(_ label: String) {\n        XCTAssertTrue(1 == 1)'))
  changedFrom(before, touchStageInputs(f.root), 0)
  f.write(ui, source)
  f.write('app/ios/App/NativeTests/OwnedSimulatorTestContext.swift', 'changed context')
  changedFrom(before, touchStageInputs(f.root), 0)
})

test('阶段脚本只影响自身及下游，未识别的段落和执行选项变化不会漏检', t => {
  const f = fixture(t), source = fs.readFileSync(path.join(f.root, shell), 'utf8'), before = touchStageInputs(f.root)
  const start = source.indexOf('    if (( TOUCH_RESUME_INDEX < 3 )); then')
  const end = source.indexOf('    checkpoint_touch touch-entry', start)
  assert.ok(start > 0 && end > start)
  const stage = source.slice(start, end), changed = stage.replace('-test-timeouts-enabled NO', '-test-timeouts-enabled YES')
  assert.notEqual(changed, stage, '必须实际修改阶段命令，不能把已移除参数当作变更')
  f.write(shell, source.slice(0, start) + changed + source.slice(end))
  changedFrom(before, touchStageInputs(f.root), 3)
  f.write(shell, source + '\nunknown_shared_command\n')
  changedFrom(before, touchStageInputs(f.root), 0)
})

test('夹具 mode 与传递函数依赖分阶段，选中断言和间接导入变化不能漏检', t => {
  const f = fixture(t), source = fs.readFileSync(path.join(f.root, python), 'utf8'), before = touchStageInputs(f.root)
  f.write(python, source.replace('def add_entry_items(connection):', 'def add_entry_items(connection):\n    assert 1 == 1'))
  changedFrom(before, touchStageInputs(f.root), 3)
  f.write(python, source)
  const oldData = fs.readFileSync(path.join(f.root, 'scripts/fixtures/ios_data_management.py'), 'utf8')
  f.write('scripts/fixtures/ios_data_management.py', oldData + '\nfrom nested_helper import state\n')
  f.write('scripts/fixtures/nested_helper.py', 'from nested_second import state\n')
  f.write('scripts/fixtures/nested_second.py', 'state = 1\n')
  const first = touchStageInputs(f.root)
  f.write('scripts/fixtures/nested_second.py', 'state = 2\n')
  assert.notDeepEqual(touchStageInputs(f.root), first)
  fs.unlinkSync(path.join(f.root, 'scripts/fixtures/nested_second.py'))
  assert.throws(() => touchStageInputs(f.root), /夹具依赖缺失/)
})

test('Swift 方法发现忽略注释、raw 文本及局部函数，未知动态和外层声明不缩小范围', () => {
  const source = 'class T { /* func testFake() {} */ func testOne() { let x = #"func testText() {}"# } func helper() {} }'
  assert.deepEqual(swiftTestMethods(source), ['testOne'])
  assert.deepEqual(swiftTestMethods('class T { func testOne() { func nested() {} } }'), ['testOne'])
  assert.deepEqual(swiftTestMethods('class T { func testOne() { func testLocal() {} } }'), ['testOne'])
  assert.equal(swiftTestMethods('class T { func testOne() {} func unsupported<T>(_ value: T) {} }'), undefined)
  assert.equal(swiftTestMethods('class T { func testOne() {} func testOne() {} }'), undefined)
  assert.equal(swiftTestMethods('class T { func testOne() { NSSelectorFromString("helper") } }'), undefined)
})

test('源码快照原子发布并重验完整输入；损坏、链接及执行中变化拒绝', t => {
  const f = fixture(t), native = path.join(f.root, '.local/ios/tmp/ai-agent/native-Source')
  fs.mkdirSync(native, { recursive: true })
  const expected = inputHash(f.root), before = touchStageInputs(f.root)
  const descriptor = snapshotTouchInputs(f.root, native, expected)
  assert.deepEqual(touchStageInputs(readTouchInputs(f.root, descriptor, expected).files), before)
  assert.deepEqual(snapshotTouchInputs(f.root, native, expected), descriptor)
  f.write('scripts/lib/runtime-helper.mjs', 'changed')
  assert.throws(() => snapshotTouchInputs(f.root, native, expected), /源码变化/)
  const file = path.join(f.root, descriptor.path, 'source', ui)
  fs.appendFileSync(file, '// broken')
  assert.throws(() => readTouchInputs(f.root, descriptor, expected), /原件|输入/)
})

test('旧源码经 Git 和原始全输入严格重现，未跟踪旧字节保留在新引用而非刷新报告', t => {
  const f = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd: f.root, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture')
  git('add', 'app', 'scripts', 'config', 'package.json', '.nvmrc'); git('commit', '--no-gpg-sign', '-m', 'fixture')
  const revision = git('rev-parse', 'HEAD')
  f.write('scripts/lib/__pycache__/fixture.pyc', 'original opaque bytes')
  const expected = inputHash(f.root)
  f.mutateMethod('test15ExpensePrepareSave')
  const original = readTouchInputs(f.root, undefined, expected)
  assert.equal(original.descriptor.revision, revision)
  assert.equal(original.descriptor.kind, 'git')
  changedFrom(touchStageInputs(original.files), touchStageInputs(f.root), 3)
  f.write('scripts/lib/__pycache__/fixture.pyc', 'later bytes')
  assert.equal(readTouchInputs(f.root, original.descriptor, expected).descriptor.opaque['scripts/lib/__pycache__/fixture.pyc'], Buffer.from('original opaque bytes').toString('base64'))
  assert.throws(() => readTouchInputs(f.root, { ...original.descriptor, opaque: {} }, expected), /无法完整重现/)
  assert.throws(() => readTouchInputs(f.root, { ...original.descriptor, revision: '--unsafe' }, expected), /版本无效/)
})

test('真实阶段选择与脚本用例顺序一致，损坏选择器保守保留全输入', t => {
  const f = fixture(t), native = path.join(f.root, '.local/ios/tmp/ai-agent/native-Source')
  fs.mkdirSync(native, { recursive: true })
  const source = snapshotTouchInputs(f.root, native, inputHash(f.root))
  const files = readTouchInputs(f.root, source, source.input).files
  assert.equal(touchStageCases(files, 'touch').length, 14)
  assert.equal(touchStageCases(files, 'touch-entry').length, 8)
  f.write(shell, 'unknown shell')
  const before = touchStageInputs(f.root)
  f.write('scripts/tests/ios-new.test.mjs', 'unknown graph change')
  changedFrom(before, touchStageInputs(f.root), 0)
})

test('源码核对模块从两种导入入口加载，不依赖偶然的 ESM 初始化顺序', () => {
  for (const file of ['ios-touch-inputs.mjs', 'ios-touch-checkpoints.mjs'])
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--input-type=module', '-e', `await import('./scripts/lib/${file}')`],
      { cwd: repository, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }))
})

test('Python 模式分析拒绝名称重绑、动态作用域和未知加载，不执行被分析源码', () => {
  const analyze = source => JSON.parse(execFileSync('python3', ['-B', path.join(repository, 'scripts/lib/ios-touch-python-input.py')], {
    input: JSON.stringify({ source, modes: ['prepare'], companions: {} }), encoding: 'utf8', timeout: 5000
  })).projections[0]
  const initial = "import re, sys\nmode, container, simulator_id, receipt_file = sys.argv[1:]\n"
  assert.ok(analyze(initial + "if mode == 'prepare':\n    print('selected')\n").ast)
  for (const body of [
    "if (mode := 'other'): pass", "del mode", "from extension import *",
    "alias = re\nalias.fullmatch = lambda *args: True", "read = getattr(re, 'fullmatch')",
    "exec('raise RuntimeError()')"
  ]) assert.equal(analyze(initial + body).fallback, true, body)
})

test('批量 AST 分支分析互不修改原树，重复模式及顺序变化结果一致', () => {
  const source = "import sys\nmode, container, simulator_id, receipt_file = sys.argv[1:]\ntry:\n    if mode == 'prepare': value = 'prepare-value'\n    else: value = 'check-value'\nexcept Exception:\n    if mode == 'prepare': value = 'prepare-error'\n    else: value = 'check-error'\n"
  const analyze = modes => JSON.parse(execFileSync('python3', ['-B', path.join(repository, 'scripts/lib/ios-touch-python-input.py')], {
    input: JSON.stringify({ source, modes, companions: {} }), encoding: 'utf8', timeout: 5000
  })).projections
  const [prepare, check, repeated] = analyze(['prepare', 'check', 'prepare'])
  const reversed = analyze(['check', 'prepare'])
  assert.deepEqual(prepare, repeated)
  assert.deepEqual([check, prepare], reversed)
  assert.notEqual(prepare.ast, check.ast)
})

test('明细完整夹具输入只影响明细及下游，不扩散已完成生命周期', t => {
  const f = fixture(t), before = touchStageInputs(f.root)
  f.write('scripts/lib/ios-touch-query-context.cjs', 'module.exports = () => {}')
  changedFrom(before, touchStageInputs(f.root), 6)
})

test('完整多维准备的写连接只使该阶段及下游失效', t => {
  const f = fixture(t), before = touchStageInputs(f.root)
  const file = path.join(f.root, python), source = fs.readFileSync(file, 'utf8')
  const marker = "            with writer: snapshot = add_dimension_items(writer)"
  assert.ok(source.includes(marker))
  f.write(python, source.replace(marker, marker + '\n            assert writer.in_transaction is False'))
  changedFrom(before, touchStageInputs(f.root), 8)
})

test('完整恢复预置计数仅影响恢复阶段及下游', t => {
  const f = fixture(t), before = touchStageInputs(f.root)
  const source = fs.readFileSync(path.join(f.root, python), 'utf8')
  const marker = "    snapshot = str(uuid.UUID(source['recoverySnapshot']['id']))"
  assert.ok(source.includes(marker))
  f.write(python, source.replace(marker, marker + '\n    assert len(snapshot) == 36'))
  changedFrom(before, touchStageInputs(f.root), 10)
})

test('明细上下文只原子更新本轮清单；不同归属、未知模式和写入失败拒绝', t => {
  const require = createRequire(import.meta.url)
  const update = require('../lib/ios-touch-query-context.cjs')
  const f = fixture(t), directory = path.join(f.root, '.local/ios/tmp/ai-agent/ios-debug-Owned')
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, 'test-context.json')
  const context = { kind: 'ios-debug', schema: 1, runId: 'owned-run', simulatorId: 'owned-simulator',
    appId: 'com.mybill.offline', name: 'owned', state: 'open' }
  fs.writeFileSync(file, JSON.stringify(context), { mode: 0o600 })
  const session = { file, directory, context }
  update(session, true)
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { ...context, scenario: 'full-query-cycle' })
  update(session, false); update(session, false)
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), context)
  const unknown = { ...context, scenario: 'another' }
  fs.writeFileSync(file, JSON.stringify(unknown))
  assert.throws(() => update(session, false), /其他测试场景/)
  assert.throws(() => update(session, true), /其他测试场景/)
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), unknown)
  fs.writeFileSync(file, JSON.stringify({ ...context, runId: 'foreign' }))
  assert.throws(() => update(session, true), /归属/)
  fs.writeFileSync(file, JSON.stringify(context))
  const original = fs.readFileSync(file), rename = fs.renameSync
  fs.renameSync = () => { throw new Error('controlled context publication failure') }
  try { assert.throws(() => update(session, true), /controlled context publication failure/) }
  finally { fs.renameSync = rename }
  assert.deepEqual(fs.readFileSync(file), original)
  assert.deepEqual(fs.readdirSync(directory), ['test-context.json'])
})
