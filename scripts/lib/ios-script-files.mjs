import fs from 'node:fs'
import path from 'node:path'

/** App 工具测试同源自动发现；新增普通用例不再维护调试/完整入口两份文件清单。 */
export function scriptTestFiles(root, scope = 'all', required = []) {
  const files = fs
    .readdirSync(path.join(root, 'scripts/tests'))
    .filter((name) => /^ios-.*\.test\.mjs$/.test(name))
    .sort()
    .map((name) => 'scripts/tests/' + name)
  if (
    !files.length ||
    files.some(
      (file) =>
        !fs.lstatSync(path.join(root, file)).isFile() ||
        fs.realpathSync(path.join(root, file)) !== path.join(root, file)
    )
  )
    throw new Error('工具测试为空或含链接/非普通文件。')
  // Additions may widen the platform set, never replace or filter its minimum.
  if (!Array.isArray(required) || new Set(required).size !== required.length || required.some(file => !files.includes(file)))
    throw new Error('工具补充测试文件无效。')
  if (scope === 'all') return files
  if (scope !== 'macos') throw new Error('未知工具回归范围。')
  const config = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-ci.json')))
  const selected = config.macosScriptFiles, commonOnly = config.commonOnlyScriptFiles
  if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
      selected.some(file => !files.includes(file)) || !Array.isArray(commonOnly) ||
      new Set(commonOnly).size !== commonOnly.length || commonOnly.some(file => !files.includes(file) || selected.includes(file))) throw new Error('macOS 工具回归登记无效。')
  for (const file of files) {
    if (/process\.platform|\bdarwin\b|\/bin\/zsh|libproc|Darwin/.test(fs.readFileSync(path.join(root, file), 'utf8')) &&
        commonOnly.includes(file) && !required.includes(file)) throw new Error('平台敏感工具测试未登记到 macOS：' + file)
  }
  // New/unknown files run on both platforms until explicitly reviewed as platform-independent.
  return files.filter(file => !commonOnly.includes(file) || required.includes(file))
}
