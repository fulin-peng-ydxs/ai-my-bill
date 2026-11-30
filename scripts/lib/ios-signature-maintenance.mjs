import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { verifyReleaseArchive, archiveFiles } from './ios-release.mjs'
import { hashPaths } from './ios-debug.mjs'
import { writeJson } from './ios-verification.mjs'
import { productionIdentity } from './ios-manual-acceptance.mjs'
import { verifySignedApplication } from '../ios-signing-check.mjs'
import { recordInstalledApplication } from './ios-renewal-cleanup.mjs'
import { assertArtifactSpace, registerArtifact, finishArtifact, publishArtifact,
  releaseArchivedArtifact } from './ios-artifacts.mjs'

const read = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 1024 * 1024)
    throw new Error('续签收尾材料必须为受管普通文件。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })

/** A closeout archives already installed signing-only bytes, never invents human acceptance.
 * Production content and the original delivered archive must match; diagnostics retain original bytes.
 */
export async function retainSignatureRenewal(root, input, {
  inspect = verifySignedApplication,
  production = revision => productionIdentity(root, revision).input
} = {}) {
  const run = path.resolve(root, input), relative = path.relative(root, run)
  if (!/^\.local\/ios\/tmp\/ai-agent\/ios-command-[A-Za-z0-9]+$/.test(relative) || fs.realpathSync(run) !== run)
    throw new Error('续签收尾只接受本项目的独立维护目录。')
  const prior = path.join(run, 'renewal-closeout.json')
  const intentFile = path.join(run, 'renewal-closeout-intent.json')
  const complete = async (archive, artifactHash) => {
    const manifest = verifyReleaseArchive(archive)
    if (manifest.artifactHash !== artifactHash || manifest.stage !== 'signature-maintenance' ||
        manifest.maintenance?.sourceDirectory !== relative ||
        !path.relative(root, archive).startsWith('.local/ios/releases/')) throw new Error('续签归档已变化。')
    const app = path.join(run, 'App.app')
    if (fs.existsSync(app) && hashPaths(app, ['.']) !== artifactHash)
      throw new Error('维护目录 App 已变化，拒绝删除。')
    const indexFile = path.join(root, '.local/ios/maintenance/signature-renewals.json')
    const index = fs.existsSync(indexFile) ? read(indexFile) : { schema: 1, records: [] }
    if (index.schema !== 1 || !Array.isArray(index.records)) throw new Error('续签维护索引无效。')
    if (!index.records.some(row => row.archive === path.relative(root, archive))) {
      if (index.records.length >= 10000) throw new Error('续签维护索引达到上限，原记录保留。')
      writeJson(indexFile, { schema: 1, records: [...index.records, { archive: path.relative(root, archive),
        artifactHash, version: manifest.version, build: manifest.build,
        profileExpiresAt: manifest.profileExpiresAt, kind: 'signature-maintenance', businessAcceptance: 'not-performed' }] })
    }
    const candidate = read(path.join(archive, 'candidate.json'))
    const installation = read(path.join(archive, 'maintenance/maintenance-installation.json'))
    const readiness = read(path.join(archive, 'maintenance/readiness-observation.json'))
    recordInstalledApplication(root, { kind: 'renewal', archive: path.relative(root, archive), deviceId: candidate.deviceId, appId: candidate.appId, artifactHash,
      startedAt: Date.parse(installation.startedAt), confirmedAt: Date.parse(readiness.observedAt) })
    if (!fs.existsSync(prior)) write(prior, { schema: 1, archive: path.relative(root, archive), artifactHash })
    await releaseArchivedArtifact(root, relative, archive)
    if (fs.existsSync(app)) fs.rmSync(app, { recursive: true })
    return archive
  }
  if (fs.existsSync(prior)) {
    const record = read(prior)
    return complete(path.resolve(root, record.archive), record.artifactHash)
  }
  if (fs.existsSync(intentFile)) {
    const intent = read(intentFile), archive = path.resolve(root, intent.archive)
    const pending = path.resolve(root, intent.pending)
    if (!/^\.local\/ios\/releases\/[a-f0-9]{40}\/[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]*-(?:personal|development|ad-hoc)\/[a-f0-9-]{36}$/.test(intent.archive) ||
        !/^\.local\/ios\/candidates\/[a-f0-9]{40}\/[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]*-(?:personal|development|ad-hoc)\/\.pending-[a-f0-9-]{36}$/.test(intent.pending))
      throw new Error('续签发布意图路径无效。')
    const manifest = verifyReleaseArchive(fs.existsSync(archive) ? archive : pending)
    if (manifest.artifactHash !== intent.artifactHash || manifest.maintenance?.sourceDirectory !== relative)
      throw new Error('续签发布意图与包不符。')
    if (!fs.existsSync(archive)) fs.renameSync(pending, archive)
    publishArtifact(root, intent.artifact, intent.archive, { resume: true })
    return complete(archive, intent.artifactHash)
  }
  const renewal = read(path.join(run, 'signature-renewal.json'))
  const original = path.resolve(root, renewal.originalArtifact ?? '')
  const originalRelative = path.relative(root, original)
  if (!/^\.local\/ios\/releases\/[a-f0-9]{40}\//.test(originalRelative))
    throw new Error('续签原包不属于本项目归档。')
  const before = verifyReleaseArchive(original), old = read(path.join(original, 'candidate.json'))
  const installation = read(path.join(run, 'maintenance-installation.json'))
  const receipt = read(path.join(run, 'device-install.json'))
  const readiness = read(path.join(run, 'readiness-observation.json'))
  const app = path.join(run, 'App.app')
  const installed = receipt.result?.installedApplications
  const target = installed?.length === 1 && installed[0]
  const args = receipt.info?.arguments
  const observedAt = Date.parse(readiness.observedAt)
  if (renewal.kind !== 'signature-maintenance' || renewal.originalArtifactHash !== before.artifactHash ||
      renewal.productionInput !== old.productionInput || production() !== old.productionInput ||
      production(old.source.commit) !== old.productionInput ||
      !isDeepStrictEqual(renewal.source, old.source) ||
      renewal.appId !== old.appId || renewal.version !== old.version || renewal.build !== old.buildVersion ||
      renewal.app !== app || hashPaths(app, ['.']) !== renewal.artifactHash ||
      installation.artifactHash !== renewal.artifactHash || installation.device !== old.deviceId ||
      installation.productionInput !== old.productionInput || installation.uninstalled !== false ||
      !['failed', 'installed', 'launched'].includes(installation.status) ||
      !Number.isFinite(Date.parse(installation.startedAt)) ||
      receipt.info?.outcome !== 'success' || receipt.info.commandType !== 'devicectl.device.install.app' ||
      target?.bundleID !== old.appId || !/^file:\/\/\/private\/var\/containers\/Bundle\/Application\/[A-Fa-f0-9-]+\/App\.app\/$/.test(target?.installationURL ?? '') ||
      !Array.isArray(args) || args.filter(arg => arg === '--device').length !== 1 || args.at(-1) !== app || args[args.indexOf('--device') + 1] !== old.deviceId ||
      readiness.kind !== 'signature-maintenance-readiness' || readiness.status !== 'opened' ||
      !Number.isFinite(observedAt) || observedAt < Date.parse(installation.startedAt) || observedAt > Date.now() ||
      readiness.preview !== 'stopped; View Screen visible' ||
      !readiness.process?.some(p => p.executable === target.installationURL + 'App' && Number.isSafeInteger(p.processIdentifier) && p.processIdentifier > 1))
    throw new Error('续签包、原生产内容、实际安装及打开就绪材料不一致。')
  assertArtifactSpace(root, { release: true, estimateBytes: before.files.reduce((n, f) => n + f.bytes, 0) })
  const id = randomUUID(), group = `${old.version}-${old.buildVersion}-${before.signing}`
  const base = path.join(root, '.local/ios/candidates', old.source.commit, group)
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(base) !== base) throw new Error('续签归档路径不能经过链接。')
  const pending = path.join(base, '.pending-' + id)
  fs.mkdirSync(pending, { mode: 0o700 })
  const artifact = registerArtifact(root, path.relative(root, pending), { kind: 'candidate' })
  let published = false
  try {
    fs.cpSync(app, path.join(pending, 'App.app'), { recursive: true, errorOnExist: true, force: false })
    const candidate = { ...old, artifactHash: renewal.artifactHash }
    write(path.join(pending, 'candidate.json'), candidate)
    await inspect(path.join(pending, 'App.app'), candidate, path.join(pending, 'signature.json'), old.source)
    const signature = read(path.join(pending, 'signature.json'))
    if (signature.status !== 'passed' || signature.profileExpiresAt !== renewal.profileExpiresAt ||
        Date.parse(signature.profileExpiresAt) <= Date.now()) throw new Error('续签授权无效或已经到期。')
    const receipts = path.join(pending, 'maintenance')
    fs.mkdirSync(receipts, { mode: 0o700 })
    for (const name of ['signature-renewal.json', 'maintenance-installation.json', 'device-install.json',
      'device-install.log', 'device-launch.json', 'device-launch.log', 'readiness-observation.json']) {
      const source = path.join(run, name)
      if (fs.existsSync(source)) {
        if (fs.realpathSync(source) !== source || !fs.lstatSync(source).isFile()) throw new Error('续签原件不能为链接。')
        fs.copyFileSync(source, path.join(receipts, name), fs.constants.COPYFILE_EXCL)
      }
    }
    const manifest = { ...before, artifactId: id, artifactHash: renewal.artifactHash,
      createdAt: new Date().toISOString(), profileExpiresAt: signature.profileExpiresAt,
      stage: 'signature-maintenance', finalDelivery: false, maintenance: { original: originalRelative,
        originalArtifactHash: before.artifactHash, sourceDirectory: relative,
        businessAcceptance: 'not-performed', installation: 'opened' }, files: archiveFiles(pending) }
    write(path.join(pending, 'release.json'), manifest)
    verifyReleaseArchive(pending)
    if (hashPaths(app, ['.']) !== renewal.artifactHash || production() !== old.productionInput ||
        verifyReleaseArchive(original).artifactHash !== before.artifactHash)
      throw new Error('收尾期间维护包或生产输入变化。')
    const destination = path.join(root, '.local/ios/releases', old.source.commit, group, id)
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 })
    if (fs.realpathSync(path.dirname(destination)) !== path.dirname(destination)) throw new Error('正式制品路径不能经过链接。')
    write(intentFile, { schema: 1, artifact, pending: path.relative(root, pending),
      archive: path.relative(root, destination), artifactHash: renewal.artifactHash })
    fs.renameSync(pending, destination)
    publishArtifact(root, artifact, path.relative(root, destination))
    published = true
    return await complete(destination, renewal.artifactHash)
  } finally {
    if (!published) finishArtifact(root, artifact, { failed: true })
  }
}
