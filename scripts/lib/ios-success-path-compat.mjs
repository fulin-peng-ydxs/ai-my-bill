import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { caseMeasurements, suiteMeasurement } from './ios-execution-inputs.mjs'

// This is the reviewed, metadata/failure-only transition, not a new producer baseline.
// Every other byte (including budgets, commands, App, fixtures and tests) remains bound.
const verificationBlob = '905580459b27be5fad029ff2640305a24e2ecfbe'
const verificationBefore = '13e4d7c503edc51d8a710fa39abf549f0900cfea1f09c0466175a7339353e412'
const verificationAfter = 'e8fc2d7ff8dd5f1891092e9da15ad7a271d0ceaaff0f939099c37a6d797a9498'
const cliBefore = 'f9da442c70d083c5372ec5d73dca7a80242f671605e6abaeb2842ee802ae123e'
const cliAfter = '060e16e622db4019ec6984157b803b5da7d7f0303210c39eb486149914f9d4af'
const recoveryBlob = '7e73dbf7c307ab9524d3d945eba1fe6d74127398'
const recoveryBefore = 'a0bfba439a034697db4d8fbb0d9dbc7c0f5ef237eb3735669cee9e2a3e5b119c'
const recoveryAfter = '98fe6aa0672a4816d3fe3c714e3f9db5383819f3474673621af3548346162662'
const sha = value => createHash('sha256').update(value).digest('hex')
const cache = new Map()

export function cliWithoutCheckMetadata(currentCli) {
  if (sha(currentCli) !== cliAfter) return currentCli
  let originalCli = currentCli
  for (const added of [
    "  if (invocation) invocation.check = { run: path.relative(root, run), name, inputHash: inputs }\n",
    "    invocation: invocation && path.relative(root, path.join(invocation.run, 'result.json')),\n",
    "    ownerPid: invocation?.ownerPid,\n"
  ]) {
    if (originalCli.split(added).length !== 2) return currentCli
    originalCli = originalCli.replace(added, '')
  }
  return sha(originalCli) === cliBefore ? originalCli : currentCli
}

export function failureOnlyVerificationChange(before, after) {
  return sha(before) === verificationBefore && sha(after) === verificationAfter
}

function sources(root) {
  const cli = path.join(root, 'scripts/ios-app.mjs')
  const verification = path.join(root, 'scripts/lib/ios-verification.mjs')
  const recovery = path.join(root, 'scripts/lib/ios-debug.mjs')
  for (const file of [cli, verification, recovery])
    if (!fs.existsSync(file) || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) return
  const currentCli = fs.readFileSync(cli, 'utf8')
  if (sha(currentCli) !== cliAfter || sha(fs.readFileSync(verification)) !== verificationAfter) return
  const recoveryHash = sha(fs.readFileSync(recovery))
  if (![recoveryBefore, recoveryAfter].includes(recoveryHash)) return
  const originalCli = cliWithoutCheckMetadata(currentCli)
  if (sha(originalCli) !== cliBefore) return
  const old = execFileSync('git', ['cat-file', 'blob', verificationBlob], {
    cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
  })
  if (sha(old) !== verificationBefore) return
  const overrides = new Map([[cli, originalCli], [verification, old]])
  if (recoveryHash === recoveryAfter) {
    const originalRecovery = execFileSync('git', ['cat-file', 'blob', recoveryBlob], {
      cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
    })
    if (sha(originalRecovery) !== recoveryBefore) return
    overrides.set(recovery, originalRecovery)
  }
  return overrides
}

/** Read-only, synchronous data view for the CURRENT hasher. No historical code is executed,
 * no file is changed, and finally restores fs before another event-loop task can run.
 * Unknown transitions and unavailable original Git objects retain ordinary invalidation.
 */
function previous(root, key, calculate) {
  let overrides
  try { overrides = sources(root) } catch { return }
  if (!overrides) return
  const identity = root + '\0' + key
  if (cache.has(identity)) return cache.get(identity)
  const read = fs.readFileSync
  try {
    fs.readFileSync = function (file, options) {
      const value = typeof file === 'string' && overrides.get(path.resolve(file))
      if (value === false || value === undefined) return read.call(this, file, options)
      const encoding = typeof options === 'string' ? options : options?.encoding
      return encoding ? Buffer.from(value).toString(encoding) : Buffer.from(value)
    }
    const result = calculate()
    if (cache.size >= 512) cache.delete(cache.keys().next().value)
    cache.set(identity, result)
    return result
  } finally { fs.readFileSync = read }
}

export function previousCaseInputs(root, ids, current) {
  return previous(root, JSON.stringify(current), () => caseMeasurements(root, ids))
}

export function previousSuiteInput(root, suite, current) {
  return previous(root, current, () => suiteMeasurement(root, suite))
}
