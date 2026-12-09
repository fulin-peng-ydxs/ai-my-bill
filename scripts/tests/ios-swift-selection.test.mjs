import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { swiftSelectionInput, swiftRoutingInput, swiftMethodRemainder } from '../lib/ios-swift-selection.mjs'
import { swiftCaseInput } from '../lib/ios-execution-inputs.mjs'
import { relevantChange } from '../lib/ios-measurement-scope.mjs'
import { registry, selectSuites, remoteSuite } from '../lib/ios-ci-plan.mjs'

const file = 'app/ios/App/UITests/DictionaryTouchTests.swift'

test('Swift 选测分隔：新增无关方法不扩散，类内容和真实依赖仍命中，执行摘要不改编码', () => {
  const before = `class T {
    let title = "A B"
    func test04CreateUnit() { print("unit") }
    func test02RenameProduct() { print("rename") }
  }`
  const after = before.replace('    func test02RenameProduct()',
    '    private func helper() { print("helper") }\n\n    func test02RenameProduct()')
  assert.equal(swiftRoutingInput(before, 'test04CreateUnit'), swiftRoutingInput(after, 'test04CreateUnit'))
  assert.notEqual(swiftSelectionInput(before, 'test04CreateUnit'), swiftSelectionInput(after, 'test04CreateUnit'),
    '选测不得重写原执行编码或赋予旧报告新摘要')
  for (const changed of [after.replace('"A B"', '"AB"'),
    after.replace('print("unit")', 'helper()'), after + '\nunknown {',
    after.replace('}\n\n    func test02RenameProduct', '} func test02RenameProduct')])
    assert.notEqual(swiftRoutingInput(after, 'test04CreateUnit'), swiftRoutingInput(changed, 'test04CreateUnit'))
  const changes = new Map([[file, { before, after }]])
  assert.equal(relevantChange({ kind: 'ui', case: 'DictionaryUITests/DictionaryTouchTests/test04CreateUnit' }, file, changes), false)
})

test('原生异步输入：无关 async 方法不扩散，真实 helper、前后置和未知声明保留', () => {
  const original = fs.readFileSync(new URL('../../app/ios/App/NativeTests/NativeSqliteTests.swift', import.meta.url), 'utf8')
  const name = 'testIosStatusBarTheme', before = swiftSelectionInput(original, name)
  const unrelated = original.replace('func testOfflineCoreReports() async throws {',
    'func testOfflineCoreReports() async throws {\n        print("unrelated report assertion")')
  assert.notEqual(original, unrelated)
  assert.equal(swiftSelectionInput(unrelated, name), before)
  for (const target of ['func testIosStatusBarTheme() async throws {',
    'private func readyWebView() async throws -> WKWebView {', 'override func setUpWithError() throws {']) {
    const changed = original.replace(target, target + '\n        print("changed dependency")')
    assert.notEqual(changed, original)
    assert.notEqual(swiftSelectionInput(changed, name), before, target)
  }
  const typed = 'class T { func testA() async throws(MyError) { helper() }; func helper() async { print("a") }; func testB() async throws { print("b") } }'
  assert.equal(swiftSelectionInput(typed, 'testA'), swiftSelectionInput(typed.replace('print("b")', 'print("c")'), 'testA'))
  assert.notEqual(swiftSelectionInput(typed, 'testA'), swiftSelectionInput(typed.replace('print("a")', 'print("c")'), 'testA'))
  assert.notEqual(swiftSelectionInput(typed + '\nfunc unsupported<T>() {}', 'testA'), swiftSelectionInput(typed, 'testA'))
})

test('外观测试有限例外：仅既有 async 方法可排除，其他方法、共享代码与未知格式保留', () => {
  const source = 'class Tests {\nfunc testIosStatusBarTheme() async throws { let value="}"; if true { print(value) } }\nfunc testOther() { print("same") }\n}'
  const prior = swiftMethodRemainder(source, 'testIosStatusBarTheme')
  assert.equal(prior, swiftMethodRemainder(source.replace('let value="}"', 'let value="new"'), 'testIosStatusBarTheme'))
  assert.notEqual(prior, swiftMethodRemainder(source.replace('print("same")', 'print("new")'), 'testIosStatusBarTheme'))
  assert.equal(swiftMethodRemainder(source, 'missing'), undefined)
  assert.equal(swiftMethodRemainder(source + '\nfunc testIosStatusBarTheme() {}', 'testIosStatusBarTheme'), undefined)
  assert.equal(swiftMethodRemainder(source.slice(0, source.indexOf('if true')), 'testIosStatusBarTheme'), undefined)
})
const fixture = setup => `import XCTest
final class Example: XCTestCase {
  override func setUpWithError() throws { ${setup} }
  private func helper() { print("before") }
  func testIndependent() { print("independent") }
  func testDirect() { helper() }
}
`
const changedHelper = source => source.replace('print("before")', 'print("after")')
const affected = (source, name = 'testIndependent') =>
  swiftSelectionInput(source, name) !== swiftSelectionInput(changedHelper(source), name)

test('Swift 选测：普通字符串、嵌套注释和用例名条件不会建立方法依赖', () => {
  for (const setup of [
    'if name.contains("helper") { print("helper") }',
    '/* helper /* helper() */ helper */ print("ok")',
    'print("helper \\"quoted\\" text")',
    'print(#"helper \\(helper())"#)',
    'print("""\nhelper()\n""")',
    '// helper()\nprint("ok")'
  ]) {
    const source = fixture(setup)
    assert.equal(affected(source), false, setup)
    assert.equal(affected(source, 'testDirect'), true, '真实调用仍受保护')
  }
  const source = fixture('print("helper")')
  assert.notEqual(swiftSelectionInput(source, 'testIndependent'),
    swiftSelectionInput(source.replace('print("helper")', 'print("new text")'), 'testIndependent'),
    '共享前置自身的文本变化仍改变选测输入')
})

test('Swift 选测：直接/传递调用、方法值、选择器及字符串插值保留真实依赖', () => {
  for (const setup of [
    'helper()',
    'let action = helper; action()',
    'let action = self.helper; action()',
    'print("value \\(helper())")',
    'print(#"value \\#(helper())"#)',
    'print("""\nvalue \\(helper())\n""")',
    'print("outer \\(String(describing: "inner \\(helper())"))")',
    'let action = #selector(helper)',
    'bridge()'
  ]) {
    const source = fixture(setup).replace('  private func helper()', '  private func bridge() { helper() }\n  private func helper()')
    assert.equal(affected(source), true, setup)
  }
})

test('Swift 选测：动态选择器、未知声明、未闭合输入和超预算保守保留', () => {
  for (const source of [
    fixture('let action = NSSelectorFromString("helper")'),
    fixture('let action: Selector = "helper"'),
    fixture('self.perform("helper")'),
    fixture('self.perform(action)'),
    fixture('#unknownMacro("helper")'),
    fixture('let pattern = /helper/'),
    fixture('let pattern = try /other/'),
    fixture('let pattern = #/other/#'),
    fixture('print("unterminated)'),
    fixture('/* unterminated'),
    fixture('print("value \\(helper()")'),
    fixture('let values = [1, 2'),
    fixture('print("ok")').slice(0, -2),
    fixture('print("ok")').replace('private func helper()', 'private func helper<T>()'),
    fixture('print("ok")') + ' '.repeat(1024 * 1024)
  ]) assert.equal(affected(source), true, source.slice(0, 200))
  assert.equal(affected(fixture('print("ok")'), 'missingMethod'), true)
  assert.equal(affected(fixture('let ratio = 10 / 2')), false, '明确的普通除法不会误拦')
})

test('Swift 选测：类级真实初始化保留依赖，普通字符串不扩散叶子修改', () => {
  for (const [initializer, expected] of [['helper()', true], ['"helper"', false]]) {
    const source = fixture('print("ok")').replace('  override func', '  let initialized = ' + initializer + '\n  override func')
    assert.equal(affected(source), expected)
  }
  const source = fixture('print("ok")').replace('func testIndependent()', 'func testIndependent(value: Void = helper())')
  assert.equal(affected(source), true, '默认参数中的真实调用也是方法依赖')
})

test('真实报表前置叶子只命中多维报表，不扩散到其他 UI 专项', () => {
  const root = new URL('../../', import.meta.url).pathname
  const before = fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  const after = before.replace('func test00PrepareDimensionReport() throws {',
    'func test00PrepareDimensionReport() throws {\n        print("changed dimension preparation")')
  assert.notEqual(before, after)
  const changes = new Map([[file, { before, after }]])
  const suites = selectSuites(registry(root), 'change', [file], { execution: 'local', changes, root })
  assert.deepEqual(suites.filter(suite => !remoteSuite(suite)).map(suite => suite.name), ['ui-report-dimensions'])
  assert.ok(!suites.some(suite => suite.name === 'native-build'), '仅测试 Swift 不重复生产 SDK 编译，运行 UI 专项时编译实际 runner')
  assert.ok(!suites.some(suite => suite.name === 'app-engineering'))
  assert.equal(relevantChange({ kind: 'ui', case: 'DictionaryUITests/DictionaryTouchTests/testMissing' }, file, changes, root), true)
})

test('选测修正不改写执行摘要：普通文本的历史保守依赖继续保留', () => {
  const source = fixture('if name.contains("helper") { print("ok") }')
  assert.equal(affected(source), false)
  assert.notEqual(swiftCaseInput(source, 'testIndependent'), swiftCaseInput(changedHelper(source), 'testIndependent'),
    '原执行摘要仍绑定其原有依赖；不能通过选测修正重签历史结果')
})

test('共享就绪路由只命中实际调用业务和前置参考组，不扩散其他 UI 专项', () => {
  const root = new URL('../../', import.meta.url).pathname
  // 路由契约使用明确的调用夹具；App 具体键盘收尾及触摸契约随 UI 源码一起交付。
  let before = fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  for (const name of ['test00DebugKeyboardReady', 'test51IosKeyboardNavigation']) {
    const signature = 'func ' + name + '() {'
    assert.equal(before.split(signature).length, 2)
    before = before.replace(signature, signature + '\n        policyReadinessFixture()')
  }
  const closing = before.lastIndexOf('}')
  assert.ok(closing > 0)
  before = before.slice(0, closing) + '\n    private func policyReadinessFixture() { print("policy-readiness-initial") }\n' + before.slice(closing)
  const after = before.replace('policy-readiness-initial', 'policy-readiness-changed')
  assert.notEqual(before, after)
  const changes = new Map([[file, { before, after }]])
  const suites = selectSuites(registry(root), 'change', [file], { execution: 'local', changes, root })
  assert.deepEqual(suites.filter(suite => !remoteSuite(suite)).map(suite => suite.name), ['ui-dictionary-2', 'ui-ios-interaction'])
  assert.ok(!suites.some(suite => suite.name === 'native-build'))
  assert.ok(!suites.some(suite => suite.name === 'app-engineering'))
  assert.notEqual(swiftSelectionInput(before, 'test51IosKeyboardNavigation'), swiftSelectionInput(after, 'test51IosKeyboardNavigation'))
  assert.notEqual(swiftSelectionInput(before, 'test00DebugKeyboardReady'), swiftSelectionInput(after, 'test00DebugKeyboardReady'))
  const onlyPreparation = before.replace('func test00DebugKeyboardReady() {', 'func test00DebugKeyboardReady() { print("readiness changed")')
  const selected = selectSuites(registry(root), 'change', [file], {
    execution: 'local', changes: new Map([[file, { before, after: onlyPreparation }]]), root
  })
  assert.deepEqual(selected.filter(suite => !remoteSuite(suite)).map(suite => suite.name), ['ui-dictionary-2'])
  const unknown = selectSuites(registry(root), 'change', [file], {
    execution: 'local', changes: new Map([[file, { before, after: onlyPreparation + '\ninvalid {' }]]), root
  })
  assert.ok(unknown.some(suite => suite.name === 'ui-reports'), '无法解析时不能缩小业务范围')
  assert.ok(unknown.some(suite => suite.name === 'ui-dictionary-2'), '前置仍须实际验证')
  const missing = registry(root)
  delete missing.suites['ui-dictionary-2']
  assert.throws(() => selectSuites(missing, 'change', [file], {
    execution: 'local', changes: new Map([[file, { before, after: onlyPreparation }]]), root
  }), '缺少真实执行入口不能豁免键盘前置')
})

test('安全输入的局部回读闭包只命中数据管理，不扩散字典或其他页面', () => {
  const root = new URL('../../', import.meta.url).pathname
  const before = fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  const after = before.replace('安全输入回读超出原窗口', '安全输入回读已超出原窗口')
  const withoutReadback = before.replace(/^        let expectLength = \{ \(expected: Int\) in\n[\s\S]*?^        \}\n/m, '')
    .replace(/^        expectLength\([^\n]*\)\n/gm, '')
  const changedExternalRestore = before.replace('func test50DataExternalRestore() {',
    'func test50DataExternalRestore() {\n        print("changed external restore readiness")')
  assert.notEqual(before, after)
  assert.notEqual(withoutReadback, before)
  assert.notEqual(before, changedExternalRestore)
  for (const pair of [{ before: withoutReadback, after: before }, { before, after }, { before, after: changedExternalRestore }]) {
    const changes = new Map([[file, pair]])
    const suites = selectSuites(registry(root), 'change', [file], { execution: 'local', changes, root })
    assert.deepEqual(suites.filter(suite => !remoteSuite(suite)).map(suite => suite.name), ['ui-data-management'])
    assert.equal(swiftSelectionInput(pair.before, 'test44DataCsv'), swiftSelectionInput(pair.after, 'test44DataCsv'))
    if (pair.after === changedExternalRestore)
      for (const name of ['test46DataWrongPassword', 'test47DataRestorePreviewCancel', 'test48DataRestoreConfirm'])
        assert.equal(swiftSelectionInput(pair.before, name), swiftSelectionInput(pair.after, name))
    assert.ok(!suites.some(suite => suite.name === 'native-build'))
  }
})
