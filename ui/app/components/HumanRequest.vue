<script setup lang="ts">
import type { RunOutcome, RunState } from '~/composables/useEventStream'
import type { Profile } from '~/types/factory'

defineProps<{
  prompt: string
  profile: Profile | null
  run: RunState
  busy: boolean
  canOperate: boolean
  error: string | null
  outcome: RunOutcome | null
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
      <div v-if="outcome" class="run-outcome" :class="`is-${outcome.tone}`" role="status">
        <p class="run-outcome-headline">{{ outcome.headline }}</p>
        <p class="run-outcome-cause">
          {{ outcome.cause }}
          <NuxtLink to="/compare" class="run-outcome-link">Compare BAD and GOOD</NuxtLink>
        </p>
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
/* The run's result: the sentence the audience waits for, in the run's colour. */
.run-outcome {
  padding-top: 16px;
  border-top: var(--border-width) solid var(--color-border-subtle);
}
.run-outcome-headline {
  margin: 0;
  font-size: clamp(24px, 2.4vw, 34px);
  font-weight: 750;
  letter-spacing: -0.02em;
  line-height: 1.15;
}
.run-outcome.is-critical .run-outcome-headline { color: var(--color-state-critical); }
.run-outcome.is-ok .run-outcome-headline { color: var(--color-state-healthy); }
.run-outcome.is-warning .run-outcome-headline { color: var(--color-state-warning); }
.run-outcome-cause {
  margin: 6px 0 0;
  max-width: 70ch;
  font-size: 15px;
  line-height: 1.5;
  color: var(--color-text-primary);
}
.run-outcome-link {
  margin-left: 6px;
  white-space: nowrap;
  color: var(--color-text-secondary);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.run-outcome-link:hover { color: var(--color-text-primary); }
.console-note { margin: 0; font-size: 13px; color: var(--color-text-muted); }
.console-note.is-error { color: var(--color-state-critical); }
</style>
