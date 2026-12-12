import { ref } from 'vue'

/** 通知由页面独立持有，连续两次同文案也重新计时。关闭时机统一交给 AppToast。 */
export function useFeedback() {
  const toastOpen = ref(false)
  const toastMessage = ref('')
  const toastKind = ref<'success' | 'error'>('success')
  let sequence = 0
  const notificationKey = ref('')
  function notify(message: string, kind: 'success' | 'error' = 'success') {
    toastMessage.value = message
    toastKind.value = kind
    notificationKey.value = String(++sequence)
    toastOpen.value = true
  }
  return { toastOpen, toastMessage, toastKind, notificationKey, notify }
}
