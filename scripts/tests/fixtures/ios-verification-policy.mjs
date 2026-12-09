import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createPlan, digest } from '../../lib/ios-ci-plan.mjs'
import { controlInputs, inputHash, recordLocal } from '../../lib/ios-verification.mjs'
import { coverageReport } from '../../lib/ios-coverage.mjs'
import { captureCommonChecks, restoreCommonChecks } from '../../lib/ios-common-checks.mjs'
import { productionIdentity } from '../../lib/ios-manual-acceptance.mjs'
import { executeGroup, resultsDirectory } from '../../lib/ios-ci-run.mjs'
import { rememberLocalResult } from '../../lib/ios-local-delivery.mjs'
import { requiredModePhases } from '../../lib/ios-test-reports.mjs'
import { nativeCases } from '../../lib/ios-debug.mjs'
import { checkDefinition } from '../../lib/ios-checks.mjs'
import { partialMeasurement, registerPartial, finishPartialMeasurement } from '../../lib/ios-local-measurement.mjs'
import { measurementHost } from '../../lib/ios-evidence-inputs.mjs'
import { selection } from '../../lib/ios-debug.mjs'
export const repository = new URL('../../../', import.meta.url).pathname

export function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-verification-policy-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  for (const directory of ['app/src', 'app/native-tests', 'app/test-support', 'app/public', 'scripts/lib', 'scripts/tests'])
    fs.mkdirSync(path.join(root, directory), { recursive: true })
  for (const file of [...controlInputs, 'app/capacitor.config.ts', 'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json',
    'scripts/normalize-capacitor-spm.mjs']) if (!fs.existsSync(path.join(root, file))) write(file, '')
  write('app/package.json', { name: 'fixture', version: '0.2.0' })
  write('app/package-lock.json', { lockfileVersion: 3, packages: { '': { name: 'fixture' } } })
  write('scripts/tests/ios-fixture.test.mjs', '')
  write('config/ios-ci.json', fs.readFileSync(path.join(repository, 'config/ios-ci.json'), 'utf8'))
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-ci.json')))
  policy.macosScriptFiles = ['scripts/tests/ios-fixture.test.mjs']
  policy.commonOnlyScriptFiles = []
  write('config/ios-ci.json', policy)
  write('app/ios/App/NativeTests/NativeSqliteTests.swift', fs.readFileSync(path.join(repository, 'app/ios/App/NativeTests/NativeSqliteTests.swift'), 'utf8'))
  write('app/ios/App/UITests/DictionaryTouchTests.swift', fs.readFileSync(path.join(repository, 'app/ios/App/UITests/DictionaryTouchTests.swift'), 'utf8'))
  write('app/src/sample.ts', 'export const value = 1')
  return { root, write }
}

export function lockFixture() {
  return {
    lockfileVersion: 3, packages: {
      '': { dependencies: { vue: '1' }, devDependencies: { vite: '1', jsdom: '1' } },
      'node_modules/vue': { version: '1' },
      'node_modules/vite': { version: '1', dev: true, dependencies: { shared: '1' } },
      'node_modules/jsdom': { version: '1', dev: true, dependencies: { shared: '1', 'test-leaf': '1' } },
      'node_modules/shared': { version: '1', dev: true },
      'node_modules/test-leaf': { version: '1', dev: true }
    }
  }
}

export function pageFixture(t) {
  const p = fixture(t)
  // Positive page isolation needs a valid App/UI delegation; a missing adapter
  // deliberately binds all inputs and cannot prove independent-page reuse.
  p.write('scripts/lib/ios-capacity-registration.mjs',
    fs.readFileSync(path.join(repository, 'scripts/lib/ios-capacity-registration.mjs'), 'utf8'))
  // These positive scope fixtures exercise the reviewed navigation contract;
  // current unreviewed Swift changes are covered by the fallback cases below.
  p.write('app/ios/App/UITests/DictionaryTouchTests.swift',
    execFileSync('git', ['cat-file', 'blob', 'a68f7a17c0f9807fdc666c7a7224ba60df351087'], {
      cwd: repository, encoding: 'utf8', timeout: 5000
    }))
  for (const file of ['app/src/main.ts', 'app/src/router/index.ts', 'app/src/views/LedgerView.vue',
    'app/src/views/LedgerEntryPreferenceView.vue', 'app/src/views/ProfileView.vue']) {
    const content = file.endsWith('.vue') ? '<script setup lang="ts">import { value } from "../shared"</script><template><p>page</p></template>' : ''
    p.write(file, content)
  }
  p.write('app/src/main.ts', 'import "./router"; import "./App.vue"')
  p.write('app/src/router/index.ts', 'import Ledger from "../views/LedgerView.vue"; import Profile from "../views/ProfileView.vue"; import Entry from "../views/LedgerEntryPreferenceView.vue"; export const pages={Ledger,Profile,Entry}')
  p.write('app/src/shared.ts', 'export const value = 1')
  p.write('app/src/App.vue', '<script setup lang="ts">import "./shared"</script><template><slot/></template>')
  return p
}

export const queryCase = 'DictionaryUITests/DictionaryTouchTests/test31LedgerPagingSearch'

export function saveCommon(p, directory, result) {
  result.ownerPid = process.pid
  result.run = path.join(p.root, directory)
  result.invocation = '.local/ios/tmp/ai-agent/ios-invocation-' + path.basename(directory).replace('ios-command-', '') + '/result.json'
  p.write(directory + '/result.json', result)
  p.write(result.invocation, {
    scope: 'invocation', mode: result.mode, status: 'passed', cleanupCompleted: true,
    startedAt: result.startedAt - 1, finishedAt: Date.now(), ownerPid: process.pid,
    common: { run: directory, input: result.commonChecks?.input ?? result.inputHash }
  })
}

export function commonFixture(t) {
  const p = fixture(t), directory = '.local/ios/tmp/ai-agent/ios-command-common'
  const source = path.join(p.root, 'app/src/sample.ts')
  const metrics = {
    lines: { total: 1, covered: 1, pct: 100 }, statements: { total: 1, covered: 1, pct: 100 },
    functions: { total: 0, covered: 0, pct: 100 }, branches: { total: 0, covered: 0, pct: 100 }
  }
  const coverage = { [source]: { path: source, s: { 0: 1 }, statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } } }, f: {}, fnMap: {}, b: {}, branchMap: {} } }
  const summary = { total: metrics, [source]: metrics }
  const coverageFile = p.write(directory + '/coverage/coverage-proof.json', coverageReport(p.root, coverage, summary))
  p.write(directory + '/coverage/coverage-final.json', coverage)
  p.write(directory + '/coverage/coverage-summary.json', summary)
  const testFile = p.write(directory + '/app-tests.json', { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0 })
  const keys = ['app-build', 'probe-build', 'app-tests', 'app-coverage', 'script-tests', 'resources/source']
  const startedAt = Date.now() - 2000
  const timings = keys.map((key, index) => ({
    stage: index < 2 ? 'build' : 'check', coverage: ['check/' + key],
    log: p.write(directory + '/phase-' + index + '.log', key === 'script-tests' ? '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n' : 'passed'),
    ...(key === 'app-tests' ? { report: testFile } : key === 'app-coverage' ? { report: coverageFile } : {}),
    startedAt, finishedAt: startedAt + 100, status: 'passed'
  }))
  const result = { mode: 'common', scope: 'engineering', status: 'passed', startedAt, finishedAt: startedAt + 200, timings }
  result.commonChecks = captureCommonChecks(p.root, result)
  saveCommon(p, directory, result)
  return { ...p, directory, result }
}

export function finalFixture(t, { partialCompiler = false } = {}) {
  const p = fixture(t), git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: p.root, encoding: 'utf8' }).trim()
  if (partialCompiler) {
    fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), { recursive: true })
    p.write('app/native-tests/scenarios.json', [])
  }
  p.write('.gitignore', '.local/\n')
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const plan = createPlan(p.root, 'final'), directory = '.local/ios/tmp/ai-agent/ios-ci-final-fixture'
  p.write(directory + '/ci-plan.json', plan)
  const result = {
    schema: 1, plan: plan.id, source: plan.source, profile: 'final', execution: 'local', status: 'passed', completeCandidate: true,
    suites: plan.suites.map(suite => ({ suite: suite.name, status: 'passed' }))
  }
  p.write(directory + '/ci-result.json', result)
  const environment = { xcode: 'test toolchain' }, startedAt = Date.now() - 1000
  for (const suite of plan.suites.filter(item => ['engineering', 'full', 'scenario'].includes(item.kind))) {
    p.write(directory + '/' + suite.name + '/receipt.json', { startedAt, reports: [{ primary: true, role: 'primary', path: 'original.json' }] })
    p.write(directory + '/' + suite.name + '/original.json', {
      environment: JSON.stringify(environment), mode: suite.mode,
      status: 'passed', finishedAt: startedAt + 100, timings: []
    })
  }
  const options = {
    recheck: (...args) => {
      assert.deepEqual(args[4], { reuse: true })
      return structuredClone(result)
    },
    environment: () => environment, snapshot: () => ({ rows: [], errors: [], legacyFailures: [] })
  }
  return { ...p, git, plan, directory, result, environment, startedAt, options, production: productionIdentity(p.root) }
}

export function compilerProof(p, time, name = 'compiler', check = 'app-build') {
  const relative = '.local/ios/tmp/ai-agent/ios-check-' + name
  const run = path.join(p.root, relative)
  const invocation = '.local/ios/tmp/ai-agent/ios-invocation-' + name + '/result.json'
  const definition = checkDefinition(p.root, run, check)
  const input = inputHash(p.root)
  p.write(relative + '/check.log', 'controlled compiler success\n')
  p.write(relative + '/result.json', { scope: 'partial', check, status: 'passed', options: {},
    inputHash: input, invocation, ownerPid: process.pid, startedAt: time, completedAt: time + 20,
    command: { program: path.basename(definition.program), args: definition.args, exit: 0 }, coverage: definition.coverage,
    timings: [{ stage: definition.stage, status: 'passed', coverage: definition.coverage, startedAt: time + 1,
      finishedAt: time + 19, log: definition.log }] })
  p.write(invocation, { scope: 'invocation', mode: 'debug check', status: 'passed', cleanupCompleted: true,
    ownerPid: process.pid, startedAt: time - 1, finishedAt: time + 21,
    check: { run: relative, name: check, inputHash: input } })
  return { relative, invocation }
}

export function partialCompilerProof(p, time, keys, name = 'partialcompiler') {
  const relative = '.local/ios/tmp/ai-agent/ios-debug-' + name
  const run = path.join(p.root, relative, 'run-repair')
  const context = { kind: 'ios-debug', schema: 1, state: 'closed', appId: 'com.mybill.offline',
    runId: randomUUID(), simulatorId: randomUUID() }
  context.name = '我的账单调试-' + context.runId
  p.write(relative + '/test-context.json', context)
  fs.chmodSync(path.join(p.root, relative, 'test-context.json'), 0o600)
  const invocation = { run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-invocation-' + name) }
  const selected = selection('--case', 'NativeTests/NativeSqliteTests/testBundledEntryAndNativeSqliteBridge', [])
  const measured = { ...partialMeasurement(p.root, selected, JSON.stringify(p.environment),
    { context }, invocation), startedAt: time }
  registerPartial(p.root, run, measured)
  const runRelative = path.relative(p.root, run)
  p.write(runRelative + '/local-measurement.json', measured)
  p.write(runRelative + '/test.log', "Test Case '-[NativeTests.NativeSqliteTests testBundledEntryAndNativeSqliteBridge]' passed\nExecuted 1 test, with 0 failures\n")
  const result = { scope: 'partial', status: 'passed', configuration: 'Debug',
    requested: { kind: 'case', name: selected.cases[0] }, executedCases: selected.cases,
    inputHash: inputHash(p.root), environment: measured.environment,
    runId: context.runId, simulatorId: context.simulatorId, completedAt: time + 10,
    coverage: ['case/' + selected.cases[0], ...keys], timings: keys.map((key, index) => ({
      stage: key === 'check/resources/source' ? 'check' : 'build', status: 'passed', coverage: [key],
      startedAt: time + index + 1, finishedAt: time + index + 2,
      log: p.write(runRelative + '/compiler-' + index + '.log', '** TEST BUILD SUCCEEDED **\n') })) }
  result.measurementSeal = finishPartialMeasurement(p.root, run, selected, result)
  p.write(runRelative + '/result.json', result)
  p.write(path.relative(p.root, invocation.run) + '/result.json', { scope: 'invocation', mode: 'debug run',
    status: 'passed', cleanupCompleted: true, ownerPid: process.pid, startedAt: time - 1, finishedAt: time + 11 })
  recordLocal(p.root, run, result)
  return { run, relative: runRelative, result, measured, invocation }
}

export async function commonGroupFixture(t) {
  const p = commonFixture(t), config = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-ci.json')))
  config.suites['common-first'] = { kind: 'engineering', mode: 'common', runner: 'linux', description: 'fixture first' }
  config.suites['common-second'] = { kind: 'engineering', mode: 'common', runner: 'linux', description: 'fixture second' }
  config.profiles['common-reuse'] = ['common-first', 'common-second']
  p.write('config/ios-ci.json', config)
  p.result.commonChecks = captureCommonChecks(p.root, p.result)
  saveCommon(p, p.directory, p.result)
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: p.root, encoding: 'utf8' }).trim()
  p.write('.gitignore', '.local/\n')
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const plan = createPlan(p.root, 'common-reuse'), directory = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-reuse', true)
  p.write(path.relative(p.root, path.join(directory, 'ci-plan.json')), plan)
  const calls = []
  const command = async (root, program, args, log) => {
    calls.push(args)
    fs.writeFileSync(log, 'controlled executor\n')
    if (!args.includes('--common-from')) return 'CI_RESULT=' + path.join(p.root, p.directory) + '\n'
    assert.equal(args[args.indexOf('--common-from') + 1], path.join(p.root, p.directory))
    const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-second')
    fs.mkdirSync(run)
    const commonReuse = restoreCommonChecks(root, path.join(p.root, p.directory), { run })
    const timings = JSON.parse(fs.readFileSync(path.join(run, 'timings.json')))
    const result = { ...p.result, timings, commonReuse, finishedAt: Date.now() }
    result.commonChecks = captureCommonChecks(root, result)
    saveCommon(p, path.relative(root, run), result)
    return 'CI_RESULT=' + run + '\n'
  }
  await executeGroup(p.root, directory, 'linux', { command })
  return { ...p, calls, plan, results: directory }
}

export function nativeConsumerFixture(t) {
  const p = commonFixture(t)
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), { recursive: true })
  p.write('app/native-tests/scenarios.json', [])
  const config = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-ci.json')))
  config.rules = [{ paths: ['app/src/sample.ts'], suites: ['native-sqlite'] }]
  p.write('config/ios-ci.json', config)
  p.write('.gitignore', '.local/\n')
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: p.root, encoding: 'utf8' }).trim()
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  const base = commit()
  p.write('app/src/sample.ts', 'export const value = 2')
  commit()
  const plan = createPlan(p.root, 'change', { base })
  const suite = plan.suites.find(item => item.name === 'native-sqlite')
  const expected = '.local/ios/tmp/ai-agent/ios-ci-required'
  const input = p.write('.local/ios/consumer-input.json', [])
  p.write(expected + '/ci-plan.json', plan)
  const environment = { sdk: 'controlled', xcode: 'controlled' }
  const produce = (suffix, startedAt) => {
    const directory = '.local/ios/tmp/ai-agent/ios-ci-native-' + suffix
    const raw = '.local/ios/tmp/ai-agent/ios-full-' + suffix
    const timings = p.result.timings.map((phase, index) => ({
      ...phase,
      startedAt: startedAt + index * 2, finishedAt: startedAt + index * 2 + 1
    }))
    const coverage = timings.find(phase => phase.coverage.includes('check/app-coverage'))
    const coverageDirectory = path.dirname(coverage.report)
    fs.writeFileSync(coverage.report, JSON.stringify(coverageReport(p.root,
      JSON.parse(fs.readFileSync(path.join(coverageDirectory, 'coverage-final.json'))),
      JSON.parse(fs.readFileSync(path.join(coverageDirectory, 'coverage-summary.json'))))))
    for (const [index, [stage, key, basename]] of requiredModePhases('ios-smoke').slice(6).entries()) {
      const name = basename ?? 'phase-' + index + '.log'
      const log = p.write(raw + '/' + name, '** TEST BUILD SUCCEEDED **\n')
      const phase = {
        stage, coverage: [key], log, status: 'passed',
        startedAt: startedAt + 20 + index * 2, finishedAt: startedAt + 21 + index * 2
      }
      if (name === 'test.log') fs.writeFileSync(log, nativeCases.map(name =>
        `Test Case '-[NativeTests.NativeSqliteTests ${name}]' passed`).join('\n') +
        `\nExecuted ${nativeCases.length} tests, with 0 failures\n`)
      if (stage === 'test' && name.startsWith('interruption-')) phase.expectedFailure = true
      if (stage === 'test' && name.startsWith('recovery-')) {
        phase.expectedFailure = false
        fs.writeFileSync(log, "Test Case '-[NativeTests.NativeSqliteTests testRecoverProcessInterruption]' passed\n" +
          'Executed 1 test, with 0 failures\n** TEST SUCCEEDED **\nLEDGER_PROCESS_INTERRUPTION_RECOVERED ' + name.slice(9, -4) + '\n')
      }
      timings.push(phase)
    }
    const result = {
      mode: 'ios-smoke', status: 'passed', fingerprint: 'controlled', evidenceRuns: ['controlled'],
      inputHash: inputHash(p.root), environment: JSON.stringify(environment), timings, startedAt, finishedAt: startedAt + 100
    }
    const original = p.write(raw + '/result.json', result)
    const reports = []
    const archive = (file, role = 'primary', primary = false) => {
      const bytes = fs.readFileSync(file)
      const name = reports.length + '-' + path.basename(file)
      p.write(directory + '/native-sqlite/' + name, bytes.toString())
      reports.push({
        path: name, hash: digest(bytes), role, primary,
        origin: path.relative(path.join(p.root, '.local/ios/tmp/ai-agent'), file)
      })
    }
    archive(original, 'primary', true)
    const files = new Set(timings.flatMap(phase => [phase.log, phase.report].filter(Boolean)))
    for (const name of ['coverage-final.json', 'coverage-summary.json']) files.add(path.join(coverageDirectory, name))
    for (const file of files) archive(file)
    archive(p.write(raw + '/precondition.json', {
      status: 'passed', scope: 'partial', check: 'app-tests',
      inputHash: result.inputHash
    }), 'precondition', true)
    p.write(directory + '/ci-plan.json', plan)
    p.write(directory + '/native-sqlite/receipt.json', {
      schema: 1, plan: plan.id, suite: suite.name,
      definition: digest(suite), source: plan.source, node: process.version, platform: 'darwin', measurementHost: measurementHost(),
      status: 'passed', exit: 0, startedAt, completedAt: startedAt + 101, reports
    })
    p.write(directory + '/group-macos.json', { plan: plan.id, status: 'passed' })
    p.write('.local/ios/consumer-input.json', [directory])
    rememberLocalResult(p.root, path.join(p.root, directory))
    return path.join(p.root, directory)
  }
  return { ...p, produce, plan, suite, base, environment, input, expected: path.join(p.root, expected) }
}
