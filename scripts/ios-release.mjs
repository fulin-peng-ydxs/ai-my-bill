import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { synchronizeVersion } from './lib/ios-release.mjs'
import { verifyReleaseArchive } from './lib/ios-release.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
try {
  const command = process.argv[2]
  if (['prepare', 'check'].includes(command) && process.argv.length === 3)
    console.log(JSON.stringify(synchronizeVersion(root, command === 'prepare')))
  else if (command === 'verify' && process.argv.length === 4) {
    const manifest = verifyReleaseArchive(path.resolve(process.argv[3]))
    console.log(JSON.stringify({
      status: 'integrity-verified', artifactId: manifest.artifactId, version: manifest.version, build: manifest.build,
      profileExpiresAt: manifest.profileExpiresAt, signatureExpired: Date.parse(manifest.profileExpiresAt) <= Date.now(), finalDelivery: manifest.finalDelivery
    }))
  } else if (command === 'archive') {
    const args = process.argv.slice(3), options = {}
    for (let index = 0;index < args.length;index += 2) {
      const name = args[index].replace(/^--/, '')
      if (!['pr', 'team', 'device', 'signing'].includes(name) || options[name] || !args[index + 1]) throw new Error('archive 参数无效或重复。')
      options[name] = args[index + 1]
    }
    const { buildRelease } = await import('./lib/ios-release-build.mjs')
    console.log(await buildRelease(root, options))
  } else throw new Error('用法：release:ios -- prepare|check|verify DIRECTORY|archive --pr NUMBER --team TEAM --device UDID --signing personal|development|ad-hoc')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
