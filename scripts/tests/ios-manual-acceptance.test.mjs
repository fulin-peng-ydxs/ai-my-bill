import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { productionIdentity, manualRequirement, verifyManualAcceptance, recordManualAcceptance,
  readManualAcceptance, installReviewCandidate, readInstallation } from '../lib/ios-manual-acceptance.mjs'
import { verifyEnvelope, sealEvidence } from '../lib/ios-local-delivery.mjs'
import { archiveFiles } from '../lib/ios-release.mjs'
import { hashPaths } from '../lib/ios-debug.mjs'
import { promoteCandidate } from '../lib/ios-release-build.mjs'

const hash = text => createHash('sha256').update(text).digest('hex')
const require = createRequire(new URL('../../app/package.json', import.meta.url))
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-manual-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (file, text) => {
    const p = path.join(root, file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p
  }
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid')
  write('.gitignore', '.local/\n');
  write('app/src/main.ts', 'export const version=1')
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD')
  }
  const base = commit(), pair = generateKeyPairSync('ed25519')
  const signer = { keyId: 'fixture', publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }) }
  return { root, git, write, commit, base, pair, signer, signers: { fixture: signer.publicKey } }
}

function candidate(p) {
  const source = { commit: p.git('rev-parse', 'HEAD'), hash: 'a'.repeat(64) }
  const dir = path.join(p.root, '.local/ios/candidates', source.commit, '0.2.0-4-personal', 'test')
  fs.mkdirSync(path.join(dir, 'App.app'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'App.app/main'), 'signed test substitute')
  const artifactHash = hashPaths(path.join(dir, 'App.app'), ['.'])
  const data = { source, version: '0.2.0', buildVersion: '4', appId: 'com.mybill.offline',
    deviceId: '00000000-0000000000000000', artifactHash }
  fs.writeFileSync(path.join(dir, 'candidate.json'), JSON.stringify(data))
  const profileExpiresAt = new Date(Date.now() + 86400000).toISOString()
  fs.writeFileSync(path.join(dir, 'signature.json'), JSON.stringify({ source, artifactHash, status: 'passed', profileExpiresAt }))
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ schema: 1, artifactId: 'test',
    finalDelivery: false, source, artifactHash, profileExpiresAt, version: '0.2.0', build: 4,
    bundleId: data.appId, signing: 'personal', files: archiveFiles(dir) }))
  return { dir, data, installation: { status: 'launched', source: source.commit, artifactHash,
    deviceHash: hash(data.deviceId), completedAt: Date.now() - 1000 } }
}
const feedback = { result: 'passed', opened: true, statement: '用户明确反馈：收支保存及恢复均通过',
  scope: ['收支保存', '内部恢复'], model: 'iPhone 14 Pro Max', os: '27.2.1' }

test('人工验收分流：App/原生/资源/生产配置与跨目录改名必须验，测试文档工具不触发', t => {
  const p = fixture(t), original = productionIdentity(p.root).input
  for (const file of ['README.md', 'scripts/gc.mjs', '.github/workflows/check.yml', 'app/src/a.spec.ts',
    'app/ios/App/UITests/Test.swift', 'app/ios/App/CapacityTests/Test.swift', 'app/native-tests/probe.ts', 'app/vitest.config.ts']) p.write(file, 'test only')
  p.commit()
  assert.equal(productionIdentity(p.root).input, original)
  assert.equal(manualRequirement(p.root, p.base).required, false)
  for (const file of ['app/src/main.ts', 'app/ios/App/App/Bridge.swift', 'app/public/icon.svg', 'app/public/bundled.md', 'app/capacitor.config.ts', 'app/src/contract.d.ts']) {
    const before = p.git('rev-parse', 'HEAD');
    p.write(file, 'production change ' + file);
    p.commit()
    assert.equal(manualRequirement(p.root, before).required, true, file)
  }
  const before = p.git('rev-parse', 'HEAD')
  p.git('mv', 'app/src/main.ts', 'app/src/main.spec.ts');
  p.commit()
  assert.equal(manualRequirement(p.root, before).required, true, '移到测试目录不能掩盖生产删除')
})

test('人工验收分流：开发依赖变化可复用，运行依赖变化不能复用，非法锁文件拒绝', t => {
  const p = fixture(t)
  const pkg = { version: '0.2.0', dependencies: { vue: '1' }, devDependencies: { vitest: '1' } }
  const lock = { lockfileVersion: 3, packages: { '': pkg, 'node_modules/vue': { version: '1' }, 'node_modules/vitest': { dev: true, version: '1' } } }
  p.write('app/package.json', JSON.stringify(pkg));
  p.write('app/package-lock.json', JSON.stringify(lock));
  const base = p.commit()
  pkg.devDependencies.vitest = '2';
  lock.packages['node_modules/vitest'].version = '2'
  p.write('app/package.json', JSON.stringify(pkg));
  p.write('app/package-lock.json', JSON.stringify(lock));
  p.commit()
  assert.equal(manualRequirement(p.root, base).required, false)
  const reordered = { packages: Object.fromEntries(Object.entries(lock.packages).reverse()), lockfileVersion: 3 }
  p.write('app/package-lock.json', JSON.stringify(reordered, null, 2));
  p.commit()
  assert.equal(manualRequirement(p.root, base).required, false, '清单合法格式/键序不应要求手机复验')
  lock.packages['node_modules/vue'].version = '2'
  p.write('app/package-lock.json', JSON.stringify(lock));
  p.commit()
  assert.equal(manualRequirement(p.root, base).required, true)
  p.write('app/package-lock.json', '{');
  p.commit()
  assert.throws(() => productionIdentity(p.root))
})

test('人工验收：开发工具专属覆盖复用原候选及反馈，不改原包或签名记录', t => {
  const p = fixture(t)
  const pkg = { version: '0.2.1', dependencies: { vue: '1' }, devDependencies: { '@capacitor/cli': '8.6.2' } }
  const lock = { lockfileVersion: 3, packages: {
    '': structuredClone(pkg), 'node_modules/vue': { version: '1' },
    'node_modules/@capacitor/cli': { version: '8.6.2', dev: true, dependencies: { tar: '^7.5.3' } },
    'node_modules/tar': { version: '7.5.23', dev: true }
  } }
  p.write('app/package.json', JSON.stringify(pkg))
  p.write('app/package-lock.json', JSON.stringify(lock))
  const base = p.commit(), original = productionIdentity(p.root).input, c = candidate(p)
  recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  const index = path.join(p.root, '.local/ios/acceptance/index.json')
  const originalIndex = fs.readFileSync(index), originalPackage = fs.readFileSync(path.join(c.dir, 'release.json'))
  pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' } }
  lock.packages['node_modules/tar'].version = '8.1.1'
  p.write('app/package.json', JSON.stringify(pkg))
  p.write('app/package-lock.json', JSON.stringify(lock))
  p.commit()
  assert.equal(productionIdentity(p.root).input, original)
  assert.equal(manualRequirement(p.root, base).required, false)
  assert.equal(readManualAcceptance(p.root, { ...productionIdentity(p.root), required: true }, p.signers).payload.artifactHash, c.data.artifactHash)
  assert.deepEqual(fs.readFileSync(index), originalIndex)
  assert.deepEqual(fs.readFileSync(path.join(c.dir, 'release.json')), originalPackage)
})

test('人工验收：运行、共享、全局及未知覆盖保留验收要求', t => {
  const variants = [
    ['运行父依赖', (pkg, lock) => { pkg.overrides = { vue: { tar: '8.1.1' } } }],
    ['全局覆盖', pkg => { pkg.overrides = { tar: '8.1.1' } }],
    ['未知父依赖', pkg => { pkg.overrides = { unknown: { tar: '8.1.1' } } }],
    ['版本限定未知范围', pkg => { pkg.overrides = { '@capacitor/cli@8': { tar: '8.1.1' } } }],
    ['缺少锁项', (pkg, lock) => { pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' } }; delete lock.packages['node_modules/@capacitor/cli'] }],
    ['父依赖共享', (pkg, lock) => { pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' } }; lock.packages['node_modules/@capacitor/cli'].dev = false }],
    ['运行别名指向父依赖', (pkg, lock) => { pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' } }; lock.packages['node_modules/vue'].dependencies = { cli: 'npm:@capacitor/cli@8.6.2' } }],
    ['开发与运行覆盖混合', pkg => { pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' }, vue: '2' } }],
    ['根锁清单不一致', (pkg, lock) => { pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' } }; lock.packages[''].devDependencies['@capacitor/cli'] = 'other' }],
    ['未知覆盖结构', pkg => { pkg.overrides = { '@capacitor/cli': { tar: { '.': '8.1.1' } } } }],
    ['运行锁项同时变化', (pkg, lock) => { pkg.overrides = { '@capacitor/cli': { tar: '8.1.1' } }; lock.packages['node_modules/vue'].version = '2' }]
  ]
  for (const [name, change] of variants) {
    const p = fixture(t)
    const pkg = { version: '0.2.1', dependencies: { vue: '1' }, devDependencies: { '@capacitor/cli': '8.6.2' } }
    const lock = { lockfileVersion: 3, packages: {
      '': structuredClone(pkg), 'node_modules/vue': { version: '1' },
      'node_modules/@capacitor/cli': { version: '8.6.2', dev: true, dependencies: { tar: '^7.5.3' } },
      'node_modules/tar': { version: '7.5.23', dev: true }
    } }
    p.write('app/package.json', JSON.stringify(pkg))
    p.write('app/package-lock.json', JSON.stringify(lock))
    const base = p.commit()
    change(pkg, lock)
    p.write('app/package.json', JSON.stringify(pkg))
    p.write('app/package-lock.json', JSON.stringify(lock))
    p.commit()
    assert.equal(manualRequirement(p.root, base).required, true, name)
  }
})

test('人工验收：开发覆盖按指定 Git 修订读取，工作区锁文件不参与豁免', t => {
  const p = fixture(t)
  const pkg = { devDependencies: { '@capacitor/cli': '8.6.2' }, overrides: { '@capacitor/cli': { tar: '8.1.1' } } }
  p.write('app/package.json', JSON.stringify(pkg))
  p.write('app/package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': pkg,
    'node_modules/@capacitor/cli': { version: '8.6.2', dev: false } } }))
  const shared = p.commit(), before = productionIdentity(p.root, shared).input
  p.write('app/package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': pkg,
    'node_modules/@capacitor/cli': { version: '8.6.2', dev: true } } }))
  assert.equal(productionIdentity(p.root, shared).input, before)
  p.commit()
  assert.notEqual(productionIdentity(p.root).input, before)
  assert.equal(productionIdentity(p.root, shared).input, before)
})

test('人工验收分流：测试命名随包资源不豁免，源码说明文档不误拦，实际引用的 Markdown 仍受保护', t => {
  const p = fixture(t)
  for (const file of ['app/src/domain/README.md', 'app/src/architecture.md', 'app/docs/use.md']) {
    const before = p.git('rev-parse', 'HEAD')
    p.write(file, 'development documentation');
    p.commit()
    assert.equal(manualRequirement(p.root, before).required, false, file)
  }
  // Merely mentioning Markdown in a test must not change the production input selection.
  const docs = p.git('rev-parse', 'HEAD')
  p.write('app/src/example.spec.ts', 'const path = "**/*.md"');
  p.commit()
  assert.equal(manualRequirement(p.root, docs).required, false)
  for (const file of ['app/public/rules.test.json', 'app/public/example.spec.js', 'app/public/README.md',
    'app/ios/App/App/Assets.xcassets/icon.test.png']) {
    const before = p.git('rev-parse', 'HEAD');
      p.write(file, 'shipping asset');
      p.commit()
    assert.equal(manualRequirement(p.root, before).required, true, file)
  }
  p.write('app/src/help.md', 'bundled text')
  p.write('app/src/main.ts', 'import help from "./help.md?raw"; console.log(help)');
  p.commit()
  const bundled = p.git('rev-parse', 'HEAD')
  p.write('app/src/help.md', 'updated bundled text');
  p.commit()
  assert.equal(manualRequirement(p.root, bundled).required, true)
  p.git('mv', 'app/public/rules.test.json', 'app/src/rules.spec.ts');
  const before = p.git('rev-parse', 'HEAD');
  p.commit()
  assert.equal(manualRequirement(p.root, before).required, true, '移出资源目录仍是生产删除')
})

test('Markdown 引用按语法及真实路径判定：通配、大小写、Vue 和 URL 不漏检，注释/普通字符串/同名文档不误拦', t => {
  const cases = [
    ['通配加载', "export const docs=import.meta.glob('./help/*',{query:'?raw',import:'default',eager:true})", 'app/src/help/topic.md', true],
    ['大写扩展名', "import help from './help/TOPIC.MD?raw'; console.log(help)", 'app/src/help/TOPIC.MD', true],
    ['显式排除', "export const docs=import.meta.glob(['./help/*','!./help/topic.md'],{query:'?raw'})", 'app/src/help/topic.md', false],
    ['无关扩展名', "export const views=import.meta.glob('./help/*.vue')", 'app/src/help/topic.md', false],
    ['注释', '// Developer notes are in README.md\nexport const value=1', 'app/src/domain/README.md', false],
    ['普通字符串', "export const note='README.md'", 'app/src/domain/README.md', false],
    ['同名不同目录', "import help from './help/topic.md?raw'; console.log(help)", 'app/src/other/topic.md', false],
    ['纯类型导入', "import type {Note} from './help/topic.md'", 'app/src/help/topic.md', false],
    ['纯类型转出', "export {type Note} from './help/topic.md'", 'app/src/help/topic.md', false],
    ['资源 URL', "export const help=new URL('./help/topic.md',import.meta.url)", 'app/src/help/topic.md', true],
    ['动态导入', "export const help=()=>import('./help/topic.md?raw')", 'app/src/help/topic.md', true],
    ['不明确动态导入', 'const location=String(globalThis.location); export const help=()=>import(location)', 'app/src/help/topic.md', true]
  ]
  for (const [name, code, file, expected] of cases) {
    const p = fixture(t)
    p.write('app/src/main.ts', code)
    p.write(file, 'before')
    if (name === '同名不同目录') p.write('app/src/help/topic.md', 'actual bundled document')
    const base = p.commit()
    p.write(file, 'after')
    p.commit()
    assert.equal(manualRequirement(p.root, base).required, expected, name)
  }
  for (const [name, source, expected] of [
    ['Vue 注释和模板文字', '<template><p>README.md</p></template><script setup>// README.md\nconst value=1</script>', false],
    ['Vue 真实导入', '<template><p>{{help}}</p></template><script setup>import help from "./help/README.md?raw"</script>', true],
    ['Vue 静态资源', '<template><img src="./help/README.md"></template>', true],
    ['Vue 常量资源绑定', '<template><a :href="\'./help/README.md\'">说明</a></template>', true],
    ['Vue 合法循环表达式', '<template><p v-for="item of items">{{item}}</p></template>', false],
    ['Vue 对象插值', '<template><p>{{ {foo: 1, bar: 2} }}</p></template>', false],
    ['Vue 对象和箭头表达式', '<template><p>{{ [{foo: 1}].map(item => ({bar: item.foo})) }}</p></template>', false],
    ['Vue 表达式内真实导入', '<template><p>{{ {help: () => import("./help/README.md?raw")} }}</p></template>', true],
    ['Vue 表达式内无关导入', '<template><p>{{ {help: () => import("./help/other.md?raw")} }}</p></template>', false]
  ]) {
    const p = fixture(t)
    p.write('app/src/Help.vue', source)
    p.write('app/src/help/README.md', 'before')
    const base = p.commit()
    p.write('app/src/help/README.md', 'after')
    p.commit()
    assert.equal(manualRequirement(p.root, base).required, expected, name)
  }
})

test('Vue 循环只按真实资源语法分流，普通 URL 变量不扩大 Markdown 范围', t => {
  const cases = [
    ['URL 变量', 'URL of URLs', false],
    ['URL 和索引', '(URL, index) in URLs', false],
    ['解构 URL', '({URL}, key, index) in records', false],
    ['集合中的 URL', 'item of [URL]', false],
    ['默认值普通字符串', '({URL = \'README.md\'}, index) of records', false],
    ['真实资源 URL', 'URL of sources', true, "const sources = [new URL('./help/README.md', import.meta.url)]"],
    ['真实动态导入', 'item of [import(\'./help/README.md?raw\')]', true],
    ['真实通配加载', 'URL of sources', true, "const sources = Object.values(import.meta.glob('./help/*.md', {query: '?raw'}))"],
    ['其他资源路径', 'item of [import(\'./help/actual.md?raw\')]', false],
    ['解构默认资源', '({help = import(\'./help/README.md?raw\')}, index) of records', true],
    ['未知动态加载', 'item of import(choosePath())', true],
    ['无法解析的循环', 'URL bananas', true]
  ]
  for (const [name, expression, expected, script] of cases) {
    const p = fixture(t)
    const source = `${script ? '<script setup>' + script + '</script>' : ''}<template><p v-for="${expression}">{{URL}}</p></template>`
    assert.deepEqual(require('@vue/compiler-sfc').parse(source, { filename: 'Help.vue' }).errors, [], name + ' 夹具须先通过真实 Vue 解析')
    p.write('app/src/Help.vue', source)
    p.write('app/src/help/README.md', 'before')
    p.write('app/src/help/actual.md', 'unchanged bundled document')
    const base = p.commit()
    p.write('app/src/help/README.md', 'after')
    p.commit()
    assert.equal(manualRequirement(p.root, base).required, expected, name)
  }
})

test('人工验收：真实反馈只绑定安装候选，测试改动可复用；新失败/取消/待验与篡改拒绝', t => {
  const p = fixture(t);
  p.write('app/src/main.ts', 'production');
  p.commit()
  const c = candidate(p), before = fs.readFileSync(path.join(c.dir, 'release.json'))
  const record = recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  const requirement = manualRequirement(p.root, p.base)
  assert.equal(verifyManualAcceptance(record, { input: requirement.input, signers: p.signers }).result, 'passed')
  p.write('app/src/main.spec.ts', 'fixed test');
  p.commit()
  assert.equal(readManualAcceptance(p.root, manualRequirement(p.root, p.base), p.signers).payload.artifactHash, c.data.artifactHash)
  assert.deepEqual(fs.readFileSync(path.join(c.dir, 'release.json')), before)
  const changed = structuredClone(record);
  changed.payload.scope = ['伪造范围']
  assert.throws(() => verifyManualAcceptance(changed, { input: requirement.input, signers: p.signers }), /签名/)
  assert.throws(() => recordManualAcceptance(p.root, c.dir, { ...feedback, statement: '' }, c.installation, p.signer, p.pair.privateKey), /明确反馈/)
  assert.throws(() => recordManualAcceptance(p.root, c.dir, feedback, { ...c.installation, artifactHash: '0'.repeat(64) }, p.signer, p.pair.privateKey), /安装启动/)
  for (const result of ['failed', 'cancelled', 'pending']) {
    recordManualAcceptance(p.root, c.dir, { ...feedback, result }, c.installation, p.signer, p.pair.privateKey)
    assert.throws(() => readManualAcceptance(p.root, manualRequirement(p.root, p.base), p.signers), /未通过/)
  }
  recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  p.write('app/src/main.ts', 'new production');
  p.commit()
  assert.throws(() => readManualAcceptance(p.root, manualRequirement(p.root, p.base), p.signers), /尚无/)
})

test('远端双门禁：没有本地专项也必须拦人工漏验，拒绝非通过、旧输入、错误签名', t => {
  const p = fixture(t);
  p.write('app/src/main.ts', 'production');
  const head = p.commit()
  const c = candidate(p), record = recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  const payload = { schema: 1, repository: 'fixture/bill', head, base: p.base, tree: p.git('rev-parse', 'HEAD^{tree}'),
    keyId: 'fixture', issuedAt: Date.now(), status: 'passed', completeCandidate: false, suites: [], manualAcceptance: record }
  const identity = { ...payload, required: [], manual: manualRequirement(p.root, p.base), signers: p.signers }
  const seal = data => ({ payload: data, signature: sign(null, Buffer.from(JSON.stringify(data)), p.pair.privateKey).toString('base64') })
  assert.equal(verifyEnvelope(seal(payload), identity).manualAcceptance, 'passed')
  assert.throws(() => verifyEnvelope(undefined, identity), /缺失/)
  assert.throws(() => verifyEnvelope(seal({ ...payload, manualAcceptance: undefined }), identity), /人工/)
  for (const result of ['failed', 'pending', 'cancelled', 'skipped']) {
    const altered = structuredClone(payload);
    altered.manualAcceptance.payload.result = result
    const m = altered.manualAcceptance;
    m.signature = sign(null, Buffer.from(JSON.stringify(m.payload)), p.pair.privateKey).toString('base64')
    assert.throws(() => verifyEnvelope(seal(altered), identity), /未通过/)
  }
  assert.throws(() => verifyEnvelope(seal(payload), { ...identity, manual: { required: true, input: '0'.repeat(64) } }), /未通过/)
  assert.equal(verifyEnvelope(undefined, { ...identity, manual: { required: false } }).applicable, false)
})

test('真机候选：只消费实际 install/launch 成功、签名安装记录，失败不生成成功记录', async t => {
  const p = fixture(t), c = candidate(p), platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  const calls = []
  const command = async (_root, program, args) => {
    calls.push([program, args])
    fs.writeFileSync(args[2], JSON.stringify({ info: { outcome: 'success' } }))
  }
  const file = await installReviewCandidate(p.root, c.dir, p.signer, p.pair.privateKey, command)
  assert.equal(readInstallation(file, p.signers).artifactHash, c.data.artifactHash)
  const installedFile = path.join(p.root, '.local/ios/maintenance/installed-apps.json')
  const installed = fs.readFileSync(installedFile, 'utf8')
  assert.equal(JSON.parse(installed).records[0].artifactHash, c.data.artifactHash)
  assert.equal(JSON.parse(installed).records[0].proof.file, path.relative(p.root, file))
  const requirement = { ...productionIdentity(p.root), required: true }
  assert.throws(() => readManualAcceptance(p.root, requirement, p.signers), /未通过/, '安装启动不能代填人工成功')
  recordManualAcceptance(p.root, c.dir, feedback, readInstallation(file, p.signers), p.signer, p.pair.privateKey)
  assert.equal(readManualAcceptance(p.root, requirement, p.signers).payload.result, 'passed')
  assert.equal(calls.length, 2);
  assert.ok(calls[0][1].includes('install'));
  assert.ok(calls[1][1].includes('launch'))
  assert.ok(!calls.some(([, args]) => args.includes('uninstall')))
  const changed = JSON.parse(fs.readFileSync(file));
  changed.payload.deviceHash = '0'.repeat(64)
  fs.writeFileSync(file, JSON.stringify(changed));
  assert.throws(() => readInstallation(file, p.signers), /签名/)
  await assert.rejects(installReviewCandidate(p.root, c.dir, p.signer, p.pair.privateKey,
    async () => { throw new Error('install failed') }), /install failed/)
  assert.equal(fs.readFileSync(installedFile, 'utf8'), installed, '失败安装不能替换已确认的手机使用包')
  assert.throws(() => readManualAcceptance(p.root, requirement, p.signers), /未通过/, '新安装失败不能继续使用旧人工通过')
})

test('正式归档：双门禁和人工通过后复用相同包，重复操作不复制，失败不改原候选', t => {
  const p = fixture(t)
  p.write('config/ios-artifacts.json', fs.readFileSync('config/ios-artifacts.json'));
  p.commit()
  const c = candidate(p), original = fs.readFileSync(path.join(c.dir, 'release.json'))
  recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  const pull = { state: 'MERGED', baseRefName: 'codex/offline-ios-app', headRefOid: p.git('rev-parse', 'HEAD'),
    url: 'https://example.invalid/pull/1', statusCheckRollup: ['CI common result', 'Local evidence result']
      .map(name => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })) }
  assert.throws(() => promoteCandidate(p.root, c.dir, '1', p.signers, () => ({ ...pull, state: 'OPEN' })), /PR 与冻结源码不匹配/)
  assert.deepEqual(fs.readFileSync(path.join(c.dir, 'release.json')), original)
  assert.throws(() => promoteCandidate(p.root, c.dir, '1', p.signers, () => pull), /--final/)
  let finalChecks = 0
  const options = { finalDirectory: 'fixture-final', verifyFinal: (root, directory, production) => {
    assert.equal(root, p.root); assert.equal(directory, 'fixture-final')
    assert.equal(production.input, productionIdentity(p.root).input)
    finalChecks++
    return { directory, completeCandidate: true, plan: 'a'.repeat(64) }
  } }
  const final = promoteCandidate(p.root, c.dir, '1', p.signers, () => pull, options)
  assert.deepEqual(fs.readFileSync(path.join(final, 'release.json')), original)
  assert.deepEqual(fs.readFileSync(path.join(c.dir, 'release.json')), original)
  assert.equal(promoteCandidate(p.root, c.dir, '1', p.signers, () => pull, options), final)
  assert.equal(finalChecks, 2, '幂等重试仍重新核验最终结果，不沿用旧绿色')
  assert.equal(fs.readdirSync(path.join(p.root, '.local/ios/deliveries')).length, 1)
  const failed = structuredClone(pull);
  failed.statusCheckRollup[0].conclusion = 'CANCELLED'
  assert.throws(() => promoteCandidate(p.root, c.dir, '1', p.signers, () => failed), /双门禁/)
  recordManualAcceptance(p.root, c.dir, { ...feedback, result: 'failed' }, c.installation, p.signer, p.pair.privateKey)
  assert.throws(() => promoteCandidate(p.root, c.dir, '1', p.signers, () => pull), /未通过/)
})

test('本地签发入口：生产资源无原生专项时也拦人工漏验，不能通过漏传参数绕过', t => {
  const previous = process.env.GITHUB_ACTIONS
  process.env.GITHUB_ACTIONS = 'false'
  t.after(() => { if (previous === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = previous })
  const p = fixture(t)
  for (const file of ['config/ios-ci.json', 'config/ios-artifacts.json', 'app/package.json', 'app/package-lock.json', '.nvmrc', 'app/ios/App/UITests/DictionaryTouchTests.swift'])
    p.write(file, fs.readFileSync(new URL('../../' + file, import.meta.url)))
  const base = p.commit()
  p.write('app/public/icon.svg', '<svg/>');
  p.commit()
  assert.throws(() => sealEvidence(p.root, base, 'fixture/bill', p.signer.keyId, p.pair.privateKey), /尚无人工/)
  const c = candidate(p)
  recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  const envelope = sealEvidence(p.root, base, 'fixture/bill', p.signer.keyId, p.pair.privateKey)
  assert.deepEqual(envelope.payload.suites, [])
  assert.equal(envelope.payload.manualAcceptance.payload.artifactHash, c.data.artifactHash)
  assert.equal(envelope.payload.status, 'passed')
  const artifacts = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  assert.ok(artifacts.records.some(r => r.path.includes('/ios-ci-gate-')))
})

test('人工登记落盘失败保留屏障，不能回退旧通过，也不修改旧记录', t => {
  const p = fixture(t), c = candidate(p), requirement = { ...productionIdentity(p.root), required: true }
  const old = recordManualAcceptance(p.root, c.dir, feedback, c.installation, p.signer, p.pair.privateKey)
  const original = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('/acceptance/index.json')) throw new Error('controlled index failure')
    return original(from, to)
  })
  assert.throws(() => recordManualAcceptance(p.root, c.dir, { ...feedback, result: 'failed', opened: false },
    c.installation, p.signer, p.pair.privateKey), /controlled index failure/)
  assert.throws(() => readManualAcceptance(p.root, requirement, p.signers), /登记未完成/)
  assert.equal(verifyManualAcceptance(old, { input: requirement.input, signers: p.signers }).result, 'passed', '旧记录保持原样但不再可作为当前结论')
})
