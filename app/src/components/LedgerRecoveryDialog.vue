<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import AppDrawer from './AppDrawer.vue'
import AppDialog from './AppDialog.vue'
import { useBackupPassword } from '../composables/useBackupPassword'
import FormField from './FormField.vue'
import AppRequestError from './AppRequestError.vue'
import { dataManagementState } from '../platform/dataManagementState'
import { recoveryState } from '../platform/recoveryState'
import { ledgerTransfers, type InternalSnapshot } from '../platform/ledgerTransfers'
import { dataManagement, type PreparedRestore } from '../data/management/dataManagement'
import { useBootstrapStore } from '../stores/bootstrap'
import { flushDrafts } from '../platform/draftLifecycle'
import { localOperation } from '../data/localOperation'
import { normalizeRequestError, type RequestError } from '../api/errors'
import { formatShanghaiDateTime } from '../domain/businessTime'

const bootstrap = useBootstrapStore()
const busy = ref(false)
const switching = ref(false)
const confirm = ref(false)
const confirmRescue = ref(false)
const snapshotTime = ref('')
const { password, passwordValid, fieldErrors, edit, touch, clearPassword } = useBackupPassword(false)
const incoming = ref<string>()
const prepared = ref<PreparedRestore>()
const rows = ref<InternalSnapshot[]>([])
const rescue = ref(false)
const error = ref<RequestError>()
const notice = ref('')
let controller: AbortController | undefined
let alive = true

async function release() {
  const candidate = prepared.value, file = incoming.value
  if (candidate) {
    await dataManagement.discardPrepared(candidate)
    prepared.value = undefined
  }
  if (file) {
    await ledgerTransfers.discardTransfer({ id: file })
    incoming.value = undefined
  }
}
async function refresh() {
  const status = await ledgerTransfers.listSnapshots!({ name: 'ledger' })
  if (alive) {
    rows.value = status.snapshots
    rescue.value = status.rescue
  }
}
async function run(task: (signal: AbortSignal) => Promise<void>, record = true) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  controller = new AbortController()
  let completed = false
  if (record) dataManagementState.operationError = undefined
  try {
    await localOperation(async () => {
      if (record) await ledgerTransfers.recordDataResult({ result: 'data-running' })
      await task(controller!.signal)
      completed = true
    })
  } catch (cause) {
    let failure = cause
    if (record) {
      try {
        await ledgerTransfers.recordDataResult({ result: controller?.signal.aborted ? 'data-cancelled' : 'data-failed' })
      } catch (status) {
        failure = new AggregateError([cause, status], '恢复未完成且结果记录失败。')
      }
    }
    error.value = normalizeRequestError(failure)
    dataManagementState.operationError = error.value
  } finally {
    // 销毁发生在异步准备中时，等其结束/关闭连接后再释放迟到能力，不提前删掉在用文件。
    if (!alive && !switching.value) {
      const hadPending = Boolean(prepared.value || incoming.value)
      try {
        await release()
        if (completed && hadPending && record) await ledgerTransfers.recordDataResult({ result: 'data-cancelled' })
      } catch (cause) {
        dataManagementState.operationError = normalizeRequestError(cause)
      }
    }
    busy.value = false
    clearPassword()
    controller = undefined
  }
}
function choose() {
  void run(async () => {
    await release()
    snapshotTime.value = ''
    const result = await ledgerTransfers.pickBackup()
    if (!result.cancelled) incoming.value = result.id
    else await ledgerTransfers.recordDataResult({ result: 'data-cancelled' })
  })
}
function verify() {
  if (!recoveryState.open || !incoming.value || !passwordValid.value || prepared.value) return
  void run(async signal => {
    prepared.value = await dataManagement.prepare(incoming.value!, password.value, signal)
  })
}
function selectSnapshot(id: string) {
  if (!recoveryState.open || prepared.value || !rows.value.some(row => row.id === id && row.valid)) return
  void run(async signal => {
    await release()
    prepared.value = await dataManagement.prepareSnapshot(id, signal)
    const source = rows.value.find(row => row.id === id)
    snapshotTime.value = source?.createdAt ?? ''
  })
}
function restore() {
  // 清理后的旧确认事件不再启动新操作，也不能把真实失败覆盖成 running。
  if (!recoveryState.open || !confirm.value || !prepared.value || busy.value) return
  void run(async signal => {
    const candidate = prepared.value
    if (!candidate) return
    if (!recoveryState.unavailable) await flushDrafts(true)
    switching.value = true
    let failure: unknown
    try {
      await bootstrap.replaceDataset(() => dataManagement.restore(candidate, signal, recoveryState.unavailable))
      notice.value = '账本已恢复。请核对内容，并另存外部备份。'
      confirm.value = false
    } catch (cause) {
      failure = cause
      confirm.value = false
      throw cause
    } finally {
      switching.value = false
      if (bootstrap.status === 'ready') recoveryState.unavailable = false
      try {
        await release()
      } catch (cleanup) {
        confirm.value = false
        if (failure) throw new AggregateError([failure, cleanup], '恢复和临时文件收尾均未完成，请重试打开账本。')
        throw cleanup
      }
    }
    recoveryState.open = false
  })
}
async function closed() {
  if (recoveryState.open || busy.value) return
  const cancelled = Boolean(prepared.value || incoming.value)
  try {
    await localOperation(async () => {
      await release()
      if (cancelled) await ledgerTransfers.recordDataResult({ result: 'data-cancelled' })
    })
  } catch (cause) {
    error.value = normalizeRequestError(cause)
    dataManagementState.operationError = error.value
  }
}
watch(() => recoveryState.open, open => {
  clearPassword()
  if (open) {
    notice.value = ''
    rows.value = []
    error.value = undefined
    void run(async () => {
      await release()
      await refresh()
    }, false)
  }
})
onBeforeUnmount(() => {
  alive = false
  clearPassword()
  if (!switching.value) {
    controller?.abort()
    if (!busy.value) void release().catch(cause => {
      dataManagementState.operationError = normalizeRequestError(cause)
    })
  }
})
</script>

<template>
  <Teleport to="body">
    <AppDrawer id="ledger-recovery" v-model:open="recoveryState.open" :title="recoveryState.source === 'files' ? '从文件恢复' : '恢复账本'" :busy="busy" @close="closed">
      <div class="drawer-setting-content">
        <p class="field-help">先校验并查看范围，再确认整库替换；不合并数据。恢复时点之后的新增和修改不会保留。</p>
        <p v-if="recoveryState.unavailable" class="field-help">原账本暂时无法打开。恢复前会保全原始文件；请勿卸载 App。空间不足或文件关闭失败时停止替换。</p>
        <template v-if="recoveryState.source !== 'files' && !prepared">
          <p v-if="!busy && !rows.length">暂无内部快照，请选择已导出的备份文件。</p>
          <ul class="settings-disclosure-list" aria-label="内部快照">
            <li v-for="row in rows" :key="row.id">
              <button type="button" :disabled="busy || !row.valid" @click="selectSnapshot(row.id)">
                <span>{{ Number.isFinite(Date.parse(row.createdAt)) ? formatShanghaiDateTime(row.createdAt) : '无法读取时间' }}</span>
                <span class="disclosure-value">{{ row.valid ? '待校验' : '文件不可用' }}</span>
              </button>
            </li>
          </ul>
          <button type="button" class="secondary-button" :disabled="busy" @click="run(refresh,false)">刷新内部快照</button>
        </template>
        <button v-if="!prepared" type="button" class="secondary-button" :disabled="busy" @click="choose">{{ incoming ? '重新选择备份文件' : '选择备份文件' }}</button>
        <FormField v-if="incoming && !prepared" field-id="recovery-password" label="备份密码" :error="fieldErrors.password">
          <input id="recovery-password" v-model="password" type="password" autocomplete="current-password" :disabled="busy" maxlength="1024"
              :aria-invalid="Boolean(fieldErrors.password) || undefined" @input="edit('password')" @focusout="touch('password')">
        </FormField>
        <button v-if="incoming && !prepared" type="button" class="primary-button" :disabled="busy || !passwordValid" @click="verify">{{ busy ? '正在校验备份' : '校验备份' }}</button>
        <template v-if="prepared">
          <p>备份时间：{{ formatShanghaiDateTime(snapshotTime || prepared.manifest.createdAt) }}</p>
          <p>账目 {{ prepared.manifest.tables.ledger_entry ?? 0 }} 笔，调整 {{ prepared.manifest.tables.expense_adjustment ?? 0 }} 笔，草稿 {{ prepared.manifest.tables.ledger_draft ?? 0 }} 份。</p>
          <button type="button" class="primary-button" :disabled="busy" @click="confirm=true">确认恢复范围</button>
          <button type="button" class="secondary-button" :disabled="busy" @click="run(async () => {await release();await ledgerTransfers.recordDataResult({result:'data-cancelled'})})">重新选择恢复来源</button>
        </template>
        <p v-if="notice" role="status">{{ notice }}</p>
        <p v-if="rescue" class="field-help">已保留一组原始故障文件，不是可恢复的健康快照。新的故障不会覆盖它；只有确定不再需要时才清除。</p>
        <button v-if="rescue && !prepared" type="button" class="text-action danger-text" :disabled="busy" @click="confirmRescue=true">清除原始故障保全副本</button>
        <button v-if="busy && !switching" type="button" class="text-action" @click="controller?.abort()">取消当前操作</button>
        <AppRequestError v-if="error" title="恢复未完成" :error="error" :show-retry="false" />
      </div>
    </AppDrawer>
    <AppDialog id="recovery-confirm" v-model:open="confirm" title="用备份替换当前账本？" :description="recoveryState.unavailable ? '先保全无法打开的原始文件，再整体替换为选定备份。恢复时点之后的数据不合并保留。' : '先生成本机保护快照，再整体替换为选定备份。恢复时点之后的数据不合并保留。'" confirm-label="确认恢复" :confirm-disabled="!prepared" danger :busy="busy" @confirm="restore">
      <AppRequestError v-if="error" title="恢复未完成" :error="error" :show-retry="false" />
    </AppDialog>
    <AppDialog id="rescue-clear-confirm" v-model:open="confirmRescue" title="清除原始故障保全副本？" description="仅清除上次恢复前保留的原始文件，不改变当前账本、快照或外部备份。清除后无法再分析或找回其中的数据。" confirm-label="确认清除副本" :confirm-disabled="!rescue || Boolean(prepared)" danger :busy="busy" @confirm="run(async () => {await ledgerTransfers.discardRescue!({name:'ledger'});confirmRescue=false;await refresh()})" />
  </Teleport>
</template>
