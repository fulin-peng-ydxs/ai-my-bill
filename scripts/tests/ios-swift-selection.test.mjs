import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { swiftSelectionInput } from '../lib/ios-swift-selection.mjs'
import { swiftCaseInput } from '../lib/ios-execution-inputs.mjs'
import { relevantChange } from '../lib/ios-measurement-scope.mjs'
import { registry, selectSuites, remoteSuite } from '../lib/ios-ci-plan.mjs'

const file = 'app/ios/App/UITests/DictionaryTouchTests.swift'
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
    fixture('print("ok")').replace('private func helper()', 'private func helper() async'),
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
  assert.ok(suites.some(suite => suite.name === 'native-build'), '工程编译没有被选测细分豁免')
  assert.ok(suites.some(suite => suite.name === 'app-engineering'))
  assert.equal(relevantChange({ kind: 'ui', case: 'DictionaryUITests/DictionaryTouchTests/testMissing' }, file, changes, root), true)
})

test('选测修正不改写执行摘要：普通文本的历史保守依赖继续保留', () => {
  const source = fixture('if name.contains("helper") { print("ok") }')
  assert.equal(affected(source), false)
  assert.notEqual(swiftCaseInput(source, 'testIndependent'), swiftCaseInput(changedHelper(source), 'testIndependent'),
    '原执行摘要仍绑定其原有依赖；不能通过选测修正重签历史结果')
})

test('真实横竖屏用例中的局部键盘闭包不扩散其他 UI 专项', () => {
  const root = new URL('../../', import.meta.url).pathname
  const before = fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  const after = before.replace('键盘缺少屏内的完成按钮', '键盘完成按钮尚未位于屏内')
  assert.notEqual(before, after)
  const changes = new Map([[file, { before, after }]])
  const suites = selectSuites(registry(root), 'change', [file], { execution: 'local', changes, root })
  assert.deepEqual(suites.filter(suite => !remoteSuite(suite)).map(suite => suite.name), ['ui-ios-interaction'])
  assert.ok(suites.some(suite => suite.name === 'native-build'))
  assert.ok(suites.some(suite => suite.name === 'app-engineering'))
  assert.notEqual(swiftSelectionInput(before, 'test51IosKeyboardNavigation'), swiftSelectionInput(after, 'test51IosKeyboardNavigation'))
  assert.equal(swiftSelectionInput(before, 'test00DebugKeyboardReady'), swiftSelectionInput(after, 'test00DebugKeyboardReady'))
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
    assert.ok(suites.some(suite => suite.name === 'native-build'))
  }
})
