import fs from 'node:fs'
import path from 'node:path'
import { digest } from './ios-ci-plan.mjs'
import { readEvidenceResult, evidenceRoot } from './ios-verification.mjs'
import { assertEvidenceTerminal } from './ios-evidence-terminal.mjs'
import { checkDefinition } from './ios-checks.mjs'

/** Standalone source checks can repair a compiler failure without rerunning any UI.
 * Consume the real command, stage log and successful outer invocation at the exact current input.
 * Missing/incomplete outer cleanup cannot establish a compiler repair or full-retry precondition.
 */
export function standaloneCompilerProofs(root, currentInput, environment) {
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return []
  const base = evidenceRoot(root)
  if (!fs.existsSync(base)) return []
  const names = fs.readdirSync(base).filter(name => /^ios-check-[A-Za-z0-9]+$/.test(name))
  if (names.length > 10000) throw new Error('局部工程检查超过受管上限。')
  return names.flatMap(name => {
    try {
      const run = path.join(base, name)
      const header = JSON.parse(fs.readFileSync(path.join(run, 'result.json'), 'utf8'))
      const { result } = readEvidenceResult(root, run, currentInput,
        header.environment && environment ? JSON.stringify(environment) : undefined)
      if (!['app-build', 'probe-build', 'resources', 'native-build'].includes(result.check) || result.cancelled || result.failure ||
          !Number.isSafeInteger(result.ownerPid) || result.ownerPid <= 1 ||
          !Number.isSafeInteger(result.startedAt) || result.startedAt <= 0 || result.startedAt > result.completedAt) return []
      const terminal = assertEvidenceTerminal(root, result, result, 'debug check', { requireCleanup: true })
      if (terminal.check?.run !== path.relative(root, run) || terminal.check.name !== result.check ||
          terminal.check.inputHash !== currentInput) return []
      const definition = checkDefinition(root, run, result.check, result.options)
      const stages = {}
      for (const timing of result.timings ?? []) {
        if (timing.status !== 'passed' || timing.stage !== definition.stage ||
            timing.log !== path.join(run, 'check.log') || !Number.isSafeInteger(timing.startedAt) ||
            timing.startedAt < result.startedAt || !Number.isSafeInteger(timing.finishedAt) ||
            timing.finishedAt < timing.startedAt || timing.finishedAt > result.completedAt) continue
        for (const key of timing.coverage ?? []) if (definition.coverage.includes(key) &&
            /^(?:check\/(?:app-build|probe-build|resources\/source)|native-build\/DictionaryTouch\/Release)$/.test(key)) stages[key] = timing.startedAt
      }
      if (!Object.keys(stages).length) return []
      const log = path.join(run, 'check.log')
      if (fs.realpathSync(log) !== log || !fs.lstatSync(log).isFile() || fs.statSync(log).size > 16 * 1024 * 1024) return []
      const rawLog = fs.readFileSync(log)
      return [{ status: 'passed', input: result.inputHash, stages, run: path.relative(root, run),
        completedAt: result.completedAt, reportHash: digest([result, digest(rawLog), digest(terminal)]),
        evidence: { run, result } }]
    } catch { return [] } // Invalid positives are isolated; durable failed checks remain in the failure ledger.
  })
}

/** Already verified complete results can share source-only checks; no App install or data phase is shared. */
export function compilerStageRepairs(failure, verified, currentInput) {
  const remaining = { ...failure.failureTimes }
  const repairs = [...failure.repairs]
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return failure
  for (const [target, time] of Object.entries(remaining)) {
    if (!/^(?:check\/(?:app-build|probe-build|resources\/source)|native-build\/DictionaryTouch\/Release)$/.test(target)) continue
    const proof = verified.find(p => p.status === 'passed' && p.input === currentInput &&
      Number.isSafeInteger(p.stages[target]) && p.stages[target] > time && p.stages[target] <= p.completedAt)
    if (!proof) continue
    repairs.push({ target, run: proof.run, startedAt: proof.stages[target], completedAt: proof.completedAt, reportHash: proof.reportHash, sharedCompiler: true })
    delete remaining[target]
  }
  return { ...failure, failureTimes: remaining, repairs }
}
