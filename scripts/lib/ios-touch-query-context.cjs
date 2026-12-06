const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

// Invoked lazily after the lifecycle snapshot or its restoration. This is test
// input for the following query stage, never a business write or a passed result.
module.exports = function queryContext(session, enabled) {
  if (typeof enabled !== 'boolean') throw new Error('明细夹具上下文操作无效。')
  const file = session.file, stat = fs.lstatSync(file)
  if (fs.realpathSync(file) !== file || !stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 4096)
    throw new Error('明细夹具清单身份或权限不符。')
  const value = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (['runId', 'simulatorId', 'appId', 'kind', 'schema', 'name', 'state'].some(key => value[key] !== session.context[key]) || value.state !== 'open')
    throw new Error('明细夹具清单归属改变。')
  if (value.scenario !== undefined && value.scenario !== 'full-query-cycle')
    throw new Error('拒绝覆盖其他测试场景。')
  if (enabled) value.scenario = 'full-query-cycle'
  else {
    if (value.scenario === undefined) return
    delete value.scenario
  }
  const temporary = path.join(path.dirname(file), '.query-context-' + randomUUID())
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temporary, file)
  } finally { fs.rmSync(temporary, { force: true }) }
}
