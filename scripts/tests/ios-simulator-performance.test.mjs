import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scaleProtocolFixture } from '../lib/ios-scale-test-fixture.mjs'
import { simulatorPerformance, simulatorPerformancePolicy, requireSimulatorPerformance } from '../lib/ios-simulator-performance.mjs'
import { suiteMeasurement } from '../lib/ios-execution-inputs.mjs'

const repository = fileURLToPath(new URL('../../', import.meta.url))

function fixture(t, count = 10000) {
  const base = path.join(repository, '.local/ios/tmp/ai-agent')
  fs.mkdirSync(base, { recursive: true })
  const directory = fs.mkdtempSync(path.join(base, 'simulator-policy-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const { report } = scaleProtocolFixture(repository, JSON.stringify(simulatorPerformancePolicy().environment), path.join(directory, 'cold.log'))
  report.count = report.receipt.count = count
  const policy = simulatorPerformancePolicy()
  for (const [metric, value] of Object.entries(policy.baselines[count].metricsMs)) {
    if (metric.startsWith('native.')) report.native[metric.slice(7)].rawMs.fill(value)
    else if (metric.startsWith('page.')) report.pages.samples[metric.slice(5)].fill(value)
    else report.cold.samples.fill(value)
  }
  const bytes = policy.baselines[count].peakBytes
  report.memory.samples.forEach(sample => {
    sample.appBytes = bytes / 2
    sample.webBytes = bytes / 2
  })
  report.memory.peakBytes = bytes
  report.performance = simulatorPerformance(report)
  return { report, policy }
}

test('模拟器性能：真实登记指标、硬件与工具链边界，1 万/10 万分开判断', t => {
  for (const count of [10000, 100000]) {
    const { report, policy } = fixture(t, count)
    assert.equal(requireSimulatorPerformance(report).status, 'passed')
    assert.equal(report.performance.deviceAcceptance, 'not-verified')
    assert.equal(report.performance.baselineSource.reportHash, policy.baselines[count].source.reportHash)
    report.pages.samples.save.fill(report.performance.judgments['page.save'].limitMs + 1)
    assert.equal(simulatorPerformance(report).status,'observed-over-target')
    assert.equal(simulatorPerformance(report).judgments['page.save'].passed,false)
    report.performance = simulatorPerformance(report)
    assert.equal(requireSimulatorPerformance(report).status,'observed-over-target')
    assert.equal(report.performance.timeoutWarnings[0].category,'business-timeout')
  }
})

test('模拟器性能：阈值等值通过，原生/页面/冷启动/内存任一超过均不能伪称达标', t => {
  const { report } = fixture(t)
  for (const metric of ['native.sqlite.save', 'native.files.backup', 'page.save', 'coldStart']) {
    const input = structuredClone(report)
    const limit = input.performance.judgments[metric].limitMs
    const values = metric.startsWith('native.') ? input.native[metric.slice(7)].rawMs :
      metric.startsWith('page.') ? input.pages.samples[metric.slice(5)] : input.cold.samples
    values.fill(limit)
    assert.equal(simulatorPerformance(input).status, 'passed')
    values.fill(limit + 1)
    assert.equal(simulatorPerformance(input).status,'observed-over-target')
    assert.equal(simulatorPerformance(input).judgments[metric].passed,false)
  }
  const input = structuredClone(report)
  const limit = input.performance.judgments.memory.limitBytes
  input.memory.samples.forEach(sample => {
    sample.appBytes = limit / 2
    sample.webBytes = limit / 2
  })
  input.memory.peakBytes = limit
  assert.equal(simulatorPerformance(input).status, 'passed')
  input.memory.samples[0].appBytes++
  input.memory.peakBytes++
  assert.equal(simulatorPerformance(input).status, 'failed')
})

test('模拟器性能：拒绝不可比环境、缺采样、坏指标、规模串用及伪造旧成功', t => {
  const { report } = fixture(t)
  for (const mutate of [
    p => {
      p.receipt.hardware.model = 'other'
    },
    p => {
      p.receipt.environment.runtime = 'other'
    },
    p => {
      p.receipt.count = 100000
    },
    p => {
      p.phase = 'native'
    },
    p => {
      delete p.native['sqlite.save']
    },
    p => {
      p.native['sqlite.save'].rawMs = [1]
    },
    p => {
      p.pages.samples.save = []
    },
    p => {
      p.pages.samples.save[0] = NaN
    },
    p => {
      p.cold.samples.pop()
    },
    p => {
      p.pages.correctness = false
    },
    p => {
      p.pages.crashed = true
    },
    p => {
      p.memory.samples[0].webBytes = 0
    },
    p => {
      p.memory.peakBytes++
    },
    p => {
      delete p.performance
    },
    p => {
      p.performance.scope = 'physical-device'
    },
    p => {
      p.pages.samples.save.fill(60000)
    },
  ]) {
    const input = structuredClone(report)
    mutate(input)
    assert.throws(() => requireSimulatorPerformance(input))
  }
  const expanded = fixture(t, 100000).report
  expanded.pages.crashed = true
  assert.throws(() => simulatorPerformance(expanded), /稳定性/)
  for (const mutate of [
    p => { p.timingMultiplier = 0 },
    p => { p.timingFloorMs = NaN },
    p => { p.memoryMultiplier = -1 },
    p => { delete p.baselines['10000'].source.reportHash },
  ]) {
    const policy = simulatorPerformancePolicy()
    mutate(policy)
    assert.throws(() => simulatorPerformance(report, policy), /基线无效/)
  }
})

test('模拟器性能：判据变更使规模证据失效，不扩大无关页面和 SQLite 的输入', t => {
  const base = path.join(repository, '.local/ios/tmp/ai-agent')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'simulator-input-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = 'config/ios-simulator-performance.json'
  fs.mkdirSync(path.join(root, 'config'))
  fs.writeFileSync(path.join(root, file), JSON.stringify(simulatorPerformancePolicy()))
  const swift = 'app/ios/App/UITests/DictionaryTouchTests.swift'
  fs.mkdirSync(path.dirname(path.join(root, swift)), { recursive: true })
  fs.copyFileSync(path.join(repository, swift), path.join(root, swift))
  const suites = [
    { kind: 'scenario', scenario: 'scale-10000' },
    { kind: 'scenario', scenario: 'scale-100000' },
    { kind: 'ui', case: 'DictionaryUITests/DictionaryTouchTests/test54InternalSnapshotRecovery' },
    { kind: 'full', mode: 'ios-smoke' },
  ]
  const before = suites.map(suite => suiteMeasurement(root, suite))
  fs.appendFileSync(path.join(root, file), '\n')
  const after = suites.map(suite => suiteMeasurement(root, suite))
  assert.notEqual(before[0], after[0])
  assert.notEqual(before[1], after[1])
  assert.equal(before[2], after[2])
  assert.equal(before[3], after[3])
})
