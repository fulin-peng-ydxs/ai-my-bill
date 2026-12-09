import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { createExecutionDeadline, classifyFailure, executionTimeout, latencyWarning, timeoutSummary } from '../lib/ios-execution-policy.mjs'
import { captureReadiness, writeReadiness, verifyReadiness, assertReadinessManifest } from '../lib/ios-push-readiness.mjs'
import { requiredModePhases } from '../lib/ios-test-reports.mjs'
import { scriptTestFiles } from '../lib/ios-checks.mjs'
import { executionMatrix, registry } from '../lib/ios-ci-plan.mjs'

const root = path.resolve(import.meta.dirname, '../..')
test('agent owns task duration; ordinary commands ignore retired global clocks', () => {
  let mono = 100, wall = 1000
  const clock = { now: () => mono, wallNow: () => wall,
    env: { KEEP: 'yes', MYBILL_EXECUTION_DEADLINE: '1', MYBILL_EXECUTION_STOP_AT: 'bad' } }
  const parent = createExecutionDeadline(undefined, clock)
  mono += 24 * 3600000
  assert.equal(parent.remaining(), Infinity)
  assert.equal(parent.snapshot().budgetMs, null)
  assert.deepEqual(parent.env, {KEEP: 'yes'})
  const warnings = [latencyWarning('save', 501, 500), latencyWarning('save', 500, 500)].filter(Boolean)
  assert.deepEqual(warnings, [{ category:'business-timeout',label:'save',elapsedMs:501,limitMs:500 }])
  assert.throws(() => latencyWarning('invalid', NaN, 1))
})

test('functional, performance, execution, cancellation and cleanup remain distinguishable', () => {
  for (const [code, category] of [['IOS_FUNCTIONAL_FAILED','functional'], ['IOS_PERFORMANCE_FAILED','performance'],
    ['IOS_CANCELLED','cancelled'], ['IOS_SYSTEM_DEADLINE','system-deadline']]) {
    assert.equal(classifyFailure(Object.assign(new Error('original'), { code })).category, category)
  }
  const combined = classifyFailure(new AggregateError([executionTimeout(), Object.assign(new Error('cleanup'), { code: 'IOS_PROCESS_CLEANUP_FAILED' })]))
  assert.equal(combined.category, 'execution-timeout')
  assert.equal(combined.secondary[0].category, 'cleanup')
})

function fixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-readiness-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  fs.mkdirSync(path.join(directory, 'evidence'))
  fs.writeFileSync(path.join(directory, 'evidence/state.json'), '{"status":"passed"}')
  const file = path.join(directory, 'ready.json'), identity = { head: 'h', base: 'b' }
  const keys = generateKeyPairSync('ed25519')
  let deepCalls = 0
  const prepared = captureReadiness(directory, () => {
    deepCalls++
    fs.readdirSync(path.join(directory, 'evidence'))
    fs.existsSync(path.join(directory, 'evidence/new-failure.json'))
    fs.lstatSync(path.join(directory, 'evidence/state.json'))
    fs.realpathSync(path.join(directory, 'evidence'))
    fs.readFileSync(path.join(directory, 'evidence/state.json'), 'utf8')
    const fd = fs.openSync(path.join(directory, 'evidence/state.json'), 'r')
    fs.closeSync(fd)
    return 'passed'
  })
  writeReadiness(file, identity, prepared.manifest, keys.privateKey)
  const quick = value => verifyReadiness(directory, file, value ?? identity, keys.publicKey)
  return { directory, file, quick, deepCalls }
}
test('push quick check reuses exact successful inputs without rerunning deep verification', t => {
  const p = fixture(t)
  p.quick(); p.quick()
  assert.equal(p.deepCalls, 1)
  assert.throws(() => p.quick({ head: 'different', base: 'b' }), /失效/)
  assert.throws(() => p.quick({ head: 'h', base: 'different' }), /失效/)
})
test('new failure, cancellation, unfinished attempt, deletion and tampering invalidate quick readiness', t => {
  const p = fixture(t)
  const input = path.join(p.directory, 'evidence/state.json')
  for (const status of ['failed', 'cancelled', 'running']) {
    fs.writeFileSync(input, JSON.stringify({ status }))
    assert.throws(() => p.quick(), /变化/)
  }
  fs.writeFileSync(input, '{"status":"passed"}')
  p.quick()
  const file = path.join(p.directory, 'evidence/new-failure.json')
  fs.writeFileSync(file, '{}'); assert.throws(() => p.quick(), /变化|新增/)
  fs.unlinkSync(file); p.quick()
  fs.unlinkSync(input); assert.throws(() => p.quick(), /丢失|缺失|变化/)
  const cert = JSON.parse(fs.readFileSync(p.file)); cert.payload.manifest = []
  fs.writeFileSync(p.file, JSON.stringify(cert)); assert.throws(() => p.quick(), /失效/)
})
test('mid-verification changes are refused, originals restored even after failure', t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-readiness-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'state.json'); fs.writeFileSync(file, '{}')
  const read = fs.readFileSync
  assert.throws(() => captureReadiness(directory, () => {
    fs.readFileSync(file); fs.writeFileSync(file, '{"failed":true}')
  }), /变化/)
  assert.equal(fs.readFileSync, read)
})
test('Linux common and macOS SDK have distinct required actual phases; no program-owned task clock', () => {
  const common = requiredModePhases('common').map(([, key]) => key)
  const sdk = requiredModePhases('ios-build').map(([, key]) => key)
  assert.ok(common.includes('check/app-tests') && common.includes('check/script-tests'))
  assert.ok(sdk.includes('check/script-tests-macos') && sdk.includes('native-build/App/Release'))
  assert.ok(!sdk.includes('check/app-tests') && !sdk.includes('check/script-tests'))
  assert.deepEqual(executionMatrix({ suites: [{runner:'linux'}, {runner:'macos'}, {runner:'linux',kind:'audit'}] }).include,
    [{group:'linux',runner:'ubuntu-latest'},{group:'macos',runner:'xcode-27'},{group:'audit',runner:'ubuntu-latest'}])
  const all = scriptTestFiles(root), selected = scriptTestFiles(root, 'macos')
  assert.ok(selected.length > 0 && selected.length < all.length)
})

test('unknown tool files remain dual-platform; reviewed protocol metadata and required host coverage stay distinct', t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ios-platform-scope-')))
  t.after(() => fs.rmSync(directory,{recursive:true,force:true}))
  fs.mkdirSync(path.join(directory,'scripts/tests'),{recursive:true});fs.mkdirSync(path.join(directory,'config'))
  const write = (name, value) => fs.writeFileSync(path.join(directory,name),value)
  for (const name of ['common','native','new']) write('scripts/tests/ios-'+name+'.test.mjs','export const value=1')
  write('config/ios-ci.json',JSON.stringify({macosScriptFiles:['scripts/tests/ios-native.test.mjs'],commonOnlyScriptFiles:['scripts/tests/ios-common.test.mjs']}))
  assert.deepEqual(scriptTestFiles(directory,'macos'),['scripts/tests/ios-native.test.mjs','scripts/tests/ios-new.test.mjs'])
  // Metadata does not make a reviewed protocol test a real host/API test.
  write('scripts/tests/ios-common.test.mjs','export const receipt = { platform: process'+'.platform }')
  assert.deepEqual(scriptTestFiles(directory,'macos'),['scripts/tests/ios-native.test.mjs','scripts/tests/ios-new.test.mjs'])
  assert.deepEqual(scriptTestFiles(directory,'macos',['scripts/tests/ios-common.test.mjs']),
    ['scripts/tests/ios-common.test.mjs','scripts/tests/ios-native.test.mjs','scripts/tests/ios-new.test.mjs'])
  write('config/ios-ci.json',JSON.stringify({macosScriptFiles:['scripts/tests/ios-native.test.mjs'],
    commonOnlyScriptFiles:['scripts/tests/ios-native.test.mjs']}))
  assert.throws(() => scriptTestFiles(directory,'macos'),/登记无效/,'同一文件不能覆盖宿主下限并同时声明公共专属')

})

test('explicit cleanup/system deadlines remain bounded and clock rollback cannot extend them', () => {
  let time = 0, wall = 1000
  const d = createExecutionDeadline(10000, { env:{}, now:()=>time, wallNow:()=>wall })
  time = 9999; wall -= 5000
  assert.equal(d.cleanupRemaining(),1)
  time = 10000
  assert.throws(() => d.remaining(), {code:'IOS_EXECUTION_TIMEOUT'})
  assert.throws(() => d.cleanupRemaining(), {code:'IOS_EXECUTION_TIMEOUT'})
})

test('quick readiness preserves ownership, permissions and link checks in addition to content', t => {
  const p=fixture(t), input=path.join(p.directory,'evidence/state.json')
  const mode=fs.lstatSync(input).mode & 0o777
  fs.chmodSync(input,mode ^ 0o100)
  assert.throws(()=>p.quick(),/归属或路径变化/)
  fs.chmodSync(input,mode);p.quick()
  const original=path.join(p.directory,'original.json')
  fs.renameSync(input,original);fs.symlinkSync(original,input)
  assert.throws(()=>p.quick(),/归属或路径|链接/)
})

test('missing inputs observed through throwing filesystem APIs also invalidate readiness when created', t => {
  const p=fixture(t), missing=path.join(p.directory,'late.json')
  const captured=captureReadiness(p.directory,()=>{
    assert.throws(()=>fs.lstatSync(missing),{code:'ENOENT'})
    assert.throws(()=>fs.readFileSync(missing),{code:'ENOENT'})
  })
  fs.writeFileSync(missing,'{}')
  // The fresh directory has to be accounted for without relying on an earlier existsSync call.
  const keys=generateKeyPairSync('ed25519'), file=path.join(p.directory,'late-ready.json')
  writeReadiness(file,{head:'h'},captured.manifest,keys.privateKey)
  assert.throws(()=>verifyReadiness(p.directory,file,{head:'h'},keys.publicKey),/新增|丢失/)
})

test('quick readiness expires with the actual published note rather than renewing an old note window', t => {
  const p=fixture(t),keys=generateKeyPairSync('ed25519'),now=Date.now(),file=path.join(p.directory,'short-ready.json')
  const data=captureReadiness(p.directory,()=>fs.readFileSync(path.join(p.directory,'evidence/state.json')))
  writeReadiness(file,{head:'same'},data.manifest,keys.privateKey,{validUntil:now+2000})
  t.mock.method(Date,'now',()=>now+3000)
  assert.throws(()=>verifyReadiness(p.directory,file,{head:'same'},keys.publicKey),/失效/)
})

test('legacy baseline may require full tool checks on Mac; the new Mac subset cannot run as Linux', () => {
  const current=registry(root),legacy=structuredClone(current)
  legacy.suites['scripts-macos'].check='script-tests'
  assert.doesNotThrow(()=>registry(root,legacy))
  const invalid=structuredClone(current);invalid.suites['scripts-macos'].runner='linux'
  assert.throws(()=>registry(root,invalid),/套件定义无效/)
  const lightweight=structuredClone(current)
  lightweight.suites['scripts-macos'].check='document-contracts'
  lightweight.suites['scripts-macos'].runner='linux'
  delete lightweight.supersedes['native-build'] // Isolate the fixed-profile floor from the separate replacement guard.
  assert.throws(()=>registry(root,lightweight),/script-macos/,'文档检查不能冒充 macOS 工具门禁')
  const missingLinux=structuredClone(current)
  missingLinux.profiles.scripts=missingLinux.profiles.scripts.map(name=>name==='scripts'?'documents':name)
  assert.throws(()=>registry(root,missingLinux),/script-linux/,'文档检查不能冒充 Linux 全量工具门禁')
})

test('readiness binds consumed bytes even if the file changes before the read returns', t => {
  const p=fixture(t),file=path.join(p.directory,'evidence/state.json'),read=fs.readFileSync
  let changed=false
  t.mock.method(fs,'readFileSync',function(input,...args){
    const bytes=read.call(fs,input,...args)
    if(input===file && !changed){changed=true;fs.writeFileSync(file,'{"status":"failed"}')}
    return bytes
  })
  assert.throws(()=>captureReadiness(p.directory,()=>fs.readFileSync(file,'utf8')),/变化/)
})

test('readiness exclusion remains bounded after many maintenance publications', t => {
  const p = fixture(t), file = path.join(p.directory, 'evidence/state.json')
  const iterator = Set.prototype[Symbol.iterator]
  const guard = t.mock.method(Set.prototype, Symbol.iterator, function () {
    if (this.size >= 1024) throw new Error('Path exclusion must not scan accumulated temporary writes')
    return iterator.call(this)
  })
  let prepared
  try {
    prepared = captureReadiness(p.directory, () => {
      for (let i = 0; i < 1024; i++) {
        const temporary = path.join(p.directory, 'publication-' + i)
        fs.writeFileSync(temporary, '{}')
        fs.unlinkSync(temporary)
      }
      const generated = path.join(p.directory, 'generated')
      fs.mkdirSync(generated)
      fs.writeFileSync(path.join(generated, 'result.json'), '{}')
      fs.readFileSync(path.join(generated, 'result.json'))
      fs.readFileSync(file)
      fs.existsSync(path.join(p.directory, 'evidence/new-failure.json'))
    })
  } finally { guard.mock.restore() }
  assert.ok(prepared.manifest.some(row => row.kind === 'file' && row.file === 'evidence/state.json'))
  assert.ok(prepared.manifest.some(row => row.kind === 'exists' && row.file === 'evidence/new-failure.json'))
  assert.ok(!prepared.manifest.some(row => row.file.startsWith('publication-') || row.file.startsWith('generated')))
})

test('business timeout warnings are aggregated once; no failure is relabelled as a pass', () => {
  const warning=latencyWarning('coldStart',6000,5000)
  assert.deepEqual(timeoutSummary([{timeoutWarnings:[warning]}, {timings:[{timeoutWarnings:[warning]}]}]),[warning])
  assert.deepEqual(timeoutSummary([{}]),[])
  assert.equal(classifyFailure(Object.assign(new Error('wrong data'),{code:'IOS_FUNCTIONAL_FAILED'})).category,'functional')
})

test('readiness ignores unrelated diagnostic membership, but watches new registered producers', t => {
  const p=fixture(t), directory=path.join(p.directory,'.local/ios/tmp/ai-agent')
  fs.mkdirSync(directory,{recursive:true})
  const captured=captureReadiness(p.directory,()=>fs.readdirSync(directory))
  fs.mkdirSync(path.join(directory,'ios-stall-diagnostic'))
  assert.doesNotThrow(()=>assertReadinessManifest(p.directory,captured.manifest))
  fs.mkdirSync(path.join(directory,'ios-debug-owned'))
  assert.throws(()=>assertReadinessManifest(p.directory,captured.manifest),/变化/)
})
