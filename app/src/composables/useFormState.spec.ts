import { computed, ref } from 'vue'
import { expect, it } from 'vitest'
import { useFieldValidation, useFormState } from './useFormState'

it('未修改、恢复中、无效和互斥时不记为提交，重复触发不会获得第二次执行权', () => {
  const dirty = ref(false), valid = ref(true), submitting = ref(false), restoring = ref(false), blocked = ref(false)
  const form = useFormState({ dirty, valid, submitting, restoring, blocked })
  expect(form.pristine.value).toBe(true)
  expect(form.beginSubmit()).toBe(false)
  dirty.value = true
  for (const flag of [restoring, blocked]) {
    flag.value = true
    expect(form.canReset.value).toBe(false)
    expect(form.beginSubmit()).toBe(false)
    flag.value = false
  }
  valid.value = false
  expect(form.canReset.value).toBe(true)
  expect(form.beginSubmit()).toBe(false)
  expect(form.submitted.value).toBe(false)
  valid.value = true
  expect(form.beginSubmit()).toBe(true)
  expect(form.busy.value).toBe(true)
  expect(form.beginSubmit()).toBe(false)
  form.endSubmit()
  expect(form.submitted.value).toBe(true)
  expect(form.canSave.value).toBe(true)
  form.resetSubmission()
  dirty.value = false
  expect(form.submitted.value).toBe(false)
  expect(form.canReset.value).toBe(false)
})

it('编辑只撤下本字段反馈，重置不改变真实有效性', () => {
  const validation = computed(() => ({ amount: '格式错误', name: undefined, channel: '请选择渠道' }))
  const fields = useFieldValidation(validation)
  expect(fields.valid.value).toBe(false)
  expect(fields.fieldErrors.value).toEqual({})
  fields.errors.name = '名称重复'
  fields.touch('amount')
  expect(fields.fieldErrors.value).toEqual({ amount: '格式错误', name: '名称重复' })
  fields.edit('amount')
  expect(fields.fieldErrors.value).toEqual({ name: '名称重复' })
  fields.edit('name')
  expect(fields.fieldErrors.value).toEqual({})
  fields.touch('channel')
  fields.resetValidation()
  expect(fields.fieldErrors.value).toEqual({})
  expect(fields.valid.value).toBe(false)
})
