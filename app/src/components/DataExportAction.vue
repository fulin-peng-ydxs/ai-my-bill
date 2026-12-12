<script setup lang="ts">
import { ChevronRight, Download, X } from 'lucide-vue-next'
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref } from 'vue'

import { cancelExport, createExport, downloadExport, getExport, type ExportRequest, type ExportResponse } from '../api/exports'
import { LocalError } from '../domain/localError'
import { normalizeRequestError } from '../api/errors'
import { createIdempotencyAttemptTracker } from '../domain/idempotency'
import { formatShanghaiBusinessDate } from '../domain/businessTime'

const props = withDefaults(defineProps<{
  request: ExportRequest
  presentation?: 'icon' | 'setting'
}>(), { presentation: 'icon' })

const emit = defineEmits<{ notify: [message: string, kind: 'success' | 'error'] }>()
const task = ref<ExportResponse>()
const submitting = ref(false)
const attempt = createIdempotencyAttemptTracker()
let active = true
let timer: ReturnType<typeof globalThis.setTimeout> | undefined
let polling: globalThis.AbortController | undefined
let pollErrorShown = false

const working = computed(() => task.value?.status === 'PENDING' || task.value?.status === 'RUNNING')
const blocked = computed(() => submitting.value || task.value?.status === 'SUCCEEDED')
const actionLabel = computed(() => blocked.value ? '正在处理导出' : working.value ? '取消数据导出' : task.value?.status === 'FAILED' ? '重试数据导出' : '导出数据')
const settingValue = computed(() => {
  if (task.value?.status === 'SUCCEEDED') return '正在保存'
  if (submitting.value || task.value?.status === 'PENDING') return '等待生成'
  if (task.value?.status === 'RUNNING') return '正在生成'
  if (task.value?.status === 'FAILED') return '生成失败，点击重试'
  return 'CSV'
})

function notify(message: string, kind: 'success' | 'error' = 'success'): void {
  emit('notify', message, kind)
}

async function act(): Promise<void> {
  if (!active || blocked.value) return
  if (working.value) { await cancel(); return }
  submitting.value = true
  try {
    task.value = await createExport(props.request, attempt.keyFor(props.request))
    schedulePoll(0)
  } catch (cause) {
    notify(normalizeRequestError(cause).message, 'error')
  } finally {
    submitting.value = false
  }
}

async function cancel(): Promise<void> {
  if (!task.value) return
  submitting.value = true
  clearPoll()
  try {
    task.value = await cancelExport(task.value.id)
    if (task.value.status === 'CANCELLED') {
      notify('导出已取消，未保留文件。')
      reset()
    } else {
      notify('已请求取消，正在停止导出。')
      schedulePoll(500)
    }
  } catch (cause) {
    notify(normalizeRequestError(cause).message, 'error')
    schedulePoll()
  } finally {
    submitting.value = false
  }
}

function schedulePoll(delay = 1000): void {
  clearPoll()
  if (!active) return
  timer = globalThis.setTimeout(() => { void poll() }, delay)
}

async function poll(): Promise<void> {
  if (!active || !task.value) return
  polling = new globalThis.AbortController()
  const currentPoll = polling
  try {
    const result = await getExport(task.value.id, currentPoll.signal)
    if (!active || currentPoll.signal.aborted) return
    task.value = result
    pollErrorShown = false
    if (task.value.status === 'PENDING' || task.value.status === 'RUNNING') schedulePoll()
    else if (task.value.status === 'SUCCEEDED') {
      if (task.value.rowCount === 0 || !task.value.downloadUrl) notify('当前范围没有可导出的数据。')
      else {
        try {
          const saved = await downloadExport(task.value.downloadUrl, `我的账单-${formatShanghaiBusinessDate()}.csv`)
          notify(saved ? `已导出 ${task.value.rowCount} 条数据。` : '已取消保存，账本未改变。')
        } catch (cause) {
          task.value = { ...task.value,status: 'FAILED',errorMessage: '文件保存未完成，请检查“文件”后重试。' }
          attempt.reset()
          notify(normalizeRequestError(cause).message,'error')
          return
        }
      }
      reset()
    } else if (task.value.status === 'CANCELLED') {
      notify('导出已取消，未保留文件。'); reset()
    } else {
      notify(task.value.errorMessage ?? (task.value.status === 'EXPIRED' ? '导出已过期，请重新导出。' : '导出失败，请重试。'), 'error')
      attempt.reset()
    }
  } catch (cause) {
    if (active && !currentPoll.signal.aborted && !(cause instanceof globalThis.DOMException && cause.name === 'AbortError')) {
      const error = normalizeRequestError(cause)
      if (cause instanceof LocalError && cause.code === 'EXPORT_EXPIRED') { reset(); notify(error.message,'error'); return }
      if (!pollErrorShown) notify(error.message, 'error')
      pollErrorShown = true
      schedulePoll(3000)
    }
  }
}

function clearPoll(): void {
  if (timer) globalThis.clearTimeout(timer)
  timer = undefined
  polling?.abort()
  polling = undefined
}

function reset(): void {
  clearPoll()
  attempt.reset()
  pollErrorShown = false
  task.value = undefined
}

onActivated(() => { active = true; if (task.value) schedulePoll(0) })
onDeactivated(() => { active = false; clearPoll() })
onBeforeUnmount(() => {
  active = false
  clearPoll()
  if (task.value) void cancelExport(task.value.id).catch(() => {})
})
</script>

<template>
  <li v-if="presentation === 'setting'">
    <button
      type="button"
      :disabled="blocked"
      :aria-label="actionLabel"
      :aria-busy="working || blocked"
      @click="act"
    >
      <span>导出全部数据</span>
      <span class="disclosure-value">{{ settingValue }}</span>
      <X
        v-if="working"
        :size="18"
        aria-hidden="true"
      />
      <ChevronRight
        v-else
        :size="18"
        aria-hidden="true"
      />
    </button>
  </li>
  <button
    v-else
    type="button"
    class="data-export-icon"
    :class="{ 'is-working': working && !blocked }"
    :aria-label="actionLabel"
    :disabled="blocked"
    :title="actionLabel"
    :aria-busy="working || blocked"
    @click="act"
  >
    <X
      v-if="working"
      :size="20"
      aria-hidden="true"
    />
    <Download
      v-else
      :size="20"
      aria-hidden="true"
    />
  </button>
</template>
