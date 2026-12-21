import { computed, ref } from 'vue'
import { backupPasswordError } from '../domain/backupPassword'
import { useFieldValidation } from './useFormState'

/** 创建和恢复各持有一份密码，操作结束同时清除值和交互状态。 */
export function useBackupPassword(creating: boolean) {
  const password = ref('')
  const validation = computed(() => ({ password: backupPasswordError(password.value, creating) }))
  const { valid, fieldErrors, edit, touch, resetValidation } = useFieldValidation(validation)
  function clearPassword() {
    password.value = ''
    resetValidation()
  }
  return { password, passwordValid: valid, fieldErrors, edit, touch, clearPassword }
}
