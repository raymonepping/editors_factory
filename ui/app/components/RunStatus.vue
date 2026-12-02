<script setup lang="ts">
import type { RunState } from '~/composables/useEventStream'

defineProps<{ run: RunState }>()

const LABEL: Record<RunState['status'], string> = {
  idle: 'Ready',
  running: 'Running',
  completed: 'Finished',
  ended: 'Ended early',
  failed: 'Failed',
  stalled: 'Stalled',
}
const COLOR: Record<RunState['status'], string> = {
  idle: 'var(--color-state-neutral)',
  running: 'var(--color-state-live)',
  completed: 'var(--color-state-neutral)', // the result line says whether it went well
  ended: 'var(--color-state-warning)',
  failed: 'var(--color-state-critical)',
  stalled: 'var(--color-state-warning)',
}
</script>

<template>
  <span class="run-status">
    <span role="status" class="state-pill" :style="{ color: COLOR[run.status] }">{{ LABEL[run.status] }}</span>
    <span v-if="run.status !== 'idle'" class="mono run-elapsed">{{ formatSeconds(run.elapsedSeconds) }}</span>
    <span v-if="run.status === 'ended'" class="run-note">The work was not handed on, so nothing was repaired.</span>
    <span v-if="run.status === 'stalled'" class="run-note">No activity for six minutes. Reset to start again.</span>
  </span>
</template>

<style scoped>
.run-status { display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.run-elapsed { font-size: 13px; color: var(--color-text-secondary); }
.run-note { font-size: 12px; color: var(--color-text-muted); }
</style>
