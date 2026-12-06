import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { semanticSwiftInputs, semanticSwiftEvidence } from '../lib/ios-swift-evidence.mjs'
import { swiftCaseInput } from '../lib/ios-execution-inputs.mjs'
import { roundBudgetMs } from '../lib/ios-execution-policy.mjs'

const file = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const id = name => 'DictionaryUITests/DictionaryTouchTests/' + name
const ids = ['testPlain', 'testReport'].map(id)
const old = `import XCTest
class DictionaryTouchTests: XCTestCase {
 override func setUpWithError() { if name.contains("testReport") { print("ready") } }
 func testPlain() { print("plain") }
 func testReport() { reportScope() }
 private func reportScope() { print("old scope") }
}
`
const currentText = old.replace('old scope', 'new scope')
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swift-evidence-test-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), currentText)
  fs.writeFileSync(path.join(root, 'package.json'), 'runtime-v1')
  const measure = (directory, targets) => Object.fromEntries(targets.map(target => [target, hash([
    fs.readFileSync(path.join(directory, 'package.json'), 'utf8'),
    swiftCaseInput(fs.readFileSync(path.join(directory, file), 'utf8'), target.split('/').at(-1))
  ])]))
  const git = args => args[0] === 'rev-parse' ? root : args[0] === 'log' ? 'a'.repeat(40) + '\n'
    : args[0] === 'ls-tree' ? '100644 blob ' + 'b'.repeat(40) + '\t' + file
      : args[0] === 'show' ? old : [file, 'package.json'].join('\0') + '\0'
  return { root, measure, git, current: measure(root, ids) }
}

test('普通测试名字符串不造成真实调用，原摘要按当前运行输入和旧源码重算', t => {
  const f = fixture(t)
  const aliases = semanticSwiftInputs(f.root, ids, f.current, f)
  assert.deepEqual(aliases[id('testPlain')], [hash(['runtime-v1', swiftCaseInput(old, 'testPlain')])])
  assert.equal(aliases[id('testReport')], undefined, '真实调用旧 helper 的报表必须失效')
  assert.equal(fs.readFileSync(path.join(f.root, file), 'utf8'), currentText)
  assert.notEqual(aliases[id('testPlain')][0], f.current[id('testPlain')])
})

test('运行依赖变化不能复用旧执行，当前输入先完整重现', t => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.root, 'package.json'), 'runtime-v2')
  const current = f.measure(f.root, ids)
  const aliases = semanticSwiftInputs(f.root, ids, current, f)
  assert.ok(aliases[id('testPlain')].includes(hash(['runtime-v2',swiftCaseInput(old,'testPlain')])))
  assert.ok(!aliases[id('testPlain')].includes(hash(['runtime-v1',swiftCaseInput(old,'testPlain')])))
  assert.deepEqual(semanticSwiftInputs(f.root, ids, f.current, f), {}, '过时当前输入不能建立别名')
})

test('无法重现的未跟踪输入、动态选择器和畸形源码保守失效', t => {
  const f = fixture(t)
  const measure = (root, targets) => {
    const rows = f.measure(root, targets)
    for (const key of targets) rows[key] = hash([rows[key],fs.existsSync(path.join(root,'untracked-input'))])
    return rows
  }
  fs.writeFileSync(path.join(f.root,'untracked-input'),'data')
  assert.deepEqual(semanticSwiftInputs(f.root,ids,measure(f.root,ids),{...f,measure}),{})
  for (const text of [currentText.replace('print("ready")','NSSelectorFromString("reportScope")'),currentText + '{']) {
    fs.writeFileSync(path.join(f.root,file),text)
    assert.deepEqual(semanticSwiftInputs(f.root,ids,f.measure(f.root,ids),f),{})
  }
})

test('Git 查询失败、链接、目录越界和预算耗尽不生成兼容证明', t => {
  const f = fixture(t)
  assert.deepEqual(semanticSwiftInputs(f.root,ids,f.current,{...f,git:()=>{throw Error('unavailable')}}),{})
  assert.deepEqual(semanticSwiftInputs(f.root,ids,f.current,{...f,git:args=>args[0]==='ls-tree'?'120000 blob '+ 'b'.repeat(40)+'\t'+file:f.git(args)}),{})
  assert.deepEqual(semanticSwiftInputs(f.root,ids,f.current,{...f,git:args=>args[0]==='ls-files'?'../outside\0':f.git(args)}),{})
  let clock = 0
  assert.throws(() => semanticSwiftInputs(f.root,ids,f.current,{...f,now:()=>clock+=roundBudgetMs}), {code:'IOS_EXECUTION_TIMEOUT'})
  assert.equal(fs.readFileSync(path.join(f.root,file),'utf8'),currentText)
})

test('比较期间当前输入改变时拒绝全部兼容结果', t => {
  const f = fixture(t)
  const measure = (root, targets) => {
    if (root === f.root) fs.writeFileSync(path.join(root,'package.json'),'changed-during-comparison')
    return f.measure(root,targets)
  }
  assert.deepEqual(semanticSwiftInputs(f.root,ids,f.current,{...f,measure}),{})
})

test('候选去重、范围上限和失败筛选都承接同一组兼容输入', t => {
  const f = fixture(t), git = args => args[0] === 'log' ? ['a'.repeat(40),'c'.repeat(40)].join('\n') : f.git(args)
  assert.equal(semanticSwiftInputs(f.root,ids,f.current,{...f,git})[id('testPlain')].length,1)
  const consumer = fs.readFileSync(new URL('../lib/ios-local-partials.mjs',import.meta.url),'utf8')
  assert.match(consumer,/caseInputs = equivalentCaseInputs/)
  assert.match(consumer,/current = snapshot.caseInputs/)
})


test('套件投影来自同一历史源码，相关方法不混入，返回缓存不可篡改', t => {
  const f = fixture(t), evidence = semanticSwiftEvidence(f.root, ids, f.current, f)
  assert.equal(evidence.projections.length, 1)
  const original = evidence.projections[0]
  assert.equal(original.revision, 'a'.repeat(40))
  assert.equal(original.cases[id('testPlain')], evidence.cases[id('testPlain')][0])
  assert.equal(original.cases[id('testReport')], undefined)
  assert.equal(original.swift[id('testPlain')], swiftCaseInput(old, 'testPlain'))
  assert.throws(() => { original.cases[id('testReport')] = f.current[id('testReport')] }, TypeError)
  assert.throws(() => evidence.cases[id('testPlain')].push(f.current[id('testPlain')]), TypeError)
})

test('普通字符串中的测试名不作为调用，真实插值或方法值引用仍失效', t => {
  const f = fixture(t)
  for (const body of ['let fn = reportScope; fn()', 'print("\\(reportScope())")']) {
    const before = old.replace('print("plain")', body)
    const after = before.replace('old scope', 'new scope')
    fs.writeFileSync(path.join(f.root, file), after)
    const git = args => args[0] === 'show' ? before : f.git(args)
    assert.deepEqual(semanticSwiftInputs(f.root,ids,f.measure(f.root,ids),{...f,git}),{})
  }
})


test('C/Objective-C 动态分派和函数指针不能从普通字符串错误缩小依赖', t => {
  const f = fixture(t)
  for (const call of ['dlsym(nil, "reportScope")','sel_registerName("reportScope")',
    'class_getMethodImplementation(cls, selector)','method_getImplementation(method)',
    'objc_msgSend(obj, selector)','unsafeBitCast(pointer, to: Callback.self)']) {
    const before = old.replace('print("ready")',call), after = before.replace('old scope','new scope')
    fs.writeFileSync(path.join(f.root,file),after)
    const git = args => args[0] === 'show' ? before : f.git(args)
    assert.deepEqual(semanticSwiftInputs(f.root,ids,f.measure(f.root,ids),{...f,git}),{},call)
  }
})


test('临时目录不能借用父仓库历史；归属不符时不扫描或复制旧源码', t => {
  const f = fixture(t), calls = []
  const git = args => {
    calls.push(args)
    return args[0] === 'rev-parse' ? path.dirname(f.root) : f.git(args)
  }
  assert.deepEqual(semanticSwiftInputs(f.root,ids,f.current,{...f,git}),{})
  assert.deepEqual(calls,[['rev-parse','--show-toplevel']])
})

test('完整专用夹具修复不失效局部模式，原生产者摘要及同源投影仍完整重算', t => {
  const f = fixture(t), target = id('test01CreateProduct'), fixtureFile = 'scripts/fixtures/dictionary-touch.py'
  const code = 'import XCTest\nclass DictionaryTouchTests: XCTestCase { func test01CreateProduct() { print("real") } }\n'
  const before = "import sys\nmode, container, simulator_id, receipt_file = sys.argv[1:]\nif mode == 'prepare-dimensions':\n    print('old full writer')\nelif mode == 'debug-1':\n    print('local')\n"
  const after = before.replace('old full writer', 'new full writer')
  fs.writeFileSync(path.join(f.root, file), code)
  fs.mkdirSync(path.join(f.root, 'scripts/fixtures'), { recursive: true })
  fs.writeFileSync(path.join(f.root, fixtureFile), after)
  const measure = (directory, targets) => Object.fromEntries(targets.map(id => [id, hash([
    fs.readFileSync(path.join(directory, file), 'utf8'), fs.readFileSync(path.join(directory, fixtureFile), 'utf8')
  ])]))
  const git = args => args[0] === 'show' ? args[1].endsWith(':'+fixtureFile) ? before : code
    : args[0] === 'ls-tree' ? '100644 blob '+ 'b'.repeat(40)+'\t'+args.at(-1)
      : args[0] === 'ls-files' ? [file, fixtureFile, 'package.json'].join('\0')+'\0' : f.git(args)
  const options = { git, measure }, current = measure(f.root, [target])
  const result = semanticSwiftEvidence(f.root, [target], current, options)
  assert.deepEqual(result.cases[target], [hash([code, before])])
  assert.equal(result.projections[0].cases[target], result.cases[target][0])
  assert.equal(fs.readFileSync(path.join(f.root, fixtureFile), 'utf8'), after)
  fs.writeFileSync(path.join(f.root, fixtureFile), after.replace("print('local')", "print('changed local')"))
  assert.deepEqual(semanticSwiftInputs(f.root,[target],measure(f.root,[target]),options), {}, '实际局部准备变化必须失效')
  fs.writeFileSync(path.join(f.root, fixtureFile), after + "\nexec('unknown')\n")
  assert.deepEqual(semanticSwiftInputs(f.root,[target],measure(f.root,[target]),options), {}, '动态语法不能证明无关')
})

function memoOptions(f, extra = {}) {
  return { ...f, memo: {}, ...extra, git: args =>
    args[0] === 'rev-parse' && args[1] === 'HEAD' ? 'c'.repeat(40)
      : args[0] === 'ls-files' && args[1] === '--stage' ? 'stable-index'
        : f.git(args) }
}

test('按请求比较并累积独立来源，不把单目标扩成全文件或覆盖既有投影', t => {
  const f = fixture(t), calls = [], memo = memoOptions(f, { measure: (root, targets) => {
    calls.push([...targets]); return f.measure(root, targets)
  } })
  const first = semanticSwiftEvidence(f.root, [ids[0]], f.current, memo)
  assert.ok(first.cases[ids[0]]?.length)
  assert.ok(calls.every(targets => targets.length === 1 && targets[0] === ids[0]))
  const count = calls.length
  assert.equal(semanticSwiftEvidence(f.root, [ids[0]], f.current, memo), first)
  assert.equal(calls.length, count, '同输入的来源关系命中缓存，不再次执行分析')
  const changed = semanticSwiftEvidence(f.root, [ids[1]], f.current, memo)
  assert.equal(changed.cases[ids[1]], undefined, '真实调用已变 helper 的目标不能借用其他成功')
  assert.deepEqual(changed.cases[ids[0]], first.cases[ids[0]])
  assert.ok(changed.projections.every(row => !row.cases[ids[1]]))
  assert.ok(Object.isFrozen(first.cases[ids[0]]))
})

test('独立比较只按同一历史修订合并；预算失败不污染已核验关系或遮蔽未比较目标', t => {
  const f = fixture(t), other = id('testOther'), before = old.replace(' func testPlain()', ' func testOther() { print("other") }\n func testPlain()')
  const after = currentText.replace(' func testPlain()', ' func testOther() { print("other") }\n func testPlain()')
  fs.writeFileSync(path.join(f.root, file), after)
  const git = args => args[0] === 'show' ? before : f.git(args)
  const options = memoOptions({ ...f, git }), targets = [ids[0], other], current = f.measure(f.root, targets)
  const first = semanticSwiftEvidence(f.root, [ids[0]], current, options)
  assert.ok(first.cases[ids[0]]?.length)
  let clock = 0
  assert.throws(() => semanticSwiftEvidence(f.root, [other], current,
    { ...options, now: () => clock += roundBudgetMs }), { code: 'IOS_EXECUTION_TIMEOUT' })
  assert.deepEqual(semanticSwiftEvidence(f.root, [ids[0]], current, options).cases[ids[0]], first.cases[ids[0]])
  const combined = semanticSwiftEvidence(f.root, targets, current, options)
  const projection = combined.projections.find(row => targets.every(target => row.cases[target]))
  assert.ok(projection, '不同调用的同一修订可完整承接套件，不能混合修订')
  assert.equal(first.cases[other], undefined, '累积不得改写已返回的原来源')
  const original = combined.cases[ids[0]]
  fs.writeFileSync(path.join(f.root, 'package.json'), 'runtime-v2')
  const updated = f.measure(f.root, targets), result = semanticSwiftEvidence(f.root, targets, updated, options)
  assert.ok(result.cases[ids[0]]?.length)
  assert.ok(result.cases[ids[0]].every(value => !original.includes(value)), '运行输入改变不能复用旧缓存')
  assert.deepEqual(semanticSwiftEvidence(f.root, targets, current, options), { cases: {}, projections: [] }, '过时调用输入拒绝')
})

test('source comparison shares round time instead of silently discarding valid results after ten seconds', t => {
  const f = fixture(t)
  let clock = 0
  const aliases = semanticSwiftInputs(f.root, ids, f.current, { ...f, now: () => clock += 10001 })
  assert.ok(aliases[ids[0]]?.length)
  assert.ok(clock > 10000 && clock < roundBudgetMs)
  assert.throws(() => semanticSwiftInputs(f.root, ids, f.current,
    { ...f, env: { MYBILL_EXECUTION_DEADLINE: '1' } }), { code: 'IOS_EXECUTION_TIMEOUT' })
})

test('独立来源不能把不同历史修订拼成完整套件投影', t => {
  const f = fixture(t), other = id('testOther')
  const before = old.replace(' func testPlain()', ' func testOther() { print("other") }\n func testPlain()')
  fs.writeFileSync(path.join(f.root, file), currentText.replace(' func testPlain()', ' func testOther() { print("other") }\n func testPlain()'))
  let revision = 'a'.repeat(40)
  const git = args => args[0] === 'log' ? revision + '\n' : args[0] === 'show' ? before : f.git(args)
  const options = memoOptions({ ...f, git }), targets = [ids[0], other], current = f.measure(f.root, targets)
  const first = semanticSwiftEvidence(f.root, [ids[0]], current, options)
  assert.ok(first.cases[ids[0]]?.length)
  revision = 'd'.repeat(40)
  const second = semanticSwiftEvidence(f.root, [other], current, options)
  assert.ok(second.cases[other]?.length)
  assert.equal(second.projections.length, 2)
  assert.ok(second.projections.every(row => !targets.every(target => row.cases[target])))
})
