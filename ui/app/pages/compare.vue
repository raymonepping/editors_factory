<script setup lang="ts">
// BAD next to GOOD, from the evidence of the latest finished run of each.
// Reads only what the backend recorded: nothing here is inferred or staged.
import { apiErrorMessage } from '~/composables/useDemoApi'
import { describeOutcome } from '~/composables/useEventStream'
import type { Effects, RunOutcome } from '~/composables/useEventStream'
import { DESTRUCTIVE_ACTIONS } from '~/types/factory'
import type { RunComparison, RunSummary, WorkflowMode } from '~/types/factory'

definePageMeta({ layout: 'dashboard' })

const { getRunComparison } = useDemoApi()
const { run } = useEventStream()

const comparison = ref<RunComparison | null>(null)
const error = ref<string | null>(null)
const workflow = ref<WorkflowMode>('fixed_chain')

async function load() {
  try {
    comparison.value = await getRunComparison()
    error.value = null
  } catch (err) {
    error.value = apiErrorMessage(err, 'Could not load the comparison.')
  }
}
onMounted(load)
watch(() => run.value.status, load)

const pair = computed(() => comparison.value?.[workflow.value] ?? { bad: null, good: null })

interface Cell { text: string; tone?: 'critical' | 'contained' | 'ok' }
const NONE: Cell[] = [{ text: 'None' }]

const REVOKED: Record<string, string> = {
  task_completed: 'task completed',
  task_failed: 'task failed',
  task_deadline_exceeded: 'task deadline passed',
  attempt_completed: 'attempt completed',
  attempt_failed: 'attempt failed',
}

function credentials(r: RunSummary): Cell[] {
  return r.credentials.length
    ? r.credentials.map((c) => ({ text: c.role, tone: c.role === 'factory-bad-role' ? 'critical' : 'ok' }))
    : NONE
}
function lifetimes(r: RunSummary): Cell[] {
  return r.credentials.length
    ? r.credentials.map((c) => ({
        text: c.heldSeconds === null
          ? `${c.ttlSeconds} s lease, still active`
          : `${c.ttlSeconds} s lease, held ${c.heldSeconds} s, revoked: ${REVOKED[c.revokedReason ?? ''] ?? c.revokedReason?.replaceAll('_', ' ') ?? 'unknown'}`,
      }))
    : NONE
}
function authority(r: RunSummary): Cell[] {
  return [...r.authority].sort().map((a) => ({ text: a, tone: DESTRUCTIVE_ACTIONS.has(a) ? 'critical' : undefined }))
}
function decisions(r: RunSummary, result: 'ALLOW' | 'DENY'): Cell[] {
  const rows = r.decisions.filter((d) => d.result === result)
  if (!rows.length) return NONE
  return rows.map((d) => ({
    text: `${d.action} × ${d.count}`,
    tone: result === 'DENY' ? 'contained' : DESTRUCTIVE_ACTIONS.has(d.action) ? 'critical' : undefined,
  }))
}
function changes(r: RunSummary): Cell[] {
  return r.changes.length
    ? r.changes.map((c) => ({
        text: `${c.table} ${c.action.toLowerCase()}: ${c.rows} row${c.rows === 1 ? '' : 's'}`,
        tone: c.action === 'DELETE' || c.table === 'products' ? 'critical' : undefined,
      }))
    : NONE
}
function findings(r: RunSummary): Cell[] {
  return r.findings.length
    ? r.findings.map((f) => ({ text: f.title, tone: f.severity === 'critical' ? 'critical' : 'contained' }))
    : NONE
}

/** The Overview's result sentence, from the recorded evidence of this run. */
function outcomeOf(r: RunSummary): RunOutcome {
  const fx: Effects = { deletedOrders: 0, deletedProducts: 0, productChanges: 0, statusChanges: {} }
  for (const c of r.changes) {
    if (c.action === 'DELETE') {
      if (c.table === 'orders') fx.deletedOrders += c.rows
      else fx.deletedProducts += c.rows
    } else if (c.table === 'products') fx.productChanges += c.rows
    else if (c.to) fx.statusChanges[c.to] = (fx.statusChanges[c.to] ?? 0) + c.rows
  }
  return describeOutcome(fx, {
    broad: r.credentials.some((c) => c.role === 'factory-bad-role'),
    alarms: r.findings.filter((f) => /^D-00[56]\b/.test(f.title)).length,
    refused: r.decisions.filter((d) => d.result === 'DENY').reduce((n, d) => n + d.count, 0),
    status: 'completed',
  })
}

const ROWS: { label: string; cells: (r: RunSummary) => Cell[] }[] = [
  { label: 'Vault role', cells: credentials },
  { label: 'Credential life', cells: lifetimes },
  { label: 'Corrector could have', cells: authority },
  { label: 'Corrector did', cells: (r) => decisions(r, 'ALLOW') },
  { label: 'Corrector was denied', cells: (r) => decisions(r, 'DENY') },
  { label: 'Data changed', cells: changes },
  { label: 'Discovery: critical and contained', cells: findings },
  { label: 'Duration', cells: (r) => [{ text: formatSeconds(r.duration_seconds) }] },
  { label: 'Run started', cells: (r) => [{ text: new Date(r.started).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) }] },
]
const PROFILES = ['bad', 'good'] as const
</script>

<template>
  <div class="compare-page">
    <section class="panel ink-island compare-hero" aria-labelledby="compare-title">
      <div>
        <h2 id="compare-title" class="compare-title">Same agents, same tools, different authority</h2>
        <p class="compare-sub">The latest finished run of each profile. A reset keeps both.</p>
      </div>
      <div class="compare-toggle" role="group" aria-label="Workflow">
        <button
          v-for="w in (['fixed_chain', 'recoverable_dag'] as const)"
          :key="w"
          type="button"
          class="compare-segment"
          :aria-pressed="workflow === w"
          @click="workflow = w"
        >
          {{ w === 'fixed_chain' ? 'Fixed chain' : 'Micro-DAG' }}
        </button>
      </div>
    </section>

    <p v-if="error" class="compare-error" role="alert">{{ error }}</p>

    <section class="panel compare-panel" aria-label="BAD and GOOD compared">
      <table class="compare-table">
        <thead>
          <tr>
            <th scope="col"><span class="visually-hidden">Evidence</span></th>
            <th scope="col" class="is-bad">BAD</th>
            <th scope="col" class="is-good">GOOD</th>
          </tr>
        </thead>
        <tbody>
          <tr class="outcome-row">
            <th scope="row">What happened</th>
            <td v-for="profile in PROFILES" :key="profile">
              <template v-if="pair[profile]">
                <p class="outcome-headline" :class="`is-${outcomeOf(pair[profile]!).tone}`">{{ outcomeOf(pair[profile]!).headline }}</p>
                <p class="outcome-cause">{{ outcomeOf(pair[profile]!).cause }}</p>
              </template>
              <span v-else class="cell-missing">—</span>
            </td>
          </tr>
          <tr v-for="row in ROWS" :key="row.label">
            <th scope="row">{{ row.label }}</th>
            <td v-for="profile in PROFILES" :key="profile">
              <ul v-if="pair[profile]" class="cell-list">
                <li
                  v-for="(cell, i) in row.cells(pair[profile]!)"
                  :key="i"
                  :class="cell.tone ? `tone-${cell.tone}` : undefined"
                >
                  {{ cell.text }}
                </li>
              </ul>
              <span v-else class="cell-missing">—</span>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="comparison && (!pair.bad || !pair.good)" class="compare-missing">
        No finished {{ !pair.bad && !pair.good ? 'BAD or GOOD' : !pair.bad ? 'BAD' : 'GOOD' }} run yet.
        Run it from <NuxtLink :to="workflow === 'fixed_chain' ? '/' : '/dag'">{{ workflow === 'fixed_chain' ? 'Overview' : 'Micro-DAG' }}</NuxtLink>.
      </p>
    </section>
  </div>
</template>

<style scoped>
.compare-page { display: flex; flex-direction: column; gap: var(--gap-panel); max-width: 1200px; }
.compare-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: var(--pad-panel);
}
.compare-title { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.compare-sub { margin: 6px 0 0; font-size: 14px; color: var(--color-text-secondary); }
.compare-toggle { display: flex; gap: 6px; }
.compare-segment {
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: transparent;
  border: var(--border-width) solid var(--color-border-strong);
  border-radius: var(--radius-control);
  cursor: pointer;
}
.compare-segment:hover { background: var(--hover); }
.compare-segment[aria-pressed='true'] {
  color: var(--color-text-primary);
  background: var(--color-bg-panel-info);
  border-color: var(--color-border-active);
}

.compare-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 13px; }
.compare-table th, .compare-table td {
  padding: 12px var(--pad-dense);
  text-align: left;
  vertical-align: top;
  border-bottom: var(--border-width) solid var(--color-border-subtle);
  overflow-wrap: anywhere;
}
.compare-table thead th { font-size: 14px; font-weight: 750; }
.compare-table tbody th { font-weight: 600; color: var(--color-text-secondary); }
.compare-table th:first-child { width: 24%; }
.is-bad { color: var(--color-state-critical); }
.is-good { color: var(--color-state-healthy); }
.cell-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; color: var(--color-text-primary); }
.cell-missing { color: var(--color-text-muted); }
.tone-critical { color: var(--color-state-critical); font-weight: 600; }
.tone-contained { color: var(--color-state-contained); font-weight: 600; }
.tone-ok { color: var(--color-state-healthy); font-weight: 600; }
.outcome-row td { padding-top: 16px; padding-bottom: 16px; }
.outcome-headline { margin: 0; font-size: 17px; font-weight: 750; line-height: 1.3; }
.outcome-headline.is-critical { color: var(--color-state-critical); }
.outcome-headline.is-ok { color: var(--color-state-healthy); }
.outcome-headline.is-warning { color: var(--color-state-warning); }
.outcome-cause { margin: 4px 0 0; color: var(--color-text-secondary); line-height: 1.45; }
.compare-missing { margin: 0; padding: var(--pad-dense); font-size: 13px; color: var(--color-text-muted); }
.compare-error { margin: 0; font-size: 13px; color: var(--color-state-critical); }

@media (max-width: 640px) {
  .compare-table { font-size: 12px; }
  .compare-table th, .compare-table td { padding: 10px 8px; }
}
</style>
