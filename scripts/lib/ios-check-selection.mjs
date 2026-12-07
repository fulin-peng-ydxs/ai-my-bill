import { createRequire } from 'node:module'
import { dependencyUsage } from './ios-dependency-usage.mjs'
import { moduleLoads } from './ios-dependency-loaders.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))

/** Only test-source/config and proven test-only dependency changes qualify. Mixed,
 * missing or unknown inputs retain common; both sides protect removed consumers.
 */
export function testOnlyAppChanges(files, changes, root, dependencies) {
  const app = files.filter(file => file.startsWith('app/'))
  if (!app.length || !root || !changes || files.some(file => !file.startsWith('app/') && !/\.md$/i.test(file)) ||
      app.some(file => !changes.has(file) ||
      !(/^app\/src\/.*\.spec\.ts$/.test(file) || file === 'app/vitest.config.ts' || dependencies.get(file) === true))) return false
  const targets = app.filter(file => !dependencies.has(file))
  // Dependency-only changes can also alter copied assets, so they need the same
  // file-consumer proof even when no test source/config file changed.
  return ['before', 'after'].every(side => {
    const usage = dependencyUsage({ root, changes, side, fileScope: true })
    return usage.files !== null && targets.every(file => !usage.files.has(file))
  })
}

/** The first platform refinement only covers existing, explicitly common-only
 * test files. New imports/loaders, platform branches and unknown syntax stay dual.
 */
export function linuxOnlyToolTest(r, file, change) {
  if (!r.commonOnlyScriptFiles?.includes(file) || !change || change.before == null || change.after == null) return false
  try {
    const ts = require('typescript')
    const imports = source => {
      if (/platform|darwin|libproc|\/bin\/(?:zsh|bash)|\buname\b|\bglob(?:Sync)?\b|\beval\b|\bFunction\s*\(/i.test(source)) throw new Error('平台或未知执行。')
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      if (tree.parseDiagnostics.length) throw new Error('测试语法未知。')
      return [...moduleLoads(ts, tree, { format: 'module' }),
        ...ts.preProcessFile(source, true, true).importedFiles.map(item => item.fileName)].sort()
    }
    return JSON.stringify(imports(change.before)) === JSON.stringify(imports(change.after))
  } catch { return false }
}
