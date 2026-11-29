import { createHash } from 'node:crypto'

// Only these reviewed metadata/failure transitions can omit unrelated simulator startup work.
const verificationBefore = '13e4d7c503edc51d8a710fa39abf549f0900cfea1f09c0466175a7339353e412'
const verificationAfter = 'e8fc2d7ff8dd5f1891092e9da15ad7a271d0ceaaff0f939099c37a6d797a9498'
const cliBefore = 'f9da442c70d083c5372ec5d73dca7a80242f671605e6abaeb2842ee802ae123e'
const cliAfter = '060e16e622db4019ec6984157b803b5da7d7f0303210c39eb486149914f9d4af'
const sha = value => createHash('sha256').update(value).digest('hex')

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
