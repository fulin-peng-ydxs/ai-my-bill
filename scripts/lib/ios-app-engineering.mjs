import fs from 'node:fs'
import path from 'node:path'
import { appTestCommands, appTestReports, assertAppTestReports } from './ios-app-test-checks.mjs'
import { assertRetiredInputs } from './ios-retirement.mjs'
import { assertTerminalRecord } from './ios-evidence-terminal.mjs'

export const engineeringReports = ['app-build.log', 'probe-build.log', 'resources.log', 'retirement.log', 'retirement.json',
  'app-build.json', 'probe-build.json', 'resources.json',
  'app-build-terminal.json', 'probe-build-terminal.json', 'resources-terminal.json',
  ...appTestReports.filter(file => file !== 'typecheck.log')]

/** Same production/type/probe commands as common, without the complete tool
 * phase. The native:sync build already includes both typecheck projects.
 */
export function engineeringCommands(directory) {
  return [
    ...appTestCommands(directory).slice(1),
    [process.execPath, ['scripts/lib/ios-retirement.mjs', path.join(directory, 'retirement.json')], 'retirement.log']
  ]
}

export function assertEngineeringReports(root, directory, receipt) {
  if (engineeringReports.some(file => !receipt.reports.some(report => report.path === file))) throw new Error('App 工程原件缺失。')
  const compilers = ['app-build', 'probe-build', 'resources'].map(name => {
    const original = receipt.reports.filter(report => report.role === name && report.primary)
    const logs = receipt.reports.filter(report => report.role === name && report.origin?.endsWith('/check.log'))
    if (original.length !== 1 || logs.length !== 1 ||
        !fs.readFileSync(path.join(directory, original[0].path)).equals(fs.readFileSync(path.join(directory, name + '.json'))) ||
        !fs.readFileSync(path.join(directory, logs[0].path)).equals(fs.readFileSync(path.join(directory, name + '.log'))))
      throw new Error('App 工程与受管编译/资源原件不一致。')
    const result = JSON.parse(fs.readFileSync(path.join(directory, name + '.json'), 'utf8'))
    const terminal = JSON.parse(fs.readFileSync(path.join(directory, name + '-terminal.json'), 'utf8'))
    assertTerminalRecord(terminal, result, result, 'debug check', { requireCleanup: true })
    const run = '.local/ios/tmp/ai-agent/' + original[0].origin?.replace(/\/result\.json$/, '')
    if (terminal.check?.run !== run || terminal.check.name !== name || terminal.check.inputHash !== result.inputHash ||
        terminal.check.compilerInput !== result.compilerInput || terminal.startedAt < receipt.startedAt ||
        terminal.finishedAt > (receipt.completedAt ?? Date.now())) throw new Error('App 工程命令终态或归属不符。')
    const args = name === 'resources' ? ['scripts/verify-ios-resources.mjs'] :
      ['--prefix', 'app', 'run', name === 'app-build' ? 'native:sync' : 'probe:bundle']
    if (result.status !== 'passed' || result.scope !== 'partial' || result.check !== name || result.command?.exit !== 0 ||
        !/^[a-f0-9]{64}$/.test(result.inputHash ?? '') || JSON.stringify(result.command.args) !== JSON.stringify(args) ||
        !/^[a-f0-9]{64}$/.test(result.compilerInput ?? '')) throw new Error('App 工程缺少受管编译/资源原件。')
    return result.inputHash
  })
  if (new Set(compilers).size !== 1) throw new Error('App 工程编译输入不一致。')
  // Keep the actual source boundary outside a broad tool-test invocation.
  if (JSON.stringify(JSON.parse(fs.readFileSync(path.join(directory, 'retirement.json'), 'utf8'))) !== JSON.stringify(assertRetiredInputs(root)))
    throw new Error('App 退役门禁范围不符。')
  assertAppTestReports(root, directory, receipt, { typecheck: 'app-build.log' })
}
