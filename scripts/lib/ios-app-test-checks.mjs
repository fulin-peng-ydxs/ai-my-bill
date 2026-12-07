import fs from 'node:fs'
import path from 'node:path'
import { coverageReport } from './ios-coverage.mjs'

export const appTestReports = ['typecheck.log', 'app-tests.log', 'app-tests.json', 'coverage.log',
  'coverage/coverage-final.json', 'coverage/coverage-summary.json', 'coverage/coverage-proof.json']

/** Keep all tests and same-run coverage; this capability cannot issue common,
 * compiler, native or candidate success, nor accept file/name filters.
 */
export function appTestCommands(directory) {
  const coverage = path.join(directory, 'coverage')
  return [
    ['npm', ['--prefix', 'app', 'run', 'typecheck'], 'typecheck.log'],
    ['npm', ['--prefix', 'app', 'test', '--', '--bail=1', '--reporter=json',
      '--outputFile=' + path.join(directory, 'app-tests.json'), '--coverage', '--maxWorkers=2',
      '--coverage.reportsDirectory=' + coverage], 'app-tests.log'],
    [process.execPath, ['scripts/ios-coverage.mjs', coverage], 'coverage.log']
  ]
}

/** Validate actual test files/assertions and raw counters, including unimported
 * source files. A subset, skipped test, missing report or forged summary fails.
 */
export function assertAppTestReports(root, directory, receipt, { typecheck = 'typecheck.log' } = {}) {
  if (appTestReports.map(file => file === 'typecheck.log' ? typecheck : file).some(file => !receipt.reports.some(report => report.path === file)))
    throw new Error('App 测试检查缺少类型、单测或同次覆盖率原件。')
  const read = file => JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'))
  const report = read('app-tests.json'), files = []
  const walk = directory => {
    for (const name of fs.readdirSync(path.join(root, directory))) {
      const relative = directory + '/' + name, stat = fs.lstatSync(path.join(root, relative))
      if (stat.isSymbolicLink()) throw new Error('App 测试源码不能使用链接。')
      if (stat.isDirectory()) walk(relative)
      else if (name.endsWith('.spec.ts')) files.push(relative)
    }
  }
  walk('app/src')
  const results = report.testResults ?? [], assertions = results.flatMap(item => item.assertionResults ?? [])
  const actual = results.map(item => {
    const file = item.name?.replaceAll('\\', '/') ?? ''
    const index = file.lastIndexOf('/app/src/')
    return index >= 0 ? file.slice(index + 1) : file
  }).sort()
  if (!files.length || JSON.stringify(files.sort()) !== JSON.stringify(actual) ||
      report.success !== true || !(report.numTotalTests > 0) || report.numFailedTests !== 0 || report.numPendingTests !== 0 ||
      report.numPassedTests !== report.numTotalTests || assertions.length !== report.numTotalTests ||
      results.some(item => item.status !== 'passed') || assertions.some(item => item.status !== 'passed'))
    throw new Error('App 单测为空、遗漏文件、失败、跳过或报告不完整。')
  const checked = coverageReport(root, read('coverage/coverage-final.json'), read('coverage/coverage-summary.json'))
  if (JSON.stringify(checked) !== JSON.stringify(read('coverage/coverage-proof.json')))
    throw new Error('App 同次覆盖率原件与回执不符。')
}
