import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { controlInputs } from '../../lib/ios-verification.mjs'
import { registerArtifact } from '../../lib/ios-artifacts.mjs'

const day = 86400000

export function artifactFixture(t) {
  // Quota cases control their own pressure; the host's unrelated disk usage is not a test input.
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 100 * 1024 ** 3, bsize: 1 }))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-artifacts-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (relative, text = 'artifact') => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file
  }
  write('config/ios-artifacts.json', fs.readFileSync('config/ios-artifacts.json'))
  const file = write('.local/ios/tmp/ai-agent/ios-command.lock/owner.json', JSON.stringify({ pid: process.pid }))
  const managed = (name, options = {}) => {
    const relative = '.local/ios/tmp/ai-agent/ios-check-' + name
    write(relative + '/test.log')
    const id = registerArtifact(root, relative, { kind: 'log', active: false, ...options })
    const index = path.join(root, '.local/ios/maintenance/artifacts.json'), data = JSON.parse(fs.readFileSync(index))
    data.records.find(r => r.id === id).usedAt -= 30 * day
    fs.writeFileSync(index, JSON.stringify(data))
    return { id, relative, directory: path.join(root, relative) }
  }
  return { root, write, managed, lock: file }
}

export function hashableProject(p) {
  const directories = ['app/src', 'app/native-tests', 'app/test-support', 'app/ios/App', 'scripts/lib', 'scripts/tests']
  for (const relative of directories) fs.mkdirSync(path.join(p.root, relative), { recursive: true })
  for (const relative of [...controlInputs, 'app/package.json', 'app/package-lock.json', 'app/capacitor.config.ts',
    'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs'])
    if (!fs.existsSync(path.join(p.root, relative))) p.write(relative, 'controlled source input')
  p.write('scripts/tests/ios-controlled.test.mjs', '// controlled fixture')
  p.write('config/ios-ci.json', '{}')
}
