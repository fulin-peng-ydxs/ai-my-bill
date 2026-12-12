<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import AppDrawer from './AppDrawer.vue'
import AppDialog from './AppDialog.vue'
import { useBackupPassword } from '../composables/useBackupPassword'
import FormField from './FormField.vue'
import { openRecovery } from '../platform/recoveryState'
import AppRequestError from './AppRequestError.vue'
import AppStatusNotice from './AppStatusNotice.vue'
import { dataManagement } from '../data/management/dataManagement'
import { ledgerTransfers } from '../platform/ledgerTransfers'
import { flushDrafts } from '../platform/draftLifecycle'
import { backupStatus } from '../platform/backupLifecycle'
import { dataManagementState } from '../platform/dataManagementState'
import { useBootstrapStore } from '../stores/bootstrap'
import { localOperation } from '../data/localOperation'
import { normalizeRequestError, type RequestError } from '../api/errors'
import { formatShanghaiBusinessDate } from '../domain/businessTime'

const bootstrap = useBootstrapStore()
const mode = ref<'backup' | 'status'>('backup')
const open = ref(false), confirmClear = ref(false), busy = ref(false)
const error = ref<RequestError>(), notice = ref('')
const { password, passwordValid, fieldErrors, edit, touch, clearPassword } = useBackupPassword(true)
const exported = ref<string>()
const snapshots = ref(0), lastResult = ref('暂无恢复或清空记录')
let controller: AbortController | undefined
let switching = false
let clearDataset = ''
const rows = computed(() => [
  { key: 'backup',label: '创建完整备份',value: '密码加密' },
  { key: 'restore',label: '从文件恢复',value: '整库替换' },
  { key: 'status',label: '最近数据管理结果',value: lastResult.value },
  { key: 'clear',label: '清空本机数据',value: '删除内部数据' },
] as const)
const title = computed(() => mode.value === 'backup' ? '创建完整备份' : '最近数据管理结果')

const refreshing = ref(false)
async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    const status = await localOperation(() => ledgerTransfers.dataStatus())
    snapshots.value = status.snapshots
    lastResult.value = status.lastResult
  } catch (cause) { error.value = normalizeRequestError(cause) }
  finally { refreshing.value = false }
}
async function run(task: (signal: AbortSignal) => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  dataManagementState.operationError = undefined
  controller = new AbortController()
  try {
    await localOperation(() => ledgerTransfers.recordDataResult({ result: 'data-running' }))
    await localOperation(() => task(controller!.signal))
  } catch (cause) {
    error.value = normalizeRequestError(cause)
    dataManagementState.operationError = error.value
    await ledgerTransfers.recordDataResult({ result: controller?.signal.aborted ? 'data-cancelled' : 'data-failed' }).catch(() => {})
  }
  finally { busy.value = false; clearPassword(); controller = undefined; void refresh() }
}
async function releaseFiles() {
  const id = exported.value
  if (id) {await ledgerTransfers.discardTransfer({ id });exported.value = undefined}
}
async function select(key: string) {
  if (busy.value || open.value || confirmClear.value) return
  error.value = undefined
  notice.value = ''
  if (key === 'restore') { openRecovery('files');return }
  if (key === 'clear') {
    clearDataset = bootstrap.datasetId
    confirmClear.value = true
    return
  }
  mode.value = key as typeof mode.value
  open.value = true
  if (key === 'status') await refresh()
}
function backup() {
  if (!open.value || mode.value !== 'backup' || exported.value || !passwordValid.value) return
  void run(async signal => {
    await flushDrafts(true)
    const result = await dataManagement.backup(password.value,signal)
    exported.value = result.id
    const { saved } = await ledgerTransfers.saveTransfer({ id: result.id,filename: `我的账单-${formatShanghaiBusinessDate()}.mybill` })
    notice.value = saved ? '完整备份已保存，请保管备份文件及密码。' : '已取消保存，可以重新保存；账本未改变。'
  })
}
function saveAgain() {
  if (!open.value || !exported.value) return
  void run(async () => {
    const result = await ledgerTransfers.saveTransfer({ id: exported.value!,filename: `我的账单-${formatShanghaiBusinessDate()}.mybill` })
    notice.value = result.saved ? '完整备份已保存。' : '已取消保存，账本未改变。'
  })
}
function clear() {
  if (!confirmClear.value || !clearDataset || clearDataset !== bootstrap.datasetId) return
  void run(async signal => {
    switching = true
    try { await bootstrap.replaceDataset(() => dataManagement.clear(clearDataset,signal)) }
    finally { switching = false }
  })
}
async function drawerClosed() {
  if (open.value || switching || busy.value) return
  try {
    await releaseFiles()
    await refresh()
  } catch (cause) {
    error.value = normalizeRequestError(cause)
    dataManagementState.operationError = error.value
  }
}
// 密码立即清除；能力/预览等正文状态等原生 close 事件再释放，退场期间保持原内容。
watch(open, value => { if (!value && !switching) clearPassword() })
watch(() => dataManagementState.operationError, value => { error.value = value })
onMounted(refresh)
onBeforeUnmount(() => {
  if (!switching) {
    controller?.abort()
    void releaseFiles().catch(cause => { dataManagementState.operationError = normalizeRequestError(cause) })
  }
})
</script>

<template>
  <li v-for="row in rows" :key="row.key">
    <button type="button" :disabled="busy" :class="{ 'danger-text': row.key === 'clear' }" @click="select(row.key)">
      <span>{{ row.label }}</span><span class="disclosure-value">{{ row.value }}</span><ChevronRight :size="18" aria-hidden="true" />
    </button>
  </li>
  <li v-if="backupStatus.error">
    <AppStatusNotice title="内部快照尚未完成" :error="backupStatus.error" message="账本仍可使用，请重新打开 App 后查看或创建外部备份。" />
  </li>
  <li v-if="dataManagementState.operationError">
    <AppStatusNotice title="数据管理未完成" :error="dataManagementState.operationError" message="请先查看最近数据管理结果，再选择重试；不要卸载 App。" />
  </li>
  <Teleport to="body">
    <AppDrawer id="data-management" v-model:open="open" :title="title" :busy="busy" @close="drawerClosed">
      <div class="drawer-setting-content">
        <template v-if="mode === 'backup'">
          <p class="field-help">包含账目、字典、模板、偏好、草稿和回收站。请保管密码，忘记后无法恢复该文件。</p>
          <FormField v-if="!exported" field-id="backup-password" label="备份密码" :error="fieldErrors.password" help="至少 8 个字符；密码仅用于备份文件。">
            <input id="backup-password" v-model="password" type="password" autocomplete="new-password" :disabled="busy" maxlength="1024"
              :aria-invalid="Boolean(fieldErrors.password) || undefined" @input="edit('password')" @focusout="touch('password')">
          </FormField>
          <button v-if="!exported" type="button" class="primary-button" :disabled="busy || !passwordValid" @click="backup">{{ busy ? '正在创建备份' : '创建并保存备份' }}</button>
          <button v-else type="button" class="primary-button" :disabled="busy" @click="saveAgain">重新保存备份</button>
        </template>
        <template v-else>
          <p>{{ lastResult }}</p><p class="field-help">内部快照 {{ snapshots }} 份，合计保留最近 7 份。内部快照随 App 清空或卸载删除，请另存外部备份。</p>
          <button type="button" class="secondary-button" :disabled="busy || refreshing" @click="refresh">刷新结果</button>
          <button type="button" class="secondary-button" :disabled="busy || refreshing || !snapshots" @click="!busy && !refreshing && snapshots && openRecovery('snapshots')">恢复内部快照</button>
        </template>
        <p v-if="notice" role="status">{{ notice }}</p>
        <button v-if="busy && !switching" type="button" class="text-action" @click="controller?.abort()">取消当前操作</button>
        <AppRequestError v-if="error" title="数据操作未完成" :error="error" :show-retry="false" />
      </div>
    </AppDrawer>
    <AppDialog id="clear-ledger-confirm" v-model:open="confirmClear" title="清空本机全部数据？" description="删除本机账目、字典修改、模板、偏好、草稿、回收站、全部内部快照及原始故障保全副本，重新开始空账本。已保存到“文件”的外部备份不会删除。" confirm-label="确认清空" :confirm-disabled="!clearDataset || clearDataset !== bootstrap.datasetId" danger :busy="busy" @confirm="clear">
      <AppRequestError v-if="error" title="清空未完成" :error="error" :show-retry="false" />
    </AppDialog>
  </Teleport>
</template>
