import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { registryDocumentation } from './ios-ci-docs.mjs'
import { assertScriptReport } from './ios-test-reports.mjs'

// 保留真实消费者的原测试；名称和报告逐项对账，不能将完整工具回归的部分执行记为通过。
export const documentCases = [
  ['scripts/tests/ios-artifact-initialization.test.mjs', '文档中的维护目录准备命令可执行，登记及保护仅覆盖新建目录'],
  ['scripts/tests/ios-measurement.test.mjs', '统一依赖安装说明：可信基线 App 锁文件安装与禁止 PR 依赖/设备执行不矛盾'],
  ['scripts/tests/ios-artifacts.test.mjs', '当前文档及归档中的显式本地证据引用保护原件，不扩大到相邻目录']
]
export const documentTestArgs = () => ['--test', '--test-reporter=tap',
  '--test-name-pattern=^(?:' + documentCases.map(([, name]) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$',
  ...documentCases.map(([file]) => file)]

export function assertDocumentCases(root, log, platform) {
  assertScriptReport(root, log, platform)
  const actual = [...log.matchAll(/^ok \d+ - ([^\r\n]+)$/gm)].map(match => match[1]).sort()
  if (JSON.stringify(actual) !== JSON.stringify(documentCases.map(([, name]) => name).sort()))
    throw new Error('文档定向契约缺失、跳过或出现范围外用例。')
}

const withoutFences = text => text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '')
export function markdownAnchors(text) {
  const anchors = new Set(), counts = new Map()
  const visible = withoutFences(text)
  for (const match of visible.matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const slug = match[1].replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
      .toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, '').replace(/ /g, '-')
    const count = counts.get(slug) ?? 0
    anchors.add(slug + (count ? '-' + count : ''))
    counts.set(slug, count + 1)
  }
  for (const match of visible.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)) anchors.add(match[1])
  return anchors
}

/** 维护正文全扫以发现删除目标后的入链；其他本轮 Markdown 检查普通正文。
 * 现存归档正文不新增历史同步义务；当前维护正文不能靠归档标记豁免。
 * 本机外部文件和私有制品引用不是仓库导航，不读取账本、凭据或历史制品。
 */
export function documentReferences(root, changed = []) {
  const tracked = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean)
  const maintained = file => /^[^/]+\.md$|^agent-works\/(?:architecture|testing)\/.*\.md$/i.test(file)
  const files = [...new Set([...tracked.filter(maintained),
    ...changed.filter(file => /\.md$/i.test(file))])].sort()
  let links = 0
  const checked = [], cache = new Map()
  const read = file => {
    const absolute = path.resolve(root, file)
    if (!absolute.startsWith(root + path.sep) || fs.realpathSync(absolute) !== absolute || !fs.lstatSync(absolute).isFile())
      throw new Error('文档输入不是仓库内普通文件：' + file)
    if (!cache.has(file)) cache.set(file, fs.readFileSync(absolute, 'utf8'))
    return cache.get(file)
  }
  for (const file of files) {
    if (!fs.existsSync(path.join(root, file))) continue // 被删文档由仍有效的入链检查覆盖。
    const content = read(file)
    if (!maintained(file) && /^归档状态：已归档\s*$/m.test(content)) continue
    const text = withoutFences(content).replace(/(`+)[\s\S]*?\1/g, ''), definitions = new Map()
    for (const match of text.matchAll(/^ {0,3}\[([^\]]+)\]:\s*(<[^>]+>|\S+)/gm)) definitions.set(match[1].toLowerCase(), match[2])
    const targets = [...text.matchAll(/!?\[[^\]\n]*\]\(\s*(<[^>]+>|(?:\\.|[^\s()]|\([^)]*\))+)\s*(?:["'][^\n]*?["']\s*)?\)/g)].map(match => match[1])
    for (const match of text.matchAll(/!?\[([^\]\n]+)\]\[([^\]\n]*)\]/g)) {
      const id = (match[2] || match[1]).toLowerCase()
      // CommonMark 将没有定义的方括号组合视为文字，例如 glob 的 [mM][dD]。
      if (!definitions.has(id)) continue
      targets.push(definitions.get(id))
    }
    for (const raw of targets) {
      const value = raw.replace(/^<|>$/g, '').replace(/\\([()])/g, '$1')
      if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(value)) continue
      const [url, fragment] = value.split('#'), relative = decodeURIComponent(url.split('?')[0])
      const target = path.normalize(path.join(path.dirname(file), relative || path.basename(file)))
      if (target.startsWith('..' + path.sep) || target.split(path.sep).includes('.local')) continue
      const absolute = path.join(root, target)
      if (!fs.existsSync(absolute)) throw new Error(`${file} 链接目标不存在：${value}`)
      if (fragment && /\.md$/i.test(target) && !markdownAnchors(read(target)).has(decodeURIComponent(fragment)))
        throw new Error(`${file} 链接锚点不存在：${value}`)
      links++
    }
    checked.push(file)
  }
  return { files: checked, links }
}

export function documentChecks(root, changed = []) {
  const references = documentReferences(root, changed)
  const registry = registryDocumentation(root)
  return { schema: 1, status: 'passed', references, registry }
}

export function assertDesignReport(report) {
  const results = report.testResults
  if (report.success !== true || !(report.numTotalTests > 0) || report.numPassedTests !== report.numTotalTests ||
      report.numFailedTests !== 0 || report.numPendingTests !== 0 || results?.length !== 1 ||
      !results[0].name.replaceAll('\\', '/').endsWith('/app/src/app/designContract.spec.ts') ||
      results[0].status !== 'passed' || results[0].assertionResults?.length !== report.numTotalTests ||
      results[0].assertionResults.some(test => test.status !== 'passed'))
    throw new Error('设计契约报告缺失、范围错误、失败或未完整执行。')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw new Error('文档检查需要变更文件 JSON 和报告路径。')
  const changed = JSON.parse(process.argv[2])
  if (!Array.isArray(changed) || changed.some(file => typeof file !== 'string')) throw new Error('文档变更路径无效。')
  fs.writeFileSync(process.argv[3], JSON.stringify(documentChecks(process.cwd(), changed)), { flag: 'wx', mode: 0o600 })
}
