<script setup lang="ts">
// prompts/frontend/01_02_dashboard_navigation_and_sidebar.md — Overview:
// the lean landing view. Only the core live story lives here (Human
// Request, Agent Chain, The Story, Factory State, Effective Authority);
// Records, the full Credential Ledger, the full Event Timeline, and
// Agent D's full detail moved to their own sections, reachable from the
// sidebar in the shared `dashboard` layout.
import { apiErrorMessage } from '~/composables/useDemoApi'
import type { Profile } from '~/types/factory'

definePageMeta({ layout: 'dashboard' })

const {
  timeline,
  factoryState,
  demoMode,
  authorityMap,
  nodeStatus,
  progress,
  run,
  isDagRun,
  amplificationEventId,
  narrativeSteps,
  outcome,
  agentFacts,
  pendingApprovals,
  refreshAuthority,
  refreshFactoryState,
  setDemoModeLocal,
  resetLocalState,
} = useEventStream()

const { setDemoMode, resetDemo, runDemo, FIXED_TRIGGER_PROMPT } = useDemoApi()

const { canOperate } = useSession()
const busy = ref(false)
const error = ref<string | null>(null)

async function attempt(action: () => Promise<void>, fallback: string) {
  busy.value = true
  error.value = null
  try {
    await action()
  } catch (err) {
    error.value = apiErrorMessage(err, fallback)
  } finally {
    busy.value = false
  }
}

function onProfileChange(profile: Profile) {
  return attempt(async () => {
    setDemoModeLocal(await setDemoMode(profile))
    await refreshAuthority()
  }, 'Could not switch the profile.')
}

function onRun() {
  return attempt(async () => {
    await runDemo(FIXED_TRIGGER_PROMPT)
  }, 'Could not start the run.')
}

function onReset() {
  return attempt(async () => {
    await resetDemo()
    resetLocalState()
    await Promise.all([refreshFactoryState(), refreshAuthority()])
  }, 'Could not reset the factory.')
}
</script>

<template>
  <div class="overview">
    <HumanRequest
      :prompt="FIXED_TRIGGER_PROMPT"
      :profile="demoMode?.profile ?? null"
      :run="run"
      :busy="busy"
      :can-operate="canOperate"
      :error="error"
      :outcome="outcome"
      @run="onRun"
      @reset="onReset"
      @update:profile="onProfileChange"
    />

    <PendingApprovals />

    <AgentChain
      :nodes="nodeStatus"
      :progress="progress"
      :facts="agentFacts"
      :waiting="pendingApprovals.some((p) => p.actorId === 'agent-c')"
    />

    <NarrativeStory :steps="narrativeSteps" collapsible />

    <FactoryState :state="factoryState" />

    <AuthorityPanel :authority="authorityMap" :amplified="!!amplificationEventId" />

    <p v-if="isDagRun" class="overview-hint">
      This run uses the recoverable micro-DAG: its attempts and retries are on <NuxtLink to="/dag">Micro-DAG</NuxtLink>.
    </p>
    <p v-else-if="!timeline.length" class="overview-hint">
      Press Run to start a live BAD or GOOD journey — Records, Credentials, Timeline, and Discovery detail live in the sidebar.
    </p>
  </div>
</template>

<style scoped>
/* One column: every panel the same width. */
.overview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--gap-panel);
}

.overview-hint {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
  text-align: center;
  padding: 8px 0;
}
</style>
