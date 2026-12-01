<script setup lang="ts">
import type { RunState } from '~/composables/useEventStream'
import type { Profile } from '~/types/factory'

defineProps<{
  prompt: string
  profile: Profile | null
  run: RunState
  busy: boolean
  canOperate: boolean
  error: string | null
}>()
const emit = defineEmits<{ run: []; reset: []; 'update:profile': [Profile] }>()
</script>

<template>
  <section class="panel ink-island" aria-labelledby="human-request-title">
    <div class="panel-header">
      <h2 id="human-request-title" class="panel-title">Human request</h2>
      <ProfileSwitch
        :model-value="profile"
        :disabled="busy || !canOperate || run.status === 'running'"
        @update:model-value="(p) => emit('update:profile', p)"
      />
    </div>
    <div class="flex flex-col gap-4 p-5">
      <p class="console-prompt mono">{{ prompt }}</p>
      <div class="flex items-center gap-3 flex-wrap">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="busy || !canOperate || run.status === 'running'"
          @click="emit('run')"
        >
          Run
        </button>
        <ResetButton :disabled="busy || !canOperate" @reset="emit('reset')" />
        <RunStatus :run="run" />
      </div>
      <p v-if="!canOperate" class="console-note">View only: a factory-operator starts and resets runs.</p>
      <p v-if="error" class="console-note is-error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<style scoped>
/* Inside the ink island, --color-bg-shell resolves to the light-on-ink
 * value (a faint white well), so the prompt reads as an inset console. */
.console-prompt {
  padding: 12px 14px;
  border-radius: var(--radius-control);
  background: var(--color-bg-shell);
  border: var(--border-width) solid var(--color-border-subtle);
  color: var(--color-text-primary);
  font-size: 14px;
  line-height: 1.5;
}
.console-note { margin: 0; font-size: 13px; color: var(--color-text-muted); }
.console-note.is-error { color: var(--color-state-critical); }
</style>
