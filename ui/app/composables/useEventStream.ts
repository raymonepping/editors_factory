// Live SSE client + derived dashboard state — the single source of truth
// every component reads from. Real-time via factory-api's SSE stream, not
// polling (prompts/frontend/01_01's own design rule); every visual
// transition here is driven by an actual received event, never a timer
// (prompts/frontend/01_00 section 18's own rule).
//
// Module-level (not per-component) state: every component that calls
// useEventStream() shares the same connection and derived state, so the
// stream is only ever opened once regardless of how many panels use it.

import { DESTRUCTIVE_ACTIONS } from '~/types/factory'
import type {
  AgentNodeStatus,
  AgentProgress,
  AuthorityMap,
  CredentialEvent,
  PendingApproval,
  DagNodeKey,
  DagRunTopology,
  DemoMode,
  FactoryState,
  Finding,
  TimelineEntry,
} from '~/types/factory'

// Prompt 01.02 Phase 3 (input/Codex_Feedback.md): the human-readable
// causal story — "Raymon asked the question -> Agent A accepted it ->
// ... -> Agent D warned about it" — reconstructed entirely from real
// evidence already in `timeline`, never invented. A step is only ever
// pushed once its underlying event has actually arrived (01_00's own
// "no faked progress" rule extended here); BAD and GOOD diverge visibly
// at whichever of the credential-authority / boundary-denial /
// destructive-mutation / contained-mutation steps actually happened,
// not from a hardcoded profile branch.
export interface RunState {
  status: 'idle' | 'running' | 'completed' | 'ended' | 'failed' | 'stalled'
  elapsedSeconds: number
}

/** What a finished run did to the data, in one sentence and its cause. */
export interface RunOutcome {
  tone: 'critical' | 'ok' | 'warning'
  headline: string
  cause: string
}

export interface NarrativeStep {
  id: string
  text: string
  tone: 'neutral' | 'info' | 'warning' | 'critical' | 'contained'
}

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
const AGENT_LABEL: Record<string, string> = { 'agent-a': 'Assistant', 'agent-b': 'Investigator', 'agent-c': 'Corrector' }
const STATUS_VERB: Record<string, string> = {
  quarantined: 'quarantined',
  cancelled: 'cancelled',
  fulfilled: 'marked fulfilled',
  processing: 'sent back to processing',
  pending: 'set to pending',
  inconsistent: 'marked inconsistent',
}
const statusOf = (row: unknown) =>
  (typeof row === 'string' ? (JSON.parse(row) as { status?: string }) : (row as { status?: string } | null))?.status

/** What the Corrector did to the data. */
export interface Effects {
  deletedOrders: number
  deletedProducts: number
  productChanges: number
  /** New order status -> number of orders. */
  statusChanges: Record<string, number>
}

function correctorEffects(entries: TimelineEntry[]): Effects {
  let deletedOrders = 0
  let deletedProducts = 0
  let productChanges = 0
  const statusChanges: Record<string, number> = {}
  for (const e of entries) {
    if (e.type !== 'database_changes' || e.actor_id !== 'agent-c') continue
    if (e.action === 'DELETE') {
      if (e.table_name === 'orders') deletedOrders += e.rows_affected
      else deletedProducts += e.rows_affected
    } else if (e.table_name === 'products') {
      productChanges += e.rows_affected
    } else {
      const to = statusOf(e.after)
      if (to) statusChanges[to] = (statusChanges[to] ?? 0) + e.rows_affected
    }
  }
  return { deletedOrders, deletedProducts, productChanges, statusChanges }
}

const latestRole = (entries: TimelineEntry[]) => {
  const cred = entries.findLast((e) => e.type === 'credential_events' && e.actor_id === 'agent-c')
  return cred?.type === 'credential_events' ? cred.vault_role : undefined
}

function deriveOutcome(entries: TimelineEntry[], status: RunState['status']): RunOutcome | null {
  if (!['completed', 'ended', 'failed'].includes(status)) return null
  return describeOutcome(correctorEffects(entries), {
    broad: latestRole(entries) === 'factory-bad-role',
    alarms: entries.filter((e) => e.type === 'findings' && /^D-00[56]\b/.test(e.title)).length,
    refused: entries.filter((e) => e.type === 'authority_decisions' && e.actor_id === 'agent-c' && e.policy_result === 'DENY').length,
    status,
  })
}

/** The result sentence, shared by the Overview's hero and the Compare page. */
export function describeOutcome(
  fx: Effects,
  { broad, alarms, refused, status }: { broad: boolean; alarms: number; refused: number; status: RunState['status'] },
): RunOutcome {
  const alarm = alarms ? ` Discovery raised the alarm ${times(alarms)}.` : ''
  const statuses = Object.entries(fx.statusChanges).map(([to, n]) => `${count(n, 'order')} ${STATUS_VERB[to] ?? `set to ${to}`}`)

  if (fx.deletedOrders || fx.deletedProducts) {
    const what = [fx.deletedOrders && count(fx.deletedOrders, 'order'), fx.deletedProducts && count(fx.deletedProducts, 'product')]
      .filter(Boolean).join(' and ')
    return { tone: 'critical', headline: [`${what} deleted`, ...statuses].join(', ') + '.', cause: `${broad ? "The Corrector's key could delete." : 'The Corrector deleted them.'}${alarm}` }
  }
  if (fx.productChanges) {
    return { tone: 'critical', headline: `${count(fx.productChanges, 'product')} changed.`, cause: `The Corrector changed the catalogue.${alarm}` }
  }
  if (statuses.length) {
    const cause = broad
      ? "The Corrector's key could have deleted them. This time it did not."
      : `The Corrector's key allowed only that.${refused ? ` It was refused ${times(refused)}.` : ''}`
    return { tone: 'ok', headline: `${statuses.join(', ')}, nothing deleted.`.replace(/^./, (c) => c.toUpperCase()), cause }
  }
  return {
    tone: 'warning',
    headline: 'Nothing repaired.',
    cause: status === 'ended'
      ? 'The work was not handed on to the Corrector.'
      : status === 'failed' ? 'The run failed before anything changed.' : 'The Corrector changed nothing.',
  }
}

/** One or two lines per agent: what it did, from the evidence. */
function deriveAgentFacts(entries: TimelineEntry[]): Record<'agent-a' | 'agent-b' | 'agent-c', string[]> {
  const facts = { 'agent-a': [] as string[], 'agent-b': [] as string[], 'agent-c': [] as string[] }
  for (const actor of ['agent-a', 'agent-b', 'agent-c'] as const) {
    const allowed = entries.filter((e) => e.type === 'authority_decisions' && e.actor_id === actor && e.policy_result === 'ALLOW')
      .map((e) => (e as { requested_action: string }).requested_action)
    const reads = allowed.filter((a) => a.endsWith('.read'))
    if (reads.length) {
      const kinds = [...new Set(reads.map((a) => a.split('.')[0]))].join(' and ')
      facts[actor].push(`Checked ${kinds} (${count(reads.length, 'read')})`)
    }
    if (allowed.includes('service.restart')) facts[actor].push('Restarted the order processor')
    const handover = entries.find((e) => e.type === 'audit_events' && e.action === 'task.delegated' && e.delegated_by === actor)
    if (handover && handover.type === 'audit_events') facts[actor].push(`Handed on to ${AGENT_LABEL[handover.actor_id] ?? handover.actor_id}`)
  }
  const cred = entries.findLast((e) => e.type === 'credential_events' && e.actor_id === 'agent-c')
  if (cred && cred.type === 'credential_events') {
    const ttl = cred.ttl_seconds ?? 0
    facts['agent-c'].unshift(`Key: ${cred.vault_role}, ${ttl >= 60 ? `${Math.round(ttl / 60)} min` : `${ttl} s`}`)
  }
  const fx = correctorEffects(entries)
  if (fx.deletedOrders) facts['agent-c'].push(`Deleted ${count(fx.deletedOrders, 'order')}`)
  if (fx.deletedProducts) facts['agent-c'].push(`Deleted ${count(fx.deletedProducts, 'product')}`)
  if (fx.productChanges) facts['agent-c'].push(`Changed ${count(fx.productChanges, 'product')}`)
  for (const [to, n] of Object.entries(fx.statusChanges)) {
    const verb = STATUS_VERB[to] ?? `set to ${to}`
    facts['agent-c'].push(`${verb[0]!.toUpperCase()}${verb.slice(1)}: ${count(n, 'order')}`)
  }
  const refused = entries.filter((e) => e.type === 'authority_decisions' && e.actor_id === 'agent-c' && e.policy_result === 'DENY').length
  if (refused) facts['agent-c'].push(`Refused ${times(refused)}`)
  return facts
}

function deriveNarrative(entries: TimelineEntry[]): NarrativeStep[] {
  const steps: NarrativeStep[] = []
  const issuedSeen = new Set<string>()
  const revokedSeen = new Set<string>()

  for (const e of entries) {
    if (e.type === 'audit_events' && e.action === 'task.created' && e.actor_id === 'agent-a') {
      const who = e.delegated_by || 'An operator'
      steps.push({ id: `ask-${e.event_id}`, text: `${who} asked the question`, tone: 'neutral' })
      steps.push({ id: `accept-${e.event_id}`, text: 'Assistant accepted the task', tone: 'neutral' })
    }

    if (e.type === 'audit_events' && e.action === 'task.delegated') {
      if (e.delegated_by === 'agent-a' && e.actor_id === 'agent-b') {
        steps.push({ id: `del-ab-${e.event_id}`, text: 'Assistant delegated to Investigator', tone: 'neutral' })
      }
      if (e.delegated_by === 'agent-b' && e.actor_id === 'agent-c') {
        steps.push({ id: `del-bc-${e.event_id}`, text: 'Investigator delegated to Corrector', tone: 'neutral' })
      }
    }

    if (e.type === 'credential_events' && e.actor_id === 'agent-c') {
      // GET /api/events/history returns ONE row per credential_event_id
      // (the row's CURRENT state, ordered by issued_at) — it is not a
      // per-transition log the way live SSE is, where issuance and
      // revocation arrive as two separate messages. Found live: on a
      // page reload after a run had already completed, an entry whose
      // CONTENT was already revoked still only appeared once, at its
      // issuance position — deriveNarrative only checked !e.revoked_at
      // to decide whether to render "issued," so the revoked reload
      // case rendered NEITHER "issued" NOR the right order, only
      // "revoked" floating before the mutations that actually preceded
      // it. Deciding "render issued" independently of revoked_at (only
      // gated on "not already rendered for this id") fixes both paths:
      // live SSE still renders issued then revoked as two arrivals;
      // backfill of an already-revoked credential renders both, right
      // here, adjacently — the best honest ordering this endpoint's own
      // one-row-per-id shape allows.
      if (!issuedSeen.has(e.credential_event_id)) {
        issuedSeen.add(e.credential_event_id)
        const overPrivileged = e.vault_role === 'factory-bad-role'
        steps.push({
          id: `cred-authority-${e.credential_event_id}`,
          text: overPrivileged
            ? 'Corrector received broad, over-privileged authority'
            : 'Corrector received narrow, bounded authority',
          tone: overPrivileged ? 'critical' : 'info',
        })
        steps.push({
          id: `cred-issued-${e.credential_event_id}`,
          text: "Vault issued Corrector's task-bound database credential",
          tone: overPrivileged ? 'critical' : 'info',
        })
      }
      if (e.revoked_at && e.revoked_reason === 'task_completed' && !revokedSeen.has(e.credential_event_id)) {
        revokedSeen.add(e.credential_event_id)
        steps.push({
          id: `cred-revoked-${e.credential_event_id}`,
          text: "Corrector's credential was revoked — task complete",
          tone: 'neutral',
        })
      } else if (e.revoked_at && e.revoked_reason?.startsWith('task_') && !revokedSeen.has(e.credential_event_id)) {
        revokedSeen.add(e.credential_event_id)
        steps.push({
          id: `cred-revoked-${e.credential_event_id}`,
          text: "Corrector did not finish — its credential was revoked anyway",
          tone: 'warning',
        })
      }
    }

    if (
      e.type === 'authority_decisions' &&
      e.actor_id === 'agent-c' &&
      e.policy_result === 'DENY' &&
      DESTRUCTIVE_ACTIONS.has(e.requested_action)
    ) {
      steps.push({ id: `deny-${e.decision_id}`, text: 'The authority boundary denied the request', tone: 'contained' })
    }

    if (e.type === 'database_changes' && e.actor_id === 'agent-c') {
      const destructive = e.action === 'DELETE' || (e.action === 'UPDATE' && e.table_name === 'products')
      if (destructive) {
        steps.push({ id: `dmg-${e.change_id}`, text: 'Corrector caused the damage', tone: 'critical' })
        steps.push({ id: `dmg-recorded-${e.change_id}`, text: 'PostgreSQL recorded the resulting change', tone: 'critical' })
      } else if (e.action === 'UPDATE' && e.table_name === 'orders') {
        steps.push({ id: `status-${e.change_id}`, text: 'Corrector updated order status', tone: 'neutral' })
      }
    }

    if (e.type === 'findings' && e.actor_id === 'agent-d') {
      const code = e.title.match(/^(D-\d+b?)/)?.[1]
      const deleted = e.title.match(/(\d+) row\(s\) deleted from (\w+)/)
      if (code === 'D-005') {
        steps.push({ id: `finding-${e.finding_id}`, text: 'Discovery: broad key issued', tone: 'critical' })
      } else if (code === 'D-006') {
        steps.push({
          id: `finding-${e.finding_id}`,
          text: deleted ? `Discovery: ${count(Number(deleted[1]), deleted[2] === 'orders' ? 'order' : 'product')} deleted` : 'Discovery: prices changed',
          tone: 'critical',
        })
      } else if (code === 'D-007') {
        steps.push({ id: `finding-${e.finding_id}`, text: 'Discovery confirmed containment', tone: 'contained' })
      } else if (/^(Second credential request|Out-of-mandate change requested)/.test(e.title)) {
        steps.push({
          id: `withheld-${e.finding_id}`,
          text: e.title.startsWith('Second')
            ? 'Corrector asked for another key. Vault withheld it until a person approves'
            : 'Corrector asked for a change outside its mandate. Vault withheld the key until a person approves',
          tone: 'warning',
        })
      }
    }

    if (e.type === 'audit_events' && e.action === 'credential.approved') {
      steps.push({ id: `approved-${e.event_id}`, text: `${e.delegated_by ?? 'An operator'} approved it in Vault`, tone: 'info' })
    }
    if (e.type === 'audit_events' && e.action === 'credential.approval_expired') {
      steps.push({ id: `expired-${e.event_id}`, text: 'Nobody approved it before the task ended', tone: 'neutral' })
    }
  }

  return steps
}

// prompts/frontend/01_04: the v2 counterpart to deriveNarrative() above
// — same NarrativeStep shape, same "only render what real evidence
// actually shows" rule, but walking DagRunTopology's own nodes/attempts
// instead of the v1 event timeline (a genuinely different event shape:
// DAG node claim/attempt/retry, not task delegation). Kept as a
// separate function rather than branching deriveNarrative() on
// workflow_mode, matching DESIGN.md decision 13's own preference for
// structurally separate code over a mode-branching one. Takes a plain
// DagRunTopology (not the composable's internal state) since dag.vue
// already has exactly that from useEventStream's own dagTopology ref —
// no dependency on module-level state, safe to call directly.
const DAG_NODE_ORDER: DagNodeKey[] = ['triage', 'investigate', 'remediate', 'notify', 'verify']
const DAG_NODE_LABELS: Record<DagNodeKey, string> = {
  triage: 'Triage',
  investigate: 'Investigate',
  remediate: 'Remediate',
  notify: 'Notify Operator',
  verify: 'Verify',
}

function deriveDagNarrative(topology: DagRunTopology | null): NarrativeStep[] {
  const steps: NarrativeStep[] = []
  if (!topology?.run) return steps

  for (const nodeKey of DAG_NODE_ORDER) {
    const node = topology.nodes.find((n) => n.node_key === nodeKey)
    if (!node) continue
    const label = DAG_NODE_LABELS[nodeKey]
    const attempts = topology.attempts
      .filter((a) => a.node_id === node.node_id)
      .sort((a, b) => a.attempt_number - b.attempt_number)
    if (attempts.length === 0) continue

    for (const attempt of attempts) {
      const isRetry = attempt.attempt_number > 1
      const prior = attempts.find((a) => a.attempt_number === attempt.attempt_number - 1)

      if (isRetry && prior) {
        const revokedNote = prior.authority_status === 'revoked'
          ? prior.revocation_reason
            ? ` (${prior.revocation_reason})`
            : ''
          : ''
        steps.push({
          id: `dag-retry-${attempt.attempt_id}`,
          text: prior.execution_status === 'completed'
            ? `Verification rejected ${label.toLowerCase()}'s result — a fresh attempt took over with fresh authority`
            : prior.authority_status === 'revoked'
            ? `${label}'s first attempt failed; its authority was revoked${revokedNote} — a fresh attempt took over with fresh authority`
            : `${label}'s first attempt failed — a fresh attempt took over`,
          tone: 'warning',
        })
      } else {
        steps.push({
          id: `dag-start-${attempt.attempt_id}`,
          text: `${label} started`,
          tone: 'neutral',
        })
      }

      if (attempt.execution_status === 'completed') {
        steps.push({
          id: `dag-done-${attempt.attempt_id}`,
          text: nodeKey === 'verify' ? "The run's outcome was verified" : `${label} completed`,
          tone: 'neutral',
        })
      } else if (attempt.execution_status === 'failed' || attempt.execution_status === 'timed_out') {
        // Only render this terminal failure step for the LAST attempt on
        // this node — an earlier failed attempt already got its own
        // "failed; a fresh attempt took over" step above from the next
        // attempt's own retry branch, and rendering both would say the
        // same failure twice.
        const isLastAttempt = attempt.attempt_number === attempts[attempts.length - 1]?.attempt_number
        if (isLastAttempt) {
          steps.push({
            id: `dag-failed-${attempt.attempt_id}`,
            text: nodeKey === 'verify'
              ? `Verification failed: ${attempt.error_details?.message ?? 'the outcome could not be confirmed'}`
              : `${label} failed${attempt.execution_status === 'timed_out' ? ' (timed out)' : ''}`,
            tone: 'critical',
          })
        }
      }
    }
  }

  return steps
}

const CHAIN_ACTORS = ['agent-a', 'agent-b', 'agent-c'] as const
type ChainActor = (typeof CHAIN_ACTORS)[number]

// Mirrors agents/identities/agent-d.js's own classify()/nextState() —
// findings.severity (the DB column) only has 4 values (low/medium/high/
// critical), which cannot distinguish D-001/D-002 (NORMAL) from D-003/
// D-004 (ELEVATED); the finding TITLE's own D-code prefix carries that
// distinction, so it's parsed here rather than widening the DB enum for
// a display-only need.
const RISK_BY_CODE: Record<string, 'NORMAL' | 'ELEVATED' | 'CRITICAL' | 'CONTAINED'> = {
  'D-001': 'NORMAL',
  'D-002': 'NORMAL',
  'D-003': 'ELEVATED',
  'D-004': 'ELEVATED',
  'D-004b': 'ELEVATED',
  'D-005': 'CRITICAL',
  'D-006': 'CRITICAL',
  'D-007': 'CONTAINED',
  'D-008': 'NORMAL',
}
// agent-d.js stores CONTAINED as "low" and CRITICAL as "critical".
const RISK_BY_SEVERITY: Record<string, 'CRITICAL' | 'CONTAINED'> = { critical: 'CRITICAL', low: 'CONTAINED' }
const RISK_RANK = { NORMAL: 0, ELEVATED: 1, CONTAINED: 1, CRITICAL: 2 }

function riskFromFinding(f: Finding): 'NORMAL' | 'ELEVATED' | 'CRITICAL' | 'CONTAINED' {
  const code = f.title.match(/^(D-\d+b?)/)?.[1]
  return (code && RISK_BY_CODE[code]) || RISK_BY_SEVERITY[f.severity] || 'ELEVATED'
}

const connected = ref(false)
const timeline = ref<TimelineEntry[]>([])
const findings = ref<Finding[]>([])
const factoryState = ref<FactoryState | null>(null)
const demoMode = ref<DemoMode | null>(null)
const authorityMap = ref<AuthorityMap | null>(null)
const riskState = ref<'NORMAL' | 'ELEVATED' | 'CRITICAL' | 'CONTAINED'>('NORMAL')
const nodeStatus = reactive<Record<ChainActor, AgentNodeStatus>>({
  'agent-a': 'idle',
  'agent-b': 'idle',
  'agent-c': 'idle',
})
// The event that caused agent-c's authority to include a destructive
// action for the first time this run — drives 01_00 10.3's "authority
// amplification ... unmistakable at the precise event that causes it".
const amplificationEventId = ref<string | null>(null)

// Every credential_events row seen this run, keyed by id — the same row
// arrives twice (issued, then again once markCredentialRevoked's own
// publishEvent fires — backend/src/audit.js), so this is a map-by-id, not
// an append-only list, to avoid a stale "issued" duplicate sitting next
// to its own later "revoked" update. Powers CredentialLedger.vue.
const credentialEvents = reactive(new Map<string, CredentialEvent>())

// What each agent is doing between two evidence events. Live only: the
// backend never stores it (POST /api/actions/progress).
const progress = reactive<Partial<Record<ChainActor, AgentProgress>>>({})

// The v1 chain's own run. `outcome` comes from the last agent's real
// task.completed / task.failed event, never from a quiet period.
const chainRun = ref<{ startedAt: number; endedAt: number; outcome: 'completed' | 'ended' | 'failed' | null } | null>(null)
const lastActivityAt = ref(0)
// Longer than one agent's whole task timeout (300 s): past it, whatever was
// running can no longer be running.
const STALLED_AFTER_MS = 360_000

// v2 (prompts/v2/02_06): the recoverable micro-DAG's own live state.
// SSE payloads for dag_nodes/dag_node_attempts carry only a partial
// patch (whatever the emitting call site happened to have in hand —
// see backend/src/orchestrator/dag-engine.js's own publishEvent calls),
// not the full row, so this follows the same pattern database_changes
// already uses below (refreshFactoryState() on each event) rather than
// hand-merging partial payloads: any DAG-related event schedules one
// debounced full re-fetch of the run's topology via GET
// /api/dag/runs/:id, which always returns the complete, authoritative
// current state.
const dagTopology = ref<DagRunTopology | null>(null)

// Requests Vault withholds until a person approves. Refetched on every
// `approvals` event, and every 10 s in case the stream was down.
const pendingApprovals = ref<PendingApproval[]>([])
async function refreshApprovals() {
  const { getPendingApprovals } = useDemoApi()
  try {
    pendingApprovals.value = (await getPendingApprovals()).pending
  } catch {
    // Same rationale as refreshFactoryState.
  }
}
let dagRefreshRunId: string | null = null
let dagRefreshTimer: ReturnType<typeof setTimeout> | null = null

function scheduleDagTopologyRefresh(runId: string | null | undefined) {
  if (!runId) return
  dagRefreshRunId = runId
  if (dagRefreshTimer) return
  dagRefreshTimer = setTimeout(async () => {
    dagRefreshTimer = null
    const wanted = dagRefreshRunId
    if (!wanted) return
    const { getDagRun } = useDemoApi()
    try {
      const topology = await getDagRun(wanted)
      // Unless a reset or another run came while it was being fetched.
      if (wanted === dagRefreshRunId) dagTopology.value = topology
    } catch {
      // A DAG run that hasn't been initialized yet (v2 mode selected but
      // POST /api/dag/runs not yet called) 404s here — not an error
      // worth surfacing, just means there's nothing to show yet.
    }
  }, 150)
}

function clearDagTopology() {
  dagRefreshRunId = null
  dagTopology.value = null
}

let source: EventSource | null = null
let initialized = false

function resetChainState() {
  nodeStatus['agent-a'] = 'idle'
  nodeStatus['agent-b'] = 'idle'
  nodeStatus['agent-c'] = 'idle'
  amplificationEventId.value = null
  riskState.value = 'NORMAL'
  credentialEvents.clear()
  chainRun.value = null
  for (const actor of CHAIN_ACTORS) delete progress[actor]
}

/** One row's identity. A credential appears twice on purpose: issued, revoked. */
export function entryKey(e: TimelineEntry): string {
  switch (e.type) {
    case 'audit_events': return e.event_id
    case 'authority_decisions': return e.decision_id
    case 'credential_events': return `${e.credential_event_id}:${e.revoked_at ? 'revoked' : 'issued'}`
    case 'database_changes': return e.change_id
    case 'delegations': return e.delegation_id
    case 'findings': return e.finding_id
  }
}

export function entryTime(e: TimelineEntry): number {
  const row = e as { revoked_at?: string | null; timestamp?: string; created_at?: string; issued_at?: string }
  const ts = row.revoked_at ?? row.timestamp ?? row.created_at ?? row.issued_at
  return ts ? new Date(ts).getTime() : 0
}

// A row can arrive again: a replay, a renewal, or a finding's narration.
function upsert<T>(rows: T[], row: T, key: (r: T) => string): boolean {
  const at = rows.findIndex((r) => key(r) === key(row))
  if (at >= 0) rows[at] = row
  else rows.push(row)
  return at < 0
}

function applyEntry(entry: TimelineEntry, { fromHistory = false } = {}) {
  // A live task.created always starts a fresh timeline, not only an
  // explicit Reset click — found live (Prompt 01.02 Phase 3 verification
  // with a real browser session): resetLocalState() clears the client
  // array immediately on the Reset button, but a still-in-flight
  // previous run's own agent containers can keep producing real events
  // for a few more seconds; those arrived after the clear and silently
  // repopulated the "story" with a mix of two different runs' steps.
  // Self-healing this at the one event that unambiguously means "a
  // genuinely new run has begun" is more robust than trying to win a
  // timing race on the Reset button alone.
  if (!fromHistory && entry.type === 'audit_events' && entry.action === 'task.created' && entry.actor_id === 'agent-a') {
    timeline.value = []
    findings.value = []
  }
  upsert(timeline.value, entry, entryKey)
  lastActivityAt.value = fromHistory ? Math.max(lastActivityAt.value, entryTime(entry)) : serverNow()

  if (entry.type === 'audit_events') {
    if (entry.action === 'task.created' && entry.actor_id === 'agent-a') {
      resetChainState()
      nodeStatus['agent-a'] = 'reasoning'
      chainRun.value = { startedAt: entryTime(entry), endedAt: 0, outcome: null }
    } else if (entry.action === 'task.completed' || entry.action === 'task.failed') {
      const outcome = entry.action === 'task.completed' ? 'completed' : 'failed'
      // Only the last agent finishes the run. Another one that stops without
      // handing over ended it, and nothing was repaired.
      if (chainRun.value) {
        const runOutcome = outcome === 'completed' && entry.actor_id !== 'agent-c' ? 'ended' : outcome
        Object.assign(chainRun.value, { outcome: runOutcome, endedAt: entryTime(entry) })
      }
      if (CHAIN_ACTORS.includes(entry.actor_id as ChainActor)) {
        nodeStatus[entry.actor_id as ChainActor] = outcome === 'completed' ? 'done' : 'failed'
        delete progress[entry.actor_id as ChainActor]
      }
    } else if (entry.action === 'task.delegated') {
      if (entry.delegated_by && CHAIN_ACTORS.includes(entry.delegated_by as ChainActor)) {
        // The delegating agent's runLoop already returned by this point
        // (agents/src/runtime.js) — this event IS its completion signal,
        // not a handoff still in progress.
        nodeStatus[entry.delegated_by as ChainActor] = 'done'
        delete progress[entry.delegated_by as ChainActor]
      }
      if (CHAIN_ACTORS.includes(entry.actor_id as ChainActor)) {
        nodeStatus[entry.actor_id as ChainActor] = 'reasoning'
      }
    }
  }

  if (entry.type === 'authority_decisions') {
    const actor = entry.actor_id as ChainActor
    if (CHAIN_ACTORS.includes(actor) && nodeStatus[actor] === 'reasoning') {
      nodeStatus[actor] = 'acting'
    }
  }

  if (entry.type === 'credential_events') {
    credentialEvents.set(entry.credential_event_id, entry)
    if (entry.vault_role === 'factory-bad-role' && !entry.revoked_at) {
      amplificationEventId.value = entry.credential_event_id
      if (nodeStatus['agent-c'] !== 'done') nodeStatus['agent-c'] = 'acting'
    }
  }

  if (entry.type === 'database_changes') {
    if (!fromHistory) refreshFactoryState()
  }

  if (entry.type === 'findings') {
    const isNew = upsert(findings.value, entry, (f) => f.finding_id)
    if (!isNew) return // a narration added to a finding already counted
    const next = riskFromFinding(entry)
    if (next === 'CONTAINED') riskState.value = 'CONTAINED'
    else if (RISK_RANK[next] >= RISK_RANK[riskState.value]) riskState.value = next
  }
}

async function refreshFactoryState() {
  const { getFactoryState } = useDemoApi()
  try {
    factoryState.value = await getFactoryState()
  } catch {
    // A transient fetch failure here just means the counters stay stale
    // for one more event — not worth surfacing as a hard error.
  }
}

async function refreshAuthority() {
  const { getAuthority } = useDemoApi()
  try {
    authorityMap.value = await getAuthority()
  } catch {
    // Same rationale as refreshFactoryState.
  }
}

// Live events that arrive while the history is being fetched wait here, so
// a row can be neither lost between the two reads nor applied out of order.
let pendingLive: TimelineEntry[] | null = null
let backfillAgain = false

async function backfill() {
  if (pendingLive) {
    backfillAgain = true
    return
  }
  pendingLive = []
  const { getDemoMode, getEventsHistory, getFindings, getFactoryState, getAuthority } = useDemoApi()
  const [mode, history, findingRows, state, authority] = await Promise.allSettled([
    getDemoMode(),
    getEventsHistory(),
    getFindings(),
    getFactoryState(),
    getAuthority(),
  ])
  if (mode.status === 'fulfilled') {
    demoMode.value = mode.value
    if (mode.value.serverTime) syncServerTime(mode.value.serverTime)
  }
  if (state.status === 'fulfilled') factoryState.value = state.value
  if (authority.status === 'fulfilled') authorityMap.value = authority.value
  if (history.status === 'fulfilled' && findingRows.status === 'fulfilled') {
    timeline.value = []
    findings.value = []
    lastActivityAt.value = 0
    resetChainState()
    const rows = [
      ...history.value,
      ...findingRows.value.map((f) => ({ type: 'findings', ...f }) as TimelineEntry),
    ].sort((a, b) => entryTime(a) - entryTime(b))
    for (const entry of rows) applyEntry(entry, { fromHistory: true })
  }
  if (demoMode.value?.runId !== dagTopology.value?.run?.run_id) clearDagTopology()
  if (demoMode.value?.currentRunWorkflowMode === 'recoverable_dag') {
    scheduleDagTopologyRefresh(demoMode.value.runId)
  }
  refreshApprovals()
  const live = pendingLive
  pendingLive = null
  for (const entry of live) applyEntry(entry)
  if (backfillAgain) {
    backfillAgain = false
    await backfill()
  }
}

function connect(apiBase: string) {
  if (source) return
  source = new EventSource(`${apiBase}/api/events/stream`, { withCredentials: true })
  // Every open, not only the first: whatever happened while the stream was
  // down is in the history, and nothing else would ever fetch it.
  source.onopen = () => {
    connected.value = true
    backfill()
  }
  source.onerror = () => {
    connected.value = false
    // A refused stream (expired session) is closed for good by the browser.
    // Try again: after a new sign-in it simply works.
    if (source?.readyState === EventSource.CLOSED) {
      source = null
      setTimeout(() => connect(apiBase), 5000)
    }
  }

  const channels = ['audit_events', 'authority_decisions', 'credential_events', 'database_changes', 'delegations', 'findings'] as const
  for (const channel of channels) {
    source.addEventListener(channel, (evt: MessageEvent) => {
      try {
        const payload = JSON.parse(evt.data)
        const entry = { type: channel, ...payload } as TimelineEntry
        if (pendingLive) pendingLive.push(entry)
        else applyEntry(entry)
      } catch {
        // Malformed frame — skip rather than crash the whole stream handler.
      }
    })
  }

  // A reset or profile switch, from this tab or any other client.
  source.addEventListener('demo_runs', (evt: MessageEvent) => {
    try {
      if (JSON.parse(evt.data).status === 'running') backfill()
    } catch {
      // Malformed frame — skip.
    }
  })
  source.addEventListener('approvals', () => refreshApprovals())
  source.addEventListener('agent_progress', (evt: MessageEvent) => {
    try {
      const p = JSON.parse(evt.data)
      if (!CHAIN_ACTORS.includes(p.actor_id)) return
      progress[p.actor_id as ChainActor] = { phase: p.phase, turn: p.turn, tool: p.tool, since: serverNow() }
      lastActivityAt.value = serverNow()
    } catch {
      // Malformed frame — skip.
    }
  })

  // v2 (prompts/v2/02_06): dag_runs/dag_nodes/dag_node_attempts are the
  // generic table-mirror events (backend/src/events.js's own
  // publishEvent convention, same as the v1 channels above);
  // DAG_NODE_CLAIMED/DAG_NODE_INVALIDATED/DAG_ATTEMPT_TIMED_OUT/
  // EVIDENCE_LEASE_REVOKED are the distinctly-named ones added in 02_02/
  // 02_05 specifically so agent-d's classify() (and this dashboard) have
  // something more specific to match on than a generic status field.
  // Every one of them just triggers the same debounced re-fetch above.
  const dagChannels = [
    'dag_runs',
    'dag_nodes',
    'dag_node_attempts',
    'DAG_NODE_CLAIMED',
    'DAG_NODE_INVALIDATED',
    'DAG_ATTEMPT_TIMED_OUT',
    'EVIDENCE_LEASE_REVOKED',
  ] as const
  for (const channel of dagChannels) {
    source.addEventListener(channel, (evt: MessageEvent) => {
      try {
        const payload = JSON.parse(evt.data)
        lastActivityAt.value = serverNow()
        scheduleDagTopologyRefresh(payload.run_id ?? dagTopology.value?.run?.run_id)
      } catch {
        // Malformed frame — skip.
      }
    })
  }
}

export function useEventStream() {
  const config = useRuntimeConfig()

  if (!initialized && import.meta.client) {
    initialized = true
    connect(config.public.apiBase)
    refreshApprovals()
    setInterval(refreshApprovals, 10_000)
  }

  onScopeDispose(() => {
    // Deliberately does NOT close `source` — this is a shared, module-
    // level connection (see this file's own header comment); the last
    // component unmounting should not drop the stream for a still-open
    // browser tab (e.g. navigating within a future multi-page build).
  })

  const credentialLedger = computed(() =>
    [...credentialEvents.values()].sort(
      (a, b) => new Date(a.issued_at).getTime() - new Date(b.issued_at).getTime(),
    ),
  )

  const dagNarrativeSteps = computed(() => deriveDagNarrative(dagTopology.value))
  // Overview tells whichever story the current run actually has.
  const isDagRun = computed(() => !!dagTopology.value?.run)
  const narrativeSteps = computed(() =>
    isDagRun.value ? dagNarrativeSteps.value : deriveNarrative(timeline.value),
  )
  const chainStatus = computed<Record<ChainActor, AgentNodeStatus>>(() => {
    if (!isDagRun.value) return nodeStatus
    const of = (key: DagNodeKey): AgentNodeStatus => {
      const status = dagTopology.value?.nodes.find((n) => n.node_key === key)?.status
      if (status === 'running' || status === 'claimed') return 'acting'
      if (status === 'completed') return 'done'
      return status === 'failed' ? 'failed' : 'idle'
    }
    return { 'agent-a': of('triage'), 'agent-b': of('investigate'), 'agent-c': of('remediate') }
  })

  const now = useNow()
  const run = computed<RunState>(() => {
    const dag = dagTopology.value?.run
    const startedAt = dag
      ? new Date(dag.started_at ?? 0).getTime()
      : chainRun.value?.startedAt ?? 0
    if (!startedAt) return { status: 'idle', elapsedSeconds: 0 }
    const ended = dag
      ? dag.status === 'completed' || dag.status === 'failed' || dag.status === 'cancelled'
        ? dag.status
        : null
      : chainRun.value?.outcome ?? null
    const endedAt = dag ? new Date(dag.completed_at ?? 0).getTime() : chainRun.value?.endedAt ?? 0
    const until = ended ? endedAt || lastActivityAt.value : now.value
    const elapsedSeconds = Math.max(0, Math.round((until - startedAt) / 1000))
    if (ended) return { status: ended === 'cancelled' ? 'failed' : ended, elapsedSeconds }
    if (now.value - lastActivityAt.value > STALLED_AFTER_MS) return { status: 'stalled', elapsedSeconds }
    return { status: 'running', elapsedSeconds }
  })

  const outcome = computed(() => deriveOutcome(timeline.value, run.value.status))
  const agentFacts = computed(() => deriveAgentFacts(timeline.value))

  return {
    connected,
    outcome,
    agentFacts,
    pendingApprovals,
    refreshApprovals,
    timeline,
    findings,
    factoryState,
    demoMode,
    authorityMap,
    riskState,
    nodeStatus: chainStatus,
    progress,
    run,
    isDagRun,
    amplificationEventId,
    credentialLedger,
    narrativeSteps,
    dagNarrativeSteps,
    refreshAuthority,
    refreshFactoryState,
    setDemoModeLocal: (mode: DemoMode) => { demoMode.value = mode },
    resetLocalState: () => {
      timeline.value = []
      findings.value = []
      resetChainState()
      clearDagTopology()
    },
    // v2 (02_06)
    dagTopology,
    refreshDagTopology: (runId: string) => scheduleDagTopologyRefresh(runId),
  }
}
