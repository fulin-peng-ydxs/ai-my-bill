import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { compileStyle } from '@vue/compiler-sfc'
import { pageRegistry } from './pageRegistry'
import { assertComponentRegistration, assertNoPrivateColors, assertPageRegistration } from './designPolicy'
import { routes } from '../router'
import baseline from './uiBaseline.json'

const root = resolve(import.meta.dirname, '..')
const read = (file: string) => readFileSync(resolve(root, file), 'utf8')
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const source = ['components', 'views'].flatMap(folder => readdirSync(resolve(root, folder), { recursive: true }).map(String).filter(name => name.endsWith('.vue')).map(name => read(`${folder}/${name}`))).concat(read('App.vue'))
const design = readFileSync(resolve(root,'../../DESIGN.md'),'utf8')

/** 保留原哈希，并证明登记的 iPhone 输入适配只改变已确认的行为绑定。 */
function assertOriginalTemplate(name: string, template: string, originalHash: string): void {
  // 只还原授权变更的状态绑定，再与原模板逐字核对，避免放宽布局基线。
  if (name === 'EntrySaveBar') {
    expect(template.match(/:disabled="disabled \|\| submitting"/g)).toHaveLength(2)
    expect(template).toContain("!disabled && !submitting && $emit('continue')")
    template = template.replaceAll('disabled || submitting', 'submitting').replace('!disabled && !submitting && ', '')
  }
  if (name === 'AppDialog') {
    expect(template).toContain("open && !busy && !confirmDisabled && emit('confirm')")
    template = template.replace('open && !busy && !confirmDisabled && ', '')
  }
  if (name === 'SegmentedControl') {
    expect(template).toContain('!option.disabled && option.value !== modelValue && ')
    template = template.replace('!option.disabled && option.value !== modelValue && ', '')
  }
  if (name === 'GlobalLedgerSearch') {
    expect(digest(template), name).toBe(baseline.templateAdaptations.GlobalLedgerSearch.sha256)
    const original = template.replace('      ref="input"\n', '')
      .replace('      @beforeinput="beforeInput"\n', '      :maxlength="maxLength"\n')
      .replace('      @paste="paste"\n', '')
      .replace('      @compositionstart="compositionStart"\n', '')
      .replace('      @compositionend="compositionEnd"\n', '')
    expect(digest(original), name + ' 原布局基线').toBe(originalHash)
  } else {
    expect(digest(template), name).toBe(originalHash)
  }
}

function assertOriginalStyle(name: string, style: string, originalHash: string): void {
  if (name === 'focus.css') { expect(digest(style)).toBe(baseline.styleAdaptations['focus.css'].sha256); return }
  if (name !== 'tokens.css') { expect(digest(style), name).toBe(originalHash); return }
  expect(digest(style)).toBe(baseline.styleAdaptations['tokens.css'].sha256)
  const marker = '\n/* iOS keyboard adaptation: apply the existing keyboard rules in landscape too. */\n'
  const fieldClear = '.dropdown-clear:not(:disabled), .global-search > .icon-button:not(:disabled) { color: var(--color-muted); }\n'
  expect(style).toContain(fieldClear)
  const disabledActions = `.settings-disclosure-list button:disabled,
.context-action-list button:disabled,
.daily-template-choice:disabled,
.data-export-icon:disabled { color: var(--color-on-disabled); opacity: 1; }
`
  expect(style).toContain(disabledActions)
  const parts = style.replace(fieldClear, '').replace(disabledActions, '').split(marker)
  expect(parts).toHaveLength(2)
  const lowHeight = '\n/* 低高度编辑时暂时让出固定页头，收键盘后恢复原位置。 */\n@media (max-height: 599px) {\n  .app-shell.keyboard-open [data-page-key="ledger-entry"] > .page-workspace-header { display: none; }\n  .app-shell.keyboard-open .anchored-dropdown .dropdown-toolbar { position: static; }\n}\n'
  expect(parts[1]!.endsWith(lowHeight)).toBe(true)
  const rules = parts[1]!.slice(0,-lowHeight.length).trimEnd().split('\n').map(line => '  '+line).join('\n')
  const original = parts[0]!.replace('\n\n}\n\n/* 小图标识别任务', rules+'\n\n}\n\n/* 小图标识别任务')
  // styles 保留迁移源的原始摘要；授权退役后的基线仅删除无消费者规则。
  expect(digest(original), '退役后键盘规则与完整布局基线').toBe(baseline.styleAdaptations['tokens.css'].retiredStyleBaseSha256)
}

function assertNoRetiredSelectors(style: string): void {
  const parsed = compileStyle({ source: style, filename: 'tokens.css', id: 'offline-styles' })
  if (parsed.errors.length) throw new Error('全局样式不能解析')
  parsed.rawResult?.root?.walkRules(rule => {
    if (/\.(?:(?:auth|admin|audit)-[\w-]+|temporary-credential|user-detail-list|password-change-form|install-prompt|inline-help|app-data-table|data-table-scroll)\b|PENDING_FIRST_LOGIN|DELETION_PENDING/.test(rule.selector)) {
      throw new Error('旧身份、管理或网页安装选择器未退役')
    }
  })
}

describe('沿用原界面的 iPhone 设计契约', () => {
 it('关键共享组件的模板与全局样式保持原基线，不建立第二套视觉', () => {
   for (const [name, hash] of Object.entries(baseline.components)) {
     const file = read(`components/${name}.vue`)
     assertOriginalTemplate(name, file.includes('<template>') ? file.slice(file.indexOf('<template>')) : file, hash)
   }
   for (const [name, hash] of Object.entries(baseline.styles)) assertOriginalStyle(name,read('styles/'+name),hash)
 })
 it('横屏键盘例外不豁免其他布局或字号变化', () => {
   const style = read('styles/tokens.css')
   expect(() => assertOriginalStyle('tokens.css',style.replace('display: none;', 'display: block;'),baseline.styles['tokens.css'])).toThrow()
   expect(() => assertOriginalStyle('tokens.css',style.replace('position: static;', 'position: fixed;'),baseline.styles['tokens.css'])).toThrow()
 })
 it('退役只移除旧页面规则，禁止身份和网页安装样式复活', () => {
   const style = read('styles/tokens.css')
   expect(() => assertNoRetiredSelectors(style)).not.toThrow()
   expect(() => assertNoRetiredSelectors(read('styles/focus.css'))).not.toThrow()
   for (const selector of ['.auth-card', '.admin-sidebar', '.audit-change-list', '.password-change-form', '.install-prompt', '.status-badge[data-status="PENDING_FIRST_LOGIN"]']) {
     expect(() => assertNoRetiredSelectors(`${style}\n${selector} { display: block; }`)).toThrow('未退役')
   }
   expect(style).toContain('.app-shell.app-shell {')
   expect(style).toContain('.app-shell.keyboard-open.app-shell {')
   expect(read('composables/useKeyboardViewport.ts')).not.toContain('admin-shell')
   expect(() => assertOriginalStyle('tokens.css', style.replace('--font-data:', '--changed-font:'), baseline.styles['tokens.css'])).toThrow()
   const focus = read('styles/focus.css')
   expect(() => assertOriginalStyle('focus.css', focus.replace('.global-search', '.wrong-search'), baseline.styles['focus.css'])).toThrow()
 })
 it('已登记输入适配不豁免搜索框布局或其他行为变化', () => {
   const file = read('components/GlobalLedgerSearch.vue')
   const template = file.slice(file.indexOf('<template>'))
   const hash = baseline.components.GlobalLedgerSearch
   expect(() => assertOriginalTemplate('GlobalLedgerSearch', template.replace('class="global-search"', 'class="changed-layout"'), hash)).toThrow()
   expect(() => assertOriginalTemplate('GlobalLedgerSearch', template.replace('@input="onInput"', '@input="otherInput"'), hash)).toThrow()
 })
 it('登记与真实导入/渲染相符，注释和同名标签不能替代消费', () => {
   const required = ['AppShell','BottomNavigation','PageWorkspace','AppDrawer','AppDialog','EntryReceipt','EntrySaveBar','FormField','AppStateBlock']
   expect(() => assertComponentRegistration(source, design, required)).not.toThrow()
   expect(() => assertComponentRegistration(source, design.replace('`PageWorkspace`','`Other`'), required)).toThrow()
   expect(() => assertComponentRegistration(['<!-- import AppDrawer from "./AppDrawer.vue" -->\n<template><AppDrawer /></template>'], design, ['AppDrawer'])).toThrow()
 })
 it('组件颜色只消费 token，受控私有颜色反例被拒绝', () => {
   for (const file of source) expect(() => assertNoPrivateColors(file)).not.toThrow()
   expect(() => assertNoPrivateColors('<template><div /></template><style>.x{color:#ff0000}</style>')).toThrow('私有颜色')
   expect(() => assertNoPrivateColors('<template><div /></template><style>.x{color:var(--color-text)}</style>')).not.toThrow()
   expect(() => assertNoPrivateColors('<template><div /></template><style>#abc{background:url("icons.svg#abc");content:"#abc";color:var(--color-text)}</style>')).not.toThrow()
 })
 it('个人页面维持四态、路径与四个导航顺序，没有身份或管理员登记', () => {
   const names = routes.flatMap(route => 'name' in route ? [String(route.name)] : [])
   expect(() => assertPageRegistration(pageRegistry, names, design)).not.toThrow()
   expect(() => assertPageRegistration([...pageRegistry, pageRegistry[0]], names, design)).toThrow('重复')
   expect(() => assertPageRegistration(pageRegistry, names.slice(1), design)).toThrow('路由')
   expect(pageRegistry.filter(p=>p.navigation==='primary').map(p=>p.path)).toEqual(['/entry','/reports','/ledger','/me'])
   for (const page of pageRegistry) expect(page.states).toEqual(['ready','loading','empty','error'])
   expect(read('router/index.ts')).not.toMatch(/useSessionStore|requiresAuthentication|\/login|\/admin/)
 })
})
