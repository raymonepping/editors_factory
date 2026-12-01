<script setup lang="ts">
// prompts/v2/02_06 — the recoverable micro-DAG's own dashboard section.
// Its own route, not folded into Overview — mirrors agent-d.vue's own
// precedent of keeping a genuinely distinct execution model in its own
// place rather than crowding the v1 story.
import { apiErrorMessage } from '~/composables/useDemoApi'
import type { AuthorityMechanism, DagNodeKey, FaultInjectionMode, Profile, WorkflowMode } from '~/types/factory'

definePageMeta({ layout: 'dashboard' })

const {
  demoMode,
  dagTopology,
  dagNarrativeSteps,
  setDemoModeLocal,
  refreshDagTopology,
  resetLocalState,
  refreshFactoryState,
  refreshAuthority,
  run,
} = useEventStream()
const { canOperate } = useSession()

// prompts/frontend/01_04: Graph is the existing, unchanged default —
// nobody's current workflow shifts under them. Story reads the same
// already-fetched dagTopology, no re-fetch on switch.
const activeTab = ref<'graph' | 'story'>('graph')

const {
  getDemoMode,
  setDemoMode,
  getWorkflowMode,
  setWorkflowMode,
  getFaultInjectionMode,
  setFaultInjectionMode,
  getAuthorityMechanism,
  setAuthorityMechanism,
  initDagRun,
  resetDemo,
  retryDagNode,
} = useDemoApi()

const workflowMode = ref<WorkflowMode | null>(null)
const faultInjectionMode = ref<FaultInjectionMode | null>(null)
const authorityMechanism = ref<AuthorityMechanism | null>(null)
// The CURRENT run's own stored workflow_mode, independent of the
// selector above (which reflects what the NEXT run will get). Fetched
// fresh here rather than trusted from the shared demoMode ref — found
// live, reported three times: demoMode is shared across pages and
// nothing refreshes it after a reset performed on a different page
// (Overview's own onReset only refreshes factory-state/authority), so
// an operator landing on /dag after resetting elsewhere could see a
// stale value here otherwise. Same reasoning workflowMode/
// faultInjectionMode above already fetch fresh rather than trust
// shared state.
const currentRunWorkflowMode = ref<WorkflowMode | null>(null)
const switching = ref(false)
const starting = ref(false)
const startError = ref<string | null>(null)
const drawerOpen = ref(false)
const selectedNode = ref<DagNodeKey | null>(null)

// True exactly when clicking Start would 409 for the reason this page
// has now seen reported three times: the selector says recoverable_dag,
// but the current run was created before that switch and still carries
// its old mode. Surfaced before the click, not only after it fails.
const modeMismatch = computed(() =>
  workflowMode.value === 'recoverable_dag' &&
  currentRunWorkflowMode.value !== null &&
  currentRunWorkflowMode.value !== 'recoverable_dag',
)

async function refreshCurrentRunWorkflowMode() {
  const mode = await getDemoMode()
  currentRunWorkflowMode.value = mode.currentRunWorkflowMode
}

onMounted(async () => {
  const [wm, fm, am] = await Promise.all([
    getWorkflowMode(),
    getFaultInjectionMode(),
    getAuthorityMechanism(),
    refreshCurrentRunWorkflowMode(),
  ])
  workflowMode.value = wm.workflowMode
  faultInjectionMode.value = fm.faultInjectionMode
  authorityMechanism.value = am.authorityMechanism
  if (demoMode.value?.runId) refreshDagTopology(demoMode.value.runId)
})

// A v2 run is "active" (controls disabled) once its own DAG has been
// initialized and hasn't reached a terminal status yet — mirrors
// HumanRequest.vue's own reset-arms-controls pattern for v1.
const runActive = computed(() => {
  const status = dagTopology.value?.run?.status
  return status === 'pending' || status === 'running'
})

const controlSummary = computed(() =>
  [
    demoMode.value?.profile?.toUpperCase(),
    workflowMode.value,
    faultInjectionMode.value && `fault: ${faultInjectionMode.value}`,
    authorityMechanism.value,
  ].filter(Boolean).join(' · ').replaceAll('_', ' '),
)

// The current run captured these controls when it was created, so a change
// only reaches the next one.
const controlsChanged = ref(false)

async function changeControl(change: () => Promise<void>) {
  switching.value = true
  startError.value = null
  try {
    await change()
    controlsChanged.value = true
  } catch (err) {
    startError.value = apiErrorMessage(err, 'Could not change this control.')
  } finally {
    switching.value = false
  }
}

async function onProfileChange(profile: Profile) {
  await changeControl(async () => {
    const mode = await setDemoMode(profile)
    setDemoModeLocal(mode)
    currentRunWorkflowMode.value = mode.currentRunWorkflowMode
  })
  // Switching profile starts a fresh run server-side, with every control as it is now.
  if (!startError.value) controlsChanged.value = false
}

function onWorkflowModeChange(mode: WorkflowMode) {
  return changeControl(async () => { workflowMode.value = (await setWorkflowMode(mode)).workflowMode })
}

function onFaultInjectionModeChange(mode: FaultInjectionMode) {
  return changeControl(async () => {
    faultInjectionMode.value = (await setFaultInjectionMode(mode)).faultInjectionMode
  })
}

function onAuthorityMechanismChange(mechanism: AuthorityMechanism) {
  return changeControl(async () => {
    authorityMechanism.value = (await setAuthorityMechanism(mechanism)).authorityMechanism
  })
}

// A run that already has a DAG, or one created before a control changed,
// cannot be started as shown: only a reset gives the next run the controls
// above. A failed run is different: it is waiting for its Retry.
const needsReset = computed(() => modeMismatch.value || controlsChanged.value || !!dagTopology.value?.run)
const verifyFailure = computed(() => {
  const node = dagTopology.value?.nodes.find((n) => n.node_key === 'verify')
  if (node?.status !== 'failed') return null
  const last = dagTopology.value?.attempts.filter((a) => a.node_id === node.node_id).at(-1)
  return last?.error_details?.message ?? 'the outcome could not be confirmed'
})
const awaitingRetry = computed(() => dagTopology.value?.run?.status === 'failed')

async function reset() {
  await resetDemo()
  resetLocalState()
  controlsChanged.value = false
  await Promise.all([refreshCurrentRunWorkflowMode(), refreshFactoryState(), refreshAuthority()])
}

async function onReset() {
  starting.value = true
  startError.value = null
  try {
    await reset()
  } catch (err) {
    startError.value = apiErrorMessage(err, 'Could not reset the factory.')
  } finally {
    starting.value = false
  }
}

async function onStartRun() {
  starting.value = true
  startError.value = null
  try {
    if (needsReset.value) await reset()
    dagTopology.value = await initDagRun()
  } catch (err) {
    startError.value = apiErrorMessage(err, 'Failed to start the micro-DAG run — see server logs.')
  } finally {
    starting.value = false
  }
}

function onSelectNode(nodeKey: DagNodeKey) {
  selectedNode.value = nodeKey
  drawerOpen.value = true
}

async function onRetry(nodeKey: DagNodeKey) {
  // Same silent-failure shape onStartRun had — found while checking this
  // page for other spots with the same gap, not from a separate report.
  // A rejected retry (node not actually 'failed' anymore, a viewer
  // without the operator role, a stale run) failed with no feedback at
  // all beyond an uncaught rejection in devtools. Reuses startError/
  // .dag-error rather than adding a second error slot — both are "the
  // last DAG action failed," shown in the same place.
  if (!dagTopology.value?.run) return
  startError.value = null
  try {
    await retryDagNode(dagTopology.value.run.run_id, nodeKey)
    refreshDagTopology(dagTopology.value.run.run_id)
  } catch (err) {
    startError.value = apiErrorMessage(err, `Failed to retry "${nodeKey}" — see server logs.`)
  }
}
</script>

<template>
  <div class="dag-page">
    <details class="dag-controls" :open="!runActive && !awaitingRetry">
      <summary class="dag-controls-summary">
        <span>Controls for the next run</span>
        <span class="mono dag-controls-values">{{ controlSummary }}</span>
      </summary>
      <WorkflowControlBar
        :profile="demoMode?.profile ?? null"
        :workflow-mode="workflowMode"
        :fault-injection-mode="faultInjectionMode"
        :authority-mechanism="authorityMechanism"
        :disabled="switching || runActive || !canOperate"
        @update:profile="onProfileChange"
        @update:workflow-mode="onWorkflowModeChange"
        @update:fault-injection-mode="onFaultInjectionModeChange"
        @update:authority-mechanism="onAuthorityMechanismChange"
      />
    </details>

    <div v-if="workflowMode === 'recoverable_dag'" class="dag-start-row">
      <button
        type="button"
        class="btn btn-primary"
        :disabled="starting || runActive || awaitingRetry || !canOperate"
        @click="onStartRun"
      >
        <span v-if="starting">Working…</span>
        <span v-else-if="runActive">Run in progress</span>
        <span v-else-if="needsReset && !awaitingRetry">Reset and start</span>
        <span v-else>Start Micro-DAG Run</span>
      </button>
      <ResetButton :disabled="starting || !canOperate" @reset="onReset" />
      <RunStatus v-if="dagTopology?.run" :run="run" />
      <p v-if="awaitingRetry" class="dag-start-hint">
        {{ verifyFailure ? `Verify: ${verifyFailure}. Retry Remediate, or reset.` : 'Retry the failed step below, or reset.' }}
      </p>
      <p v-else-if="needsReset && !runActive" class="dag-start-hint">
        The current run cannot be started again. Reset and start gives the
        next run the controls above.
      </p>
    </div>
    <p v-else class="dag-start-hint">
      Switch Execution Model to "Recoverable Micro-DAG (v2)" to start a v2 run.
    </p>
    <p v-if="!canOperate" class="dag-start-hint">View only: a factory-operator starts, retries and resets runs.</p>
    <p v-if="startError" class="dag-error" role="alert">{{ startError }}</p>

    <div class="dag-tabs" role="tablist" aria-label="Run view">
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'graph'"
        class="dag-tab"
        :class="{ 'dag-tab--active': activeTab === 'graph' }"
        @click="activeTab = 'graph'"
      >
        Graph
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'story'"
        class="dag-tab"
        :class="{ 'dag-tab--active': activeTab === 'story' }"
        @click="activeTab = 'story'"
      >
        Story
      </button>
    </div>

    <DagVisualizer
      v-show="activeTab === 'graph'"
      :topology="dagTopology"
      :can-operate="canOperate"
      @select-node="onSelectNode"
      @retry="onRetry"
    />
    <NarrativeStory v-show="activeTab === 'story'" :steps="dagNarrativeSteps" />

    <NodeAttemptDrawer
      :open="drawerOpen"
      :node-key="selectedNode"
      :topology="dagTopology"
      @close="drawerOpen = false"
    />
  </div>
</template>

<style scoped>
.dag-page {
  display: flex;
  flex-direction: column;
  gap: var(--gap-panel);
  max-width: 1100px;
}
.dag-tabs {
  display: flex;
  gap: 6px;
  border-bottom: var(--border-width) solid var(--color-border-subtle);
}
.dag-tab {
  padding: 8px 16px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-muted);
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  cursor: pointer;
}
.dag-tab:hover {
  color: var(--color-text-secondary);
}
.dag-tab--active {
  color: var(--color-text-primary);
  border-bottom-color: var(--color-accent-primary);
}
.dag-controls-summary {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  padding: 4px 2px 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
  cursor: pointer;
}
.dag-controls-values { font-size: 12px; font-weight: 400; color: var(--color-text-muted); }
.dag-start-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.dag-start-hint {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}
.dag-error {
  margin: 0;
  font-size: 12px;
  color: var(--color-state-critical);
}
</style>
