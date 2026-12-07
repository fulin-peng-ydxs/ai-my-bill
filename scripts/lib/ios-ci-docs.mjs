import fs from 'node:fs'
import path from 'node:path'

const begin = '<!-- ios-ci-registry:start -->'
const end = '<!-- ios-ci-registry:end -->'
const document = 'agent-works/testing/guide.md'

/** Callers supply the same validated registry and routing classifier; importing this formatter loads no planner. */
export function registryBlock(r, remoteSuite) {
  const rows = Object.entries(r.suites).map(([name, suite]) => {
    const profiles = Object.entries(r.profiles).filter(([, names]) => names.includes(name)).map(([p]) => p)
    const rules = r.rules.flatMap((rule, i) => rule.suites.includes(name) ? ['R' + (i + 1)] : [])
    const scope = r.onDemandSuites.includes(name) ? '本地按需/最终' : remoteSuite(suite) ? '本地/远端常规' : '仅本地按变更'
    const fallback = suite.check === 'app-test-suite' && r.ciCheckScope >= 2 ? '测试专属细分' :
      ['app-engineering', 'script-module'].includes(suite.check) && r.ciCheckScope === 3 ? '按变更消费者细分' : '显式选择'
    return `| ${name} | ${suite.description} | ${suite.runner}；${scope} | ${profiles.join(', ') || '单套件/按变更'} | ${rules.join('<br>') || fallback} |`
  })
  const rules = [...r.rules.map((rule, i) => ['R' + (i + 1), rule]), ...(r.unknownSource ? [['F', r.unknownSource]] : [])]
    .map(([id, rule]) => `| ${id} | ${rule.paths.join(', ')} | ${(rule.exclude ?? []).join(', ') || '无'} | ${rule.suites.join(', ')} |`)
  return `${begin}\n变更固定基础：${r.changeBase.join(', ')}；F 仅用于尚未命中已知专项的运行期源码。路径先命中下表，再由可信差异分析排除普通 TS 的局部纯类型变化（AST 识别的导出契约及默认赋值导出保守保留）、按 Swift 用例及共享辅助的实际依赖细分；未知或无法解析时保守保留。这些运行期细分不取消常规检查；App 工程/测试与工具平台/模块另按 ciCheckScope 细分，固定完整范围不变。\n\n` +
    `| 套件 | 能力 | 执行环境 | 固定范围 | 影响规则 |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}\n\n` +
    `| 规则 | 路径 | 排除 | 命中套件 |\n| --- | --- | --- | --- |\n${rules.join('\n')}\n${end}`
}

export function registryDocumentation(root, write = false, r, remoteSuite) {
  const block = registryBlock(r, remoteSuite)
  const file = path.join(root, document), content = fs.readFileSync(file, 'utf8')
  if (content.split(begin).length !== 2 || content.split(end).length !== 2 || content.indexOf(begin) > content.indexOf(end))
    throw new Error('套件文档必须包含唯一且有序的生成区。')
  const expected = content.slice(0, content.indexOf(begin)) + block + content.slice(content.indexOf(end) + end.length)
  if (content !== expected) {
    if (!write) throw new Error('套件登记文档过期：运行 ci:ios-app -- docs --write。')
    fs.writeFileSync(file, expected)
  }
  return { status: 'passed', suites: Object.keys(r.suites).length, updated: write && content !== expected }
}
