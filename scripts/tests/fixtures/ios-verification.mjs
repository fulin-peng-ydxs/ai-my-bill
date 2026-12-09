import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { selection, APP_ID, RUNTIME, DEVICE_TYPE, uiCases, uiScenarios } from '../../lib/ios-debug.mjs'
import { controlInputs, inputHash, verificationHash, beginFull, finishFull, selectedCoverage } from '../../lib/ios-verification.mjs'
import { partialMeasurement, partialSeal } from '../../lib/ios-local-measurement.mjs'
import { uiReadbackMarkers } from '../../lib/ios-ui-readback.mjs'
import { commandScope } from '../../lib/ios-process-scope.mjs'
export const environment = JSON.stringify({
  sdk: '27.0',
  xcode: 'Xcode 27.0\n',
  node: process.version,
  arch: process.arch,
  host: os.release(),
  runtime: 'TEST'
})

export const ui = (name) => 'DictionaryUITests/DictionaryTouchTests/' + name

export const target = ui('test02RenameProduct')

export const controlledReadbacks = Object.fromEntries([
  ...uiCases.map(name=>selection('--case',ui(name),[])),
  ...Object.keys(uiScenarios).map(name=>selection('--scenario',name,[])),
  ...['keyboard-ready','income-note','income-note-after-save'].map(name=>selection('--scenario',name,[]))
].map(selected=>[selected.fixture,uiReadbackMarkers(selected).join('\n')]))

export const controlledFixtureArtifacts = session => `if(mode==='capture'){
 const receipt=${JSON.stringify(path.join(session, 'ui-baseline/receipt.json'))};
 fs.mkdirSync(require('node:path').dirname(receipt),{recursive:true});
 fs.writeFileSync(receipt,JSON.stringify({controlled:'baseline'}));
}
if(mode?.startsWith('debug-'))fs.writeFileSync(a.at(-1),JSON.stringify({controlled:'fixture'}));
if(mode?.startsWith('debug-check-')){
 const marker=${JSON.stringify(controlledReadbacks)}[mode.slice('debug-check-'.length)]
 if(!marker)throw new Error('unknown controlled readback')
 console.log(marker)
}`

export function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-verification-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (relative, text) => {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return file
  }
  for (const relative of controlInputs) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.cpSync(new URL('../../../' + relative, import.meta.url), file, { recursive: true })
  }
  for (const name of [
    'app/src/view.vue',
    'app/src/domain/money.spec.ts',
    'app/native-tests/probe.ts',
    'app/test-support/scenario.ts',
    'app/ios/App/project.pbxproj',
    'app/package.json',
    'app/package-lock.json',
    'app/capacitor.config.ts',
    'app/vite.config.ts',
    'app/tsconfig.json',
    'app/tsconfig.tools.json',
    'scripts/normalize-capacitor-spm.mjs'
  ])
    write(name, 'fixture')
  fs.mkdirSync(path.join(root,'app/node_modules'),{recursive:true})
  write('app/package.json',JSON.stringify({type:'module'}))
  write('app/package-lock.json',JSON.stringify({packages:{}}))
  fs.symlinkSync(new URL('../../../app/node_modules/typescript',import.meta.url).pathname,path.join(root,'app/node_modules/typescript'),'dir')
  // The real CLI captures scoped Swift inputs before any mocked build/install boundary.
  // Keep the production test source available so each regression reaches its intended fault.
  write('app/ios/App/UITests/DictionaryTouchTests.swift',
    fs.readFileSync(new URL('../../../app/ios/App/UITests/DictionaryTouchTests.swift', import.meta.url), 'utf8'))
  write('app/ios/App/NativeTests/NativeSqliteTests.swift',
    fs.readFileSync(new URL('../../../app/ios/App/NativeTests/NativeSqliteTests.swift', import.meta.url), 'utf8'))
  const scenarios = JSON.parse(
    fs.readFileSync(new URL('../../../app/native-tests/scenarios.json', import.meta.url))
  )
  write('app/native-tests/scenarios.json', JSON.stringify(scenarios))
  const base = path.join(root, '.local/ios/tmp/ai-agent')
  fs.mkdirSync(base, { recursive: true })
  const session = fs.mkdtempSync(path.join(base, 'ios-debug-')),
    runId = randomUUID(),
    simulatorId = randomUUID()
  fs.writeFileSync(
    path.join(session, 'test-context.json'),
    JSON.stringify({
      schema: 1,
      kind: 'ios-debug',
      state: 'open',
      runId,
      simulatorId,
      appId: APP_ID,
      name: `我的账单调试-${runId}`
    }),
    { mode: 0o600 }
  )
  function evidence(name = target, overrides = {}) {
    const kind = name.startsWith('interruption-') || scenarios.includes(name) ? 'scenario' : 'case'
    const selected = selection('--' + kind, name, scenarios),
      run = fs.mkdtempSync(path.join(session, 'run-'))
    const coverage = selectedCoverage(selected)
    const result = {
      scope: 'partial',
      status: 'passed',
      requested: { kind, name },
      executedCases: selected.cases,
      coverage,
      runId,
      simulatorId,
      inputHash: inputHash(root),
      environment,
      completedAt: Date.now(),
      ...overrides
    }
    fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify(result))
    const log = selected.recoveryPhases
      ? selected.recoveryPhases.map((p) => 'LEDGER_PROCESS_INTERRUPTION_RECOVERED ' + p).join('\n')
      : selected.cases
          .map(
            (id) =>
              `Test Case '-[${id.split('/')[0]}.${id.split('/')[1]} ${id.split('/')[2]}]' passed (0.1 seconds).`
          )
          .join('\n') +
        `\nExecuted ${selected.cases.length} test${selected.cases.length === 1 ? '' : 's'}, with 0 failures\n` +
        (selected.scenario ? 'NATIVE_DICTIONARY_SCENARIO_VERIFIED ' + selected.scenario : '')
    fs.writeFileSync(path.join(run, 'test.log'), log)
    // 合成结果可早于制备文件的耗时；先固定共同起点，外层必须包住内层。
    const started=Math.min(Date.now()-1,result.completedAt), invocationName='ios-invocation-'+randomUUID().replaceAll('-','')
    const invocation=path.join(base,invocationName,'result.json')
    fs.mkdirSync(path.dirname(invocation),{recursive:true})
    fs.writeFileSync(invocation,JSON.stringify({scope:'invocation',mode:'debug run',status:'passed',
      startedAt:started-1,finishedAt:Math.max(Date.now(),result.completedAt+1),ownerPid:999999}))
    const measurement={...partialMeasurement(root,selected,environment,{context:{runId,simulatorId}}),
      startedAt:started,invocation:path.relative(root,invocation)}
    result.configuration=selected.configuration
    if(selected.scheme==='DictionaryTouch') {
      measurement.baseline='b'.repeat(64)
      fs.writeFileSync(path.join(run,'fixture.json'),JSON.stringify({controlled:'fixture'}))
      fs.writeFileSync(path.join(run,'readback.log'),uiReadbackMarkers(selected).join('\n')+'\n')
      result.coverage=[...result.coverage,'native-readback/DictionaryTouch/Release']
      result.timings=[{stage:'check',status:'passed',coverage:['native-readback/DictionaryTouch/Release'],log:path.join(run,'readback.log')}]
    }
    fs.writeFileSync(path.join(run,'local-measurement.json'),JSON.stringify(measurement))
    result.measurementSeal=partialSeal(run,measurement,result)
    fs.writeFileSync(path.join(run,'result.json'),JSON.stringify(result))
    return { run, result }
  }
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const executable = (name, code) => {
    const file = write('bin/' + name, code)
    fs.chmodSync(file, 0o755)
  }
  const devices = JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [
        {
          udid: simulatorId,
          name: `我的账单调试-${runId}`,
          isAvailable: true,
          deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-14-Pro-Max',
          state: 'Shutdown'
        }
      ]
    }
  })
  executable(
    'xcrun',
    `#!/bin/sh
if [ "$2" = get_app_container ]; then
  if [ "$5" = app ]; then
    if [ "$4" = "${APP_ID}" ]; then bundle=App.app; else bundle=DictionaryUITests-Runner.app; fi
    find "$PWD/.local/ios/tmp/ai-agent" -type d -name "$bundle" -print
  else printf '%s/CoreSimulator/Devices/${simulatorId}/data/Containers/Data/Application/11111111-1111-1111-1111-111111111111\\n' "$PWD"; fi
elif [ \"$3\" = \"devices\" ]; then printf '%s\\n' '${devices}'; elif [ \"$1\" = \"simctl\" ]; then printf '%s\\n' '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-27-0","isAvailable":true,"buildversion":"TEST"}]}'; else printf '27.0\\n'; fi
`
  )
  executable('xcodebuild', '#!/bin/sh\nprintf "Xcode 27.0\\n"\n')
  executable('xcode-select', '#!/bin/sh\nprintf "/controlled/Xcode/Contents/Developer\\n"\n')
  executable(
    'npm',
    `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const output = process.argv.find(arg => arg.startsWith('--outputFile='))
if (output && process.argv.includes('--testNamePattern=absent')) {
  fs.writeFileSync(output.slice('--outputFile='.length), JSON.stringify({ testResults: [], numTotalTests: 0 }))
  process.exit(0)
}
if (output) {
  const failed = fs.existsSync('fail-local')
  const assertion = { fullName: 'money sum', status: failed ? 'failed' : 'passed' }
  const suite = { name: path.resolve('app/src/domain/money.spec.ts'), assertionResults: [assertion] }
  fs.writeFileSync(output.slice('--outputFile='.length), JSON.stringify({ testResults: [suite] }))
  process.exit(failed ? 1 : 0)
}
if (process.argv.includes('vite')) {
  fs.mkdirSync('dist', { recursive: true })
  fs.writeFileSync('dist/index.html', 'controlled assets')
}
if (process.argv.includes('cap')) {
  for (const name of ['ios/App/App/public', 'ios/App/CapApp-SPM']) fs.mkdirSync(name, { recursive: true })
  for (const name of ['ios/App/App/public/index.html', 'ios/App/App/capacitor.config.json', 'ios/App/App/config.xml'])
    fs.writeFileSync(name, 'controlled sync')
}
if (process.argv.includes('probe:bundle')) {
  fs.mkdirSync('app/.native-test', { recursive: true })
  fs.writeFileSync('app/.native-test/sqlite-probe.js', 'controlled probe')
}
process.exit(0)
`
  )
  write('scripts/verify-ios-resources.mjs', "console.log('resources verified')\n")
  write('scripts/normalize-capacitor-spm.mjs', "console.log('controlled normalize')\n")
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    CI: 'true',
    MYBILL_FULL_ATTEMPT: '/forged'
  }
  // Each synthetic project is a fresh execution. Inheritance tests inject their
  // explicit parent below; the real CI clock/process domain must not leak in.
  for (const key of ['MYBILL_EXECUTION_DEADLINE', 'MYBILL_EXECUTION_STOP_AT', 'MYBILL_PROCESS_SCOPE']) delete env[key]
  const run = (args, overrides = {}) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/ios-app.mjs'), ...args], {
      cwd: root,
      env: { ...env, ...overrides },
      encoding: 'utf8',
      timeout: 12000
    })
  return {
    root,
    write,
    base,
    session,
    evidence,
    run,
    hash: () => verificationHash(root, environment),
    context: () => ({ inputHash: inputHash(root), environment })
  }
}

export function clock(t) {
  let time = 100000
  t.mock.method(Date, 'now', () => ++time)
}

export function runnerProject(t) {
  const p = project(t)
  const npmFile = path.join(p.root, 'bin/npm')
  fs.writeFileSync(npmFile, fs.readFileSync(npmFile, 'utf8')
    .replace("fs.writeFileSync('dist/index.html', 'controlled assets')",
      "fs.writeFileSync('dist/index.html', fs.readFileSync('src/view.vue'))")
    .replace("fs.writeFileSync(name, 'controlled sync')",
      "fs.writeFileSync(name, name.endsWith('public/index.html') ? fs.readFileSync('dist/index.html') : 'controlled sync')"))
  const context = JSON.parse(fs.readFileSync(path.join(p.session, 'test-context.json')))
  const trace = path.join(p.root, 'installation-trace.json'), state = path.join(p.root, 'installed.json')
  const container = path.join(p.root, 'CoreSimulator/Devices', context.simulatorId,
    'data/Containers/Data/Application', randomUUID())
  fs.mkdirSync(container, { recursive: true })
  const executable = (name, body) => {
    const file = p.write('bin/' + name, '#!' + process.execPath + '\n' + body)
    fs.chmodSync(file, 0o755)
  }
  const devices = { devices: { [RUNTIME]: [{ udid: context.simulatorId, name: context.name,
    isAvailable: true, deviceTypeIdentifier: DEVICE_TYPE, state: 'Booted' }] } }
  executable('xcrun', `
const fs=require('node:fs'),a=process.argv.slice(2),state=${JSON.stringify(state)},trace=${JSON.stringify(trace)}
const installed=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)):{}
function log(x){const list=fs.existsSync(trace)?JSON.parse(fs.readFileSync(trace)):[];list.push(x);fs.writeFileSync(trace,JSON.stringify(list))}
if(a[0]!=='simctl')console.log('27.0')
else if(a[1]==='list')console.log(JSON.stringify(a[2]==='devices'?${JSON.stringify(devices)}:{runtimes:[{identifier:${JSON.stringify(RUNTIME)},isAvailable:true,buildversion:'TEST'}]}))
else if(a[1]==='listapps')console.log(JSON.stringify(installed))
else if(a[1]==='get_app_container')console.log(a[4]==='data'?${JSON.stringify(container)}:installed[a[3]].bundle)
else if(a[1]==='install'){
 const app=a[3].endsWith('/App.app'),id=app?'${APP_ID}':'fixture.runner'
 log(app?'install-App':'install-runner')
 if(app&&fs.existsSync(${JSON.stringify(path.join(p.root, 'fail-app'))}))process.exit(9)
 if(!app&&fs.existsSync(${JSON.stringify(path.join(p.root, 'fail-runner'))}))process.exit(9)
 const snapshot=${JSON.stringify(path.join(p.root, 'installed-bundles'))}+'/'+id+'.app'
 fs.rmSync(snapshot,{recursive:true,force:true});fs.cpSync(a[3],snapshot,{recursive:true})
 installed[id]={bundle:snapshot};fs.writeFileSync(state,JSON.stringify(installed))
}else if(a[1]==='uninstall'){
 log('uninstall-App')
 if(fs.existsSync(${JSON.stringify(path.join(p.root, 'fail-uninstall'))}))process.exit(9)
 delete installed[a[3]];fs.writeFileSync(state,JSON.stringify(installed))
}
`)
  executable('plutil', `if(process.argv.includes('-extract'))console.log('fixture.runner');else{let s='';process.stdin.on('data',x=>s+=x);process.stdin.on('end',()=>process.stdout.write(s))}`)
  executable('python3', `const fs=require('node:fs'),a=process.argv.slice(2),mode=a[0]==='-I'?a[2]:a[1];
${controlledFixtureArtifacts(p.session)}
console.log('controlled fixture boundary')`)
  executable('xcodebuild', `
const fs=require('node:fs'),path=require('node:path'),a=process.argv.slice(2)
if(a.includes('-version'))console.log('Xcode 27.0')
else if(a[0]==='build-for-testing'){
 const products=path.join(a[a.indexOf('-derivedDataPath')+1],'Build/Products')
 const config=a[a.indexOf('-configuration')+1],scheme=a[a.indexOf('-scheme')+1]
 for(const name of ['App.app',...(scheme==='DictionaryTouch'?['DictionaryUITests-Runner.app']:[])]){
  fs.mkdirSync(path.join(products,config+'-iphonesimulator',name),{recursive:true})
  fs.writeFileSync(path.join(products,config+'-iphonesimulator',name,'binary'),
   name==='App.app'?config+'|'+fs.readFileSync('app/src/view.vue'):'controlled runner')
 }
 fs.writeFileSync(path.join(products,scheme+'.xctestrun'),'controlled plan')
}else{
 const cases=a.filter(x=>x.startsWith('-only-testing:')).map(x=>x.slice(14))
 for(const id of cases){const [bundle,klass,method]=id.split('/');console.log("Test Case '-["+bundle+'.'+klass+' '+method+"]' passed (0.1 seconds).")}
 console.log('Executed '+cases.length+' test'+(cases.length===1?'':'s')+', with 0 failures')
}
`)
  return { ...p, trace, container, args: ['debug', 'run', '--session', p.session, '--case', ui('test00PrepareReportApp')] }
}

export function finishAttempt(p, hash, proof, failed = true, required = [target]) {
  const a = beginFull(p.root, 'ios-touch', proof, hash, process.pid, p.context())
  finishFull(p.root, a, failed ? new Error('controlled failure') : undefined, failed ? required : [])
  return a
}

export function virtualClock(p, durations) {
  return p.write(
    '.local/ios/virtual-clock.mjs',
    `
import cp from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { syncBuiltinESMExports } from 'node:module'
const originalNow = performance.now.bind(performance)
let elapsed = 0
Object.defineProperty(performance, 'now', { value: () => originalNow() + elapsed })
const spawn = cp.spawn
cp.spawn = (program, args, options) => {
  const child = spawn(program, args, options)
  const values = ${JSON.stringify(durations)}
  // The managed nested path launches a gate first; charge its actual tool exactly once.
  const gate = args.findIndex(arg => /\\/ios-process-launch\\.(?:sh|mjs)$/.test(arg))
  const tool = gate < 0 ? program : args[gate + 1]
  const toolArgs = gate < 0 ? args : args.slice(gate + 2)
  const duration = tool === 'xcrun' || tool === 'xcodebuild' ? values.toolchain
    : tool === 'bash' && toolArgs[0] === '-n' ? values.syntax : tool === 'bash' && toolArgs[0] === '-s' ? values.body : 0
  const once = child.once.bind(child)
  child.once = (event, fn) => once(event, event === 'close' ? (...args) => {
    elapsed += duration
    fn(...args)
  } : fn)
  return child
}
syncBuiltinESMExports()
`
  )
}

export function scopedClockRun(p,args,env) {
  const scope=commandScope(p.root,{})
  scope.bind(process.pid)
  try { return p.run(args,{...env,MYBILL_PROCESS_SCOPE:scope.env.MYBILL_PROCESS_SCOPE}) }
  finally { scope.finish() }
}

export function clockInvocation(p,result) {
  const receipts=fs.readdirSync(p.base).filter(name=>name.startsWith('ios-invocation-'))
    .map(name=>JSON.parse(fs.readFileSync(path.join(p.base,name,'result.json'))))
    .filter(receipt=>receipt.ownerPid===result.pid)
  assert.equal(receipts.length,1,'本次 CLI 必须有唯一实际调用回执，不能读取合成前置的成功终态')
  return receipts[0]
}
