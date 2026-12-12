import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { synchronizeVersion, prepareRelease } from './lib/ios-release.mjs'
import { verifyReleaseArchive } from './lib/ios-release.mjs'
import fs from 'node:fs'
import { installDevelopmentBuild, installReviewCandidate, recordManualAcceptance, readInstallation } from './lib/ios-manual-acceptance.mjs'
import { loadSigner } from './lib/ios-local-signing.mjs'
import { renewalReclamation } from './lib/ios-renewal-cleanup.mjs'
import { execFileSync } from 'node:child_process'
import { maintainArtifacts, leaseArtifact, leaseArtifactInputs, registerArtifact, releaseArtifact } from './lib/ios-artifacts.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const signer = () => {
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8', timeout: 10000 }).trim()
  return JSON.parse(fs.readFileSync(path.join(common, 'codex/local-gate.json'), 'utf8')).signer
}


let commandLock, ownsLock = false
const cacheLeases = []
try {
  const command = process.argv[2]
  const development = command === 'dev-build' || command === 'dev-install'
  if (development || ['prepare', 'archive', 'candidate', 'install', 'accept', 'promote', 'retain-renewal'].includes(command)) {
    if (process.env.GITHUB_ACTIONS === 'true') throw new Error('远端不执行版本准备、本机签名、安装、人工登记或发布归档。')
    commandLock = path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock')
    fs.mkdirSync(path.dirname(commandLock), { recursive: true, mode: 0o700 })
    fs.mkdirSync(commandLock)
    ownsLock = true
    fs.writeFileSync(path.join(commandLock, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 })
    if (development || command === 'candidate') for (const relative of ['.local/ios/DerivedData', '.local/ios/SourcePackages']) {
      if (!fs.existsSync(path.join(root, relative))) {
        fs.mkdirSync(path.join(root, relative), { recursive: true })
        cacheLeases.push(registerArtifact(root, relative, { kind: 'cache' }))
      } else {
        const id = leaseArtifact(root, relative)
        if (id) cacheLeases.push(id)
      }
    }
    // Install/accept/promote must protect their exact input before daily/low-space gc.
    // Formal releases and legacy candidates are not adopted into the registry.
    if (['install', 'accept', 'promote', 'archive', 'retain-renewal'].includes(command) && process.argv[3])
      cacheLeases.push(...leaseArtifactInputs(root, [path.relative(root, path.resolve(process.argv[3]))]))
    if (['promote', 'archive'].includes(command) && process.argv[5] === '--final' && process.argv[6])
      cacheLeases.push(...leaseArtifactInputs(root, [path.relative(root, path.resolve(process.argv[6]))]))
    if (command !== 'prepare') {
      try { await maintainArtifacts(root) }
      catch (error) { console.error('产物维护未完成，保护对象保留：' + error.message) }
    }
  }
  if (['prepare', 'check'].includes(command) && process.argv.length === 3)
    console.log(JSON.stringify(synchronizeVersion(root, command === 'prepare')))
  else if (command === 'prepare') {
    const args = process.argv.slice(3), options = {}
    for (let index = 0; index < args.length; index += 2) {
      const name = args[index]
      if (!['--type', '--from'].includes(name) || options[name.slice(2)] !== undefined || !args[index + 1])
        throw new Error('prepare 参数无效或重复；使用 --type patch|minor [--from VERSION/BUILD]。')
      options[name.slice(2)] = args[index + 1]
    }
    console.log(JSON.stringify(prepareRelease(root, options)))
  } else if (command === 'verify' && process.argv.length === 4) {
    const directory = path.resolve(process.argv[3])
    const reclamation = renewalReclamation(root, path.relative(root, directory))
    if (reclamation) {
      console.log(JSON.stringify({ ...reclamation, status: 'renewal-' + reclamation.state, installable: false }))
    } else {
      const manifest = verifyReleaseArchive(directory)
      console.log(JSON.stringify({
        status: 'integrity-verified', artifactId: manifest.artifactId, version: manifest.version, build: manifest.build,
        profileExpiresAt: manifest.profileExpiresAt, signatureExpired: Date.parse(manifest.profileExpiresAt) <= Date.now(), finalDelivery: manifest.finalDelivery
      }))
    }
  } else if (command === 'retain-renewal' && process.argv.length === 4) {
    const { retainSignatureRenewal } = await import('./lib/ios-signature-maintenance.mjs')
    console.log(await retainSignatureRenewal(root, process.argv[3]))
    const cleanup = await maintainArtifacts(root, { force: true })
    if (cleanup.errors?.length) {
      console.error('续签已归档，产物回收未完成：' + cleanup.errors.map(item => item.error).join('；'))
      process.exitCode = 1
    }
  } else if (development || command === 'candidate') {
    const args = process.argv.slice(3), options = {}
    for (let index = 0;index < args.length;index += 2) {
      const name = args[index].replace(/^--/, '')
      if (!['team', 'device', 'signing'].includes(name) || options[name] || !args[index + 1]) throw new Error(command + ' 参数无效或重复。')
      options[name] = args[index + 1]
    }
    const { buildRelease } = await import('./lib/ios-release-build.mjs')
    const directory = await buildRelease(root, { ...options, stage: development ? 'worktree' : 'candidate' })
    console.log(directory)
    // 开发安装只接收本轮刚签出的包，不能指定旧目录或转成验收候选。
    if (command === 'dev-install') {
      const s = signer()
      console.log(await installDevelopmentBuild(root, directory, s, loadSigner(s)))
    }
  } else if (command === 'install' && process.argv.length === 4) {
    const s = signer()
    console.log(await installReviewCandidate(root, path.resolve(process.argv[3]), s, loadSigner(s)))
  } else if (command === 'accept' && process.argv.length === 6) {
    const s = signer(), installation = readInstallation(path.resolve(process.argv[5]), { [s.keyId]: s.publicKey })
    const feedback = JSON.parse(fs.readFileSync(path.resolve(process.argv[4]), 'utf8'))
    console.log(recordManualAcceptance(root, path.resolve(process.argv[3]), feedback, installation, s, loadSigner(s)).payload.result)
  } else if (['promote', 'archive'].includes(command) && process.argv.length === 7 &&
      /^[1-9]\d*$/.test(process.argv[4]) && process.argv[5] === '--final') {
    const s = signer(), { promoteCandidate } = await import('./lib/ios-release-build.mjs')
    console.log(promoteCandidate(root, path.resolve(process.argv[3]), process.argv[4], { [s.keyId]: s.publicKey }, undefined,
      { finalDirectory: path.resolve(process.argv[6]) }))
  } else throw new Error('用法：release:ios -- prepare [--type patch|minor [--from VERSION/BUILD]]|check|verify DIRECTORY|candidate|dev-build|dev-install --team TEAM --device UDID --signing personal|development|ad-hoc|install DIRECTORY|accept DIRECTORY FEEDBACK_JSON INSTALLATION_JSON|promote DIRECTORY PR_NUMBER --final FINAL_DIRECTORY|retain-renewal MAINTENANCE_DIRECTORY（archive 为 promote 别名，不再重新签名构建）')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  for (const id of new Set(cacheLeases)) {
    try { releaseArtifact(root, id) }
    catch (error) {
      console.error('构建缓存登记收尾失败：' + error.message)
      process.exitCode ||= 1
    }
  }
  if (ownsLock) fs.rmSync(commandLock, { recursive: true })
}
