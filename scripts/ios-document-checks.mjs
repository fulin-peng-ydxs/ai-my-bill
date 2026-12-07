import fs from 'node:fs'
import { registry, remoteSuite } from './lib/ios-ci-plan.mjs'
import { documentChecks } from './lib/ios-document-checks.mjs'

// This command is a Linux/document leaf. Report readers load only the synchronous library.
if (process.argv.length !== 4) throw new Error('文档检查需要变更文件 JSON 和报告路径。')
const changed = JSON.parse(process.argv[2])
if (!Array.isArray(changed) || changed.some(file => typeof file !== 'string')) throw new Error('文档变更路径无效。')
const root = process.cwd()
fs.writeFileSync(process.argv[3], JSON.stringify(documentChecks(root, changed, registry(root), remoteSuite)), { flag: 'wx', mode: 0o600 })
