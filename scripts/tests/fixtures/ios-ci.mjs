import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { createPlan } from '../../lib/ios-ci-plan.mjs'
import { resultsDirectory } from '../../lib/ios-ci-run.mjs'
import { controlInputs } from '../../lib/ios-verification.mjs'
import { swiftLock } from '../../lib/ios-audit.mjs'

const repository = new URL('../../../', import.meta.url).pathname
export async function waitForProcessState(condition) {
  const until = Date.now() + 3500
  while (!condition()) {
    if (Date.now() >= until) throw new Error('controlled process did not reach expected state')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export function isRunningProcess(pid) {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' })
  return result.status === 0 && !result.stdout.trim().startsWith('Z')
}

export function killOwnedGroup(pid, { signal = process.kill, snapshot = () =>
  spawnSync('ps', ['-axo', 'pgid=,stat='], { encoding: 'utf8' }) } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return
  try { signal(-pid, 'SIGKILL') } catch (error) {
    if (error.code === 'ESRCH') return
    if (error.code === 'EPERM') {
      // Darwin can retain an empty/zombie-only group after the asserted exit.
      // Never swallow a permission error for live members or an unknown snapshot.
      const result = snapshot()
      const rows = typeof result.stdout === 'string' ? result.stdout.trim().split('\n').filter(Boolean) : undefined
      if (result.status === 0 && !result.error && rows?.every(row => /^\s*\d+\s+\S+\s*$/.test(row)) &&
          !rows.some(row => {
            const [group, state] = row.trim().split(/\s+/)
            return Number(group) === pid && !state.startsWith('Z')
          })) return
    }
    throw error
  }
}

export function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-ci-test-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root,
      encoding: 'utf8'
    }).trim()
  git('init', '-q')
  git('config', 'user.name', 'fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  write('.gitignore', '.local/\nnode_modules/\n')
  write('scripts/lib/ios-local-partials.mjs', "export { partialMeasurement, registerPartial } from './ios-local-measurement.mjs'\n")
  write('scripts/lib/ios-local-measurement.mjs','export function partialMeasurement() {}\nexport function registerPartial() {}\n')
  write('config/ios-ci.json', fs.readFileSync(path.join(repository, 'config/ios-ci.json'), 'utf8'))
  write(
    'app/ios/App/UITests/DictionaryTouchTests.swift',
    fs.readFileSync(path.join(repository, 'app/ios/App/UITests/DictionaryTouchTests.swift'), 'utf8')
  )
  write('app/ios/App/NativeTests/NativeSqliteTests.swift',
    fs.readFileSync(path.join(repository, 'app/ios/App/NativeTests/NativeSqliteTests.swift'), 'utf8'))
  write('scripts/check-secrets.sh', '#!/bin/sh\nprintf "SECRET_CHECK_EXECUTED\\n"\n')
  write('app/package-lock.json', {
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture' },
      'node_modules/example': { version: '1.0.0' },
      'node_modules/alias': { name: 'real-package', version: '2.0.0' }
    }
  })
  write(swiftLock, {
    version: 3,
    pins: [
      {
        identity: 'swift-example',
        location: 'https://github.com/example/swift.git',
        state: { revision: 'a'.repeat(40), version: '1.2.0' }
      }
    ]
  })
  const commit = () => {
    git('add', '.')
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const base = commit()
  return { root, write, git, commit, base }
}

export function hashableFixture(t) {
  const p = fixture(t)
  for (const name of ['app/src', 'app/native-tests', 'app/test-support', 'app/public'])
    fs.mkdirSync(path.join(p.root, name), { recursive: true })
  for (const file of [...controlInputs, 'app/capacitor.config.ts', 'app/vite.config.ts',
    'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs'])
    if (!fs.existsSync(path.join(p.root, file))) p.write(file, '')
  p.write('app/package.json', { name: 'fixture' })
  return p
}

export function prepare(p, profile = 'secrets', suffix = 'result', range) {
  const plan = createPlan(p.root, profile, range)
  const directory = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-' + suffix, true)
  fs.writeFileSync(path.join(directory, 'ci-plan.json'), JSON.stringify(plan))
  return { plan, directory }
}

export function processFixture(t) {
  const p = fixture(t)
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), { recursive: true })
  p.write('scripts/ios-app.mjs', fs.readFileSync(path.join(repository, 'scripts/ios-app.mjs'), 'utf8'))
  p.write('app/native-tests/scenarios.json', fs.readFileSync(path.join(repository, 'app/native-tests/scenarios.json'), 'utf8'))
  // The real CLI validates the complete input tree before entering its controlled
  // shell. Seed that contract; do not replace or bypass production input checks.
  for (const directory of ['app/src', 'app/test-support', 'scripts/tests'])
    fs.mkdirSync(path.join(p.root, directory), { recursive: true })
  for (const file of [...controlInputs, 'app/package.json', 'app/capacitor.config.ts',
    'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs']) {
    const target = path.join(p.root, file)
    if (fs.existsSync(target)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(path.join(repository, file), target, { recursive: true })
  }
  // Parent and fixture CLI must use the same locked parser for execution-input projections.
  fs.mkdirSync(path.join(p.root,'app/node_modules'),{recursive:true})
  fs.symlinkSync(fs.realpathSync(path.join(repository,'app/node_modules/typescript')),
    path.join(p.root,'app/node_modules/typescript'),'dir')
  fs.mkdirSync(path.join(p.root, 'app/node_modules/@vue'), { recursive: true })
  for (const name of ['compiler-sfc', 'compiler-dom'])
    fs.symlinkSync(fs.realpathSync(path.join(repository, 'app/node_modules/@vue', name)),
      path.join(p.root, 'app/node_modules/@vue', name), 'dir')
  return p
}
