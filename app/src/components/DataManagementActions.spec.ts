// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ backup: vi.fn(),prepare: vi.fn(),restore: vi.fn(),clear: vi.fn(),
  save: vi.fn(),pick: vi.fn(),discardDb: vi.fn(),discard: vi.fn(),record: vi.fn(),status: vi.fn(),snapshots: vi.fn(),prepareSnapshot: vi.fn(),flush: vi.fn() }))
vi.mock('../data/management/dataManagement', () => ({ dataManagement: { backup: state.backup,prepare: state.prepare,restore: state.restore,clear: state.clear,prepareSnapshot:state.prepareSnapshot,discardPrepared: (candidate: {name:string})=>state.discardDb({name:candidate.name}) } }))
vi.mock('../platform/ledgerTransfers', () => ({ ledgerTransfers: { saveTransfer: state.save,pickBackup: state.pick,discardDatabase: state.discardDb,discardTransfer: state.discard,recordDataResult: state.record,dataStatus: state.status,listSnapshots:state.snapshots } }))
vi.mock('../platform/draftLifecycle', () => ({ flushDrafts: state.flush }))
vi.mock('../platform/backupLifecycle', () => ({ backupStatus: {} }))
vi.mock('../stores/bootstrap', () => ({ useBootstrapStore: () => ({ status:'ready',datasetId: 'original',replaceDataset: async (work: () => Promise<void>) => work() }) }))
vi.mock('./AppDrawer.vue', () => ({ default: defineComponent({ props: ['open','id'],emits: ['update:open'],setup: (props,{ slots,emit }) => () => props.open ? h('section',{ 'data-drawer': props.id },[slots.default?.(),h('button',{ onClick: () => emit('update:open',false) },'关闭面板')]) : null }) }))
vi.mock('./AppDialog.vue', () => ({ default: defineComponent({ props: ['open','confirmLabel'],emits: ['confirm','update:open'],setup: (props,{ emit,slots }) => () => props.open ? h('section',[slots.default?.(),h('button',{ onClick: () => emit('confirm') },props.confirmLabel)]) : null }) }))
import DataManagementActions from './DataManagementActions.vue'
import LedgerRecoveryDialog from './LedgerRecoveryDialog.vue'
import { recoveryState, openRecovery } from '../platform/recoveryState'
import { dataManagementState } from '../platform/dataManagementState'
let app: App,root: HTMLElement
const button = (text: string) => [...document.querySelectorAll('button')].find(item => item.textContent?.trim()===text)!
async function click(text: string) { await vi.waitFor(()=>expect(button(text)?.disabled).toBe(false));button(text).click();await nextTick() }
async function password() {
  const input = document.querySelector('input[type=password]') as HTMLInputElement
  input.value = 'password1'
  input.dispatchEvent(new Event('input',{ bubbles: true }))
  await nextTick()
}
beforeEach(async () => {
  vi.resetAllMocks()
  for (const method of [state.record,state.discard,state.discardDb,state.flush,state.restore,state.clear]) method.mockResolvedValue(undefined)
  recoveryState.open=false
  dataManagementState.operationError = undefined
  state.snapshots.mockResolvedValue({snapshots:[],rescue:false})
  state.status.mockResolvedValue({ lastResult: '暂无记录',snapshots: 0 })
  state.backup.mockResolvedValue({ id: 'backup-cap' })
  state.save.mockResolvedValue({ saved: false })
  state.pick.mockResolvedValue({ id: 'incoming',cancelled: false })
  state.prepare.mockResolvedValue({ id: 'incoming',name: 'restore_test',manifest: { createdAt: '2026-11-21T01:00:00Z',tables: { ledger_entry: 2 } } })
  root = document.createElement('ul'); document.body.append(root)
  app = createApp(defineComponent({setup:()=>()=>[h(DataManagementActions),h(LedgerRecoveryDialog)]})); app.mount(root); await nextTick()
})
afterEach(async () => { app?.unmount(); await nextTick(); document.body.innerHTML='' })
it('创建后取消保存保留同一备份，清除并隐藏密码，重新保存不再加密也不采用新密码', async () => {
  await click('创建完整备份密码加密')
  await password()
  await click('创建并保存备份')
  await vi.waitFor(() => expect(button('重新保存备份')).toBeDefined())
  expect(state.flush).toHaveBeenCalledWith(true)
  expect(document.querySelector('input[type=password]')).toBeNull()
  await click('重新保存备份')
  await vi.waitFor(() => expect(state.save).toHaveBeenCalledTimes(2))
  expect(state.backup).toHaveBeenCalledOnce()
  expect(state.save.mock.calls.map(call=>call[0].id)).toEqual(['backup-cap','backup-cap'])
  const drawer=document.querySelector('[data-drawer]')!
  await click('关闭面板')
  expect(state.discard).not.toHaveBeenCalled()
  expect(document.querySelector('input[type=password]')).toBeNull()
  drawer.dispatchEvent(new Event('close'))
  await vi.waitFor(() => expect(state.discard).toHaveBeenCalledWith({ id: 'backup-cap' }))
})
it('恢复及清理同时失败保留两个原因，错误能由数据集切换后的设置实例承接', async () => {
  await click('从文件恢复整库替换')
  await click('选择备份文件')
  await vi.waitFor(() => expect(document.querySelector('input[type=password]')).not.toBeNull())
  await password(); await click('校验备份')
  await vi.waitFor(() => expect(button('确认恢复范围')).toBeDefined())
  const primary = new Error('controlled-restore'),cleanup = new Error('controlled-cleanup')
  state.restore.mockRejectedValueOnce(primary); state.discardDb.mockRejectedValueOnce(cleanup)
  await click('确认恢复范围'); await click('确认恢复')
  await vi.waitFor(() => expect(dataManagementState.operationError).toBeDefined())
  expect((dataManagementState.operationError!.cause as Error).cause).toMatchObject({ errors: [primary,cleanup] })
  expect(state.record).toHaveBeenLastCalledWith({result:'data-failed'})
})

it('启动失败共用面板不读主库或落草稿，快照校验后才确认替换', async () => {
  state.snapshots.mockResolvedValue({snapshots:[{id:'snapshot-1',createdAt:'2026-11-21T01:00:00Z',bytes:100,reason:'daily',valid:true}],rescue:false})
  state.prepareSnapshot.mockResolvedValue({id:'prepared-1',name:'restore_preview',manifest:{createdAt:'2026-11-21T01:00:00Z',tables:{ledger_entry:4}}})
  openRecovery('all',true)
  await vi.waitFor(()=>expect(document.querySelector('ul[aria-label="内部快照"] button')).not.toBeNull())
  ;(document.querySelector('ul[aria-label="内部快照"] button') as HTMLButtonElement).click()
  await vi.waitFor(()=>expect(button('确认恢复范围')).toBeDefined())
  expect(state.restore).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('账目 4 笔')
  await click('确认恢复范围');await click('确认恢复')
  await vi.waitFor(()=>expect(state.restore).toHaveBeenCalledOnce())
  expect(state.restore.mock.calls[0][2]).toBe(true)
  expect(state.flush).not.toHaveBeenCalled()
  await vi.waitFor(()=>expect(recoveryState.open).toBe(false))
})
it('损坏快照不可点击，列表读取失败保留错误和文件恢复入口', async () => {
  state.snapshots.mockResolvedValue({snapshots:[{id:'broken',createdAt:'',bytes:0,reason:'unknown',valid:false}],rescue:false})
  openRecovery('snapshots')
  await vi.waitFor(()=>expect(document.querySelector('ul[aria-label="内部快照"] button')).not.toBeNull())
  expect((document.querySelector('ul[aria-label="内部快照"] button') as HTMLButtonElement).disabled).toBe(true)
  expect(state.prepareSnapshot).not.toHaveBeenCalled()
  state.snapshots.mockRejectedValue(new Error('controlled-list-failure'))
  await click('刷新内部快照')
  await vi.waitFor(()=>expect(document.body.textContent).toContain('恢复未完成'))
  expect(button('选择备份文件')).toBeDefined()
})

it('只读查看不写结果；取消已校验预览保留原来的最近结果记录', async () => {
  openRecovery('files')
  await vi.waitFor(()=>expect(button('选择备份文件')?.disabled).toBe(false))
  expect(state.record).not.toHaveBeenCalled()
  await click('选择备份文件');await vi.waitFor(()=>expect(document.querySelector('input[type=password]')).not.toBeNull())
  await password();await click('校验备份')
  await vi.waitFor(()=>expect(button('确认恢复范围')).toBeDefined())
  const drawer=document.querySelector('[data-drawer="ledger-recovery"]')!
  await click('关闭面板');drawer.dispatchEvent(new Event('close'))
  await vi.waitFor(()=>expect(state.record).toHaveBeenLastCalledWith({result:'data-cancelled'}))
  expect(state.restore).not.toHaveBeenCalled()
})
it('销毁时等待准备结束才清理迟到能力', async () => {
  let done!:(value:unknown)=>void
  state.prepare.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve}))
  openRecovery('files');await click('选择备份文件')
  await vi.waitFor(()=>expect(document.querySelector('input[type=password]')).not.toBeNull())
  await password();await click('校验备份')
  await vi.waitFor(()=>expect(state.prepare).toHaveBeenCalledOnce())
  app.unmount()
  expect(state.discardDb).not.toHaveBeenCalled()
  done({id:'late',name:'restore_late',manifest:{createdAt:'2026-11-21T01:00:00Z',tables:{}}})
  await vi.waitFor(()=>expect(state.discardDb).toHaveBeenCalledExactlyOnceWith({name:'restore_late'}))
  await vi.waitFor(()=>expect(state.record).toHaveBeenLastCalledWith({result:'data-cancelled'}))
})

it('显式重试清除旧失败提示；只读打开保留失败，文件取消记录真实终态',async()=>{
  const {normalizeRequestError}=await import('../api/errors')
  dataManagementState.operationError=normalizeRequestError(new Error('previous-failure'))
  openRecovery('files')
  await vi.waitFor(()=>expect(button('选择备份文件')?.disabled).toBe(false))
  expect(dataManagementState.operationError).toBeDefined()
  state.pick.mockRejectedValueOnce(new Error('controlled-picker-failure'))
  await click('选择备份文件')
  await vi.waitFor(()=>expect(state.record).toHaveBeenLastCalledWith({result:'data-failed'}))
  expect(dataManagementState.operationError).toBeDefined()
  state.pick.mockResolvedValueOnce({cancelled:true})
  await click('选择备份文件')
  await vi.waitFor(()=>expect(state.record).toHaveBeenLastCalledWith({result:'data-cancelled'}))
  expect(dataManagementState.operationError).toBeUndefined()
  expect(document.querySelector('input[type=password]')).toBeNull()
})

it('恢复失败且清理成功后关闭失效确认，保留失败终态并可重新选择恢复', async () => {
  await click('从文件恢复整库替换')
  await click('选择备份文件')
  await vi.waitFor(() => expect(document.querySelector('input[type=password]')).not.toBeNull())
  await password()
  await click('校验备份')
  await vi.waitFor(() => expect(button('确认恢复范围')).toBeDefined())
  await click('确认恢复范围')
  const staleConfirm = button('确认恢复')
  state.restore.mockRejectedValueOnce(new Error('controlled-restore-failure'))
  await click('确认恢复')
  await vi.waitFor(() => expect(state.record).toHaveBeenLastCalledWith({ result: 'data-failed' }))
  expect(button('确认恢复')).toBeUndefined()
  expect(state.discardDb).toHaveBeenCalledOnce()
  const records = state.record.mock.calls.length
  staleConfirm.click()
  await nextTick()
  expect(state.record).toHaveBeenCalledTimes(records)
  expect(state.restore).toHaveBeenCalledOnce()
  expect(dataManagementState.operationError).toBeDefined()
  await click('选择备份文件')
  await vi.waitFor(() => expect(document.querySelector('input[type=password]')).not.toBeNull())
  await password()
  await click('校验备份')
  await vi.waitFor(() => expect(button('确认恢复范围')).toBeDefined())
  await click('确认恢复范围')
  await click('确认恢复')
  await vi.waitFor(() => expect(recoveryState.open).toBe(false))
  expect(state.restore).toHaveBeenCalledTimes(2)
  expect(dataManagementState.operationError).toBeUndefined()
})
