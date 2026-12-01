<script setup lang="ts">
// Two-click reset, shared by Overview and Micro-DAG.
defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ reset: [] }>()

const armed = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null
onUnmounted(() => { if (timer) clearTimeout(timer) })

function click() {
  if (timer) clearTimeout(timer)
  if (armed.value) {
    armed.value = false
    emit('reset')
    return
  }
  armed.value = true
  timer = setTimeout(() => { armed.value = false }, 4000)
}
</script>

<template>
  <button
    type="button"
    class="btn btn-destructive"
    :class="{ 'is-armed': armed }"
    :disabled="disabled"
    @click="click"
  >
    {{ armed ? 'Confirm reset?' : 'Reset' }}
  </button>
  <span class="reset-hint" role="status">
    <template v-if="armed">Click again: stops the run, revokes its leases and restores the catalog. The latest finished BAD and GOOD runs stay on Compare.</template>
  </span>
</template>

<style scoped>
.reset-hint {
  font-size: 12px;
  color: var(--color-text-muted);
}
</style>
