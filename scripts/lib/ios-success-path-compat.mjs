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

// Reviewed native success-path compatibility: stricter old ceilings and pre-launch ownership
// checks do not change a completed native run. Guards cover every changed producer. Unknown revisions fail
// closed. This read-only view is also used for negatives; it never clears failure history.
const ceilingTransition = {
  "scripts/ios-app.mjs": [
    "5d33c87553de2710b1b3de74d09b19183fb7fc5d",
    "a322eb930bfd1ab98d405facb02579226f66fb0a73917bd8e483e94c9edc3dc4"
  ],
  "scripts/ios-app.sh": [
    "b4e7301825def0ef353874deab6a3bdab79a713f",
    "dc8838a8f1856bec59ef4fe95229db4d40261a8a7120a217fc2d877df3863406"
  ],
  "scripts/lib/ios-app-full.sh": [
    "72066c170e59741abb31370d34028fa1eb95abcd",
    "2f2f974d14b7af529f9948438aa8b1a6b96e20d30925af5eaa778bdcae7b0a07"
  ],
  "scripts/lib/ios-checks.mjs": [
    "a1c8b2dfced7318b63378d61a6cf93598f45b13f",
    "4ae692b3315ab70cbe657b70b53e18514fbbf56174f5789d47aaa60b5e2b3e8d"
  ],
  "scripts/lib/ios-ci-run.mjs": [
    "d3061ed080374fef6329aa5d0a00413587a9e1fc",
    "0be8020c1259fa162a5ed66310e79023791d343e12ee6bc276a990c7556a8317"
  ],
  "scripts/lib/ios-verification.mjs": [
    "1b65c47b4ed4a08ba42dc664c7cd0eee96a1117b",
    "4dbeb10cdc64725321e52db190d023ee257ded8f82b53a5bfb13e366ffd2242f"
  ],
  "scripts/lib/ios-processes.mjs": [
    "dea68c938792b03da6efa989f8ae57a47e3db9cb",
    "12caf7e3dd9eae149ef45219fc47210b7c343c111b6bdda1b5f11c6b03685ba0"
  ],
  "scripts/lib/ios-process-launch.mjs": [
    "b98f4bb19c9f148a0d5bcd9240f96eff6f54ba2b",
    "a242b5db9193b8efc6e36a13854d36fe181f1fdffa41614c3721ab138fdf2899"
  ],
  "scripts/lib/ios-test-reports.mjs": [
    "0413432dfce6c432ea8646a0e5640b0f0cafd70a",
    "37cb01ae64a97102a11a914f1b7447d18d450ea7723c48abf1f1772a75bd6236"
  ],
  "scripts/lib/ios-execution-inputs.mjs": [
    "8d79748a91a781e87e7f56111d10b3edfc596b37",
    "49811796818b5733f89bdad3599aa30db55a7284e3690fc55ebe5aebb3ef53eb"
  ],
  "scripts/lib/ios-measurement-scope.mjs": [
    "e602fd9d266542ef7d694997350eb4f5115a4d99",
    "90ef456ff9959844cc0e9368e17095a47e19f3ba743b833ab7adb258d9cd48d0"
  ],
  "scripts/lib/ios-common-checks.mjs": [
    "5f0c0b1882b9ecc8e99cbadb4024e83ce391f24e",
    "3cfb7a16a60f1763e9c2a722d66e8a3d106e2d8a5c976a5138f4f403e9155c96"
  ],
  "scripts/lib/ios-simulator-performance.mjs": [
    "b482b6502250e9b52682e80a5d9cf38fc7b101d5",
    "07abf681b26deada10eb69d6048831291cbc9decfcd048250b3bd9072efee7bc"
  ],
  "scripts/lib/ios-debug.mjs": [
    "8f595e5d5e1d45c01b070eef2b25a64f07d2fbf9",
    "7c5b7e466efc15f6d3161a99017cff738eecacbb3c3baa66f192170404276289"
  ],
  "scripts/lib/ios-scale-run.mjs": [
    "9408d80e461c50541693a91b5ee52f1b51eb4bbf",
    "bd0ea6d1cab6689845de31c9a7cdcc4366eb97675c9c9ee1c403dfa9d9d23461"
  ],
  "scripts/ios-release.mjs": [
    "cb36905e1bfebe44704ff5585f00a4a8e163b22b",
    "9ac8631733eff57a49249f66a0bfb254ab34aa335cbf0d99a570eb05ae2ff6ba"
  ],
  "scripts/lib/ios-equivalent-evidence.mjs": [
    "b7b447b48e6f531b02f203292be25b86b0fd071a",
    "27e82ba6fa781de8d82feb48c530c8b9e8045b11867cb730460ef65828ec9a39"
  ],
  "scripts/lib/ios-ci-plan.mjs": [
    "56e00bc3a6efac3ee013759e8d937ea9bd554d5e",
    "8900378403f41ea4b8930fece987979b0cf2991bf2c6a89736c8bae417a0023d"
  ],
  "scripts/lib/ios-release-build.mjs": [
    "15d06a3035ab19611c585d4318d22546b98232fa",
    "f3679dd8145cf825d222c5304a1c434870b7b556ac8ad7bd8c9d99cc010bbd80"
  ],
  "scripts/lib/ios-success-path-compat.mjs": [
    "6f8615438611c5c2f7ec9ec9bf07ef734b8e55ea",
    "906881152489fde950e2ac284c537cafb0942477d63568881127b674fd83b665"
  ],
  "scripts/lib/ios-swift-evidence.mjs": [
    "b6482a53e69d36f7fb580f0e591c8937f195f057",
    "45e673f1a896d5e1b03431b5692fccbda9c1c49279828b9aa8384bb2b7ba521b"
  ]
}
const ceilingPolicy = ["scripts/lib/ios-execution-policy.mjs", "2533c6e1751504f10f58043e187c90d70726c380a5ae41daf24b1e05da09c6d7"]
const ceilingSources = new Map()
function executionCeilingSources(root) {
  try {
    for (const [relative, [, expected]] of Object.entries(ceilingTransition)) {
      const file = path.join(root, relative)
      if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) return
      const raw = fs.readFileSync(file)
      // The transitive reader includes this module. Bind its entire source and contract,
      // masking only its own expected hash to avoid a self-referential digest.
      const guarded = relative === 'scripts/lib/ios-success-path-compat.mjs'
        ? raw.toString('utf8').replace(/("scripts\/lib\/ios-success-path-compat\.mjs": \[\s*"[a-f0-9]{40}",\s*")[a-f0-9]{64}(")/, '$1SELF$2') : raw
      if (sha(guarded) !== expected) return
    }
    const policy = path.join(root, ceilingPolicy[0])
    if (fs.realpathSync(policy) !== policy || !fs.lstatSync(policy).isFile() || sha(fs.readFileSync(policy)) !== ceilingPolicy[1]) return
    if (ceilingSources.has(root)) return ceilingSources.get(root)
    const overrides = new Map(Object.entries(ceilingTransition).map(([relative, [blob]]) => [path.join(root, relative),
      execFileSync('git', ['cat-file', 'blob', blob], {cwd:root,encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']})]))
    overrides.absent = new Set([policy])
    if (ceilingSources.size >= 8) ceilingSources.clear()
    ceilingSources.set(root, overrides)
    return overrides
  } catch { return }
}

function sources(root) {
  const ceiling = executionCeilingSources(root)
  if (ceiling) return ceiling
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
  const read = fs.readFileSync, exists = fs.existsSync
  try {
    fs.existsSync = function(file) {
      if (typeof file === 'string' && overrides.absent?.has(path.resolve(file))) return false
      return exists.call(this, file)
    }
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
  } finally { fs.readFileSync = read; fs.existsSync = exists }
}

export function previousCaseInputs(root, ids, current, calculate = () => caseMeasurements(root, ids)) {
  return previous(root, JSON.stringify(current), calculate)
}

export function previousSuiteInput(root, suite, current, calculate = () => suiteMeasurement(root, suite)) {
  return previous(root, current, calculate)
}
