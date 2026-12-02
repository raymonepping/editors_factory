<script setup lang="ts">
import type { AgentNodeStatus, AgentProgress } from '~/types/factory'

type StationId = 'agent-a' | 'agent-b' | 'agent-c'

const props = defineProps<{
  nodes: Record<StationId, AgentNodeStatus>
  progress: Partial<Record<StationId, AgentProgress>>
  /** What each agent did, from the evidence. */
  facts: Record<StationId, string[]>
  /** The Corrector's request is waiting for a person. */
  waiting: boolean
}>()

// prompts/improvements/01_05_add_identity.md: friendly display names,
// distinct from the actor_id identifier (agent-a/b/c) rendered below them
// — the identifier is what actually appears in the database, JWTs, and
// Sentinel checks, so it stays visible as a precise cross-reference rather
// than being replaced outright.
const stations: { id: 'agent-a' | 'agent-b' | 'agent-c'; label: string; role: string }[] = [
  { id: 'agent-a', label: 'Assistant', role: 'agent-a' },
  { id: 'agent-b', label: 'Investigator', role: 'agent-b' },
  { id: 'agent-c', label: 'Corrector', role: 'agent-c' },
]

const STATUS_LABEL: Record<AgentNodeStatus, string> = {
  idle: 'Idle',
  reasoning: 'Reasoning',
  acting: 'Acting',
  done: 'Done',
  failed: 'Failed',
}

const now = useNow()

// What the agent is doing right now, between two evidence events.
function stepOf(id: StationId): string | null {
  const step = props.progress[id]
  if (!step || !['reasoning', 'acting'].includes(props.nodes[id])) return null
  const what = step.phase === 'tool' && step.tool
    ? `Calling ${step.tool.replaceAll('_', ' ')}`
    : `Thinking, turn ${step.turn}`
  return `${what} · ${formatSeconds(Math.max(0, Math.floor((now.value - step.since) / 1000)))}`
}

function pathActive(fromStatus: AgentNodeStatus) {
  return fromStatus === 'done'
}
</script>

<template>
  <PanelShell title="Agent chain" class="agent-chain-panel">
    <div class="chain-row">
      <template v-for="(station, i) in stations" :key="station.id">
        <div class="station" :class="`is-${nodes[station.id]}`">
          <span class="station-label">{{ station.label }}</span>
          <span class="station-role">{{ station.role }}</span>
          <span class="state-pill station-pill">{{ STATUS_LABEL[nodes[station.id]] }}</span>
          <p v-if="station.id === 'agent-c' && waiting" class="station-waiting">
            Waiting for your approval
          </p>
          <ul v-if="facts[station.id].length" class="station-facts">
            <li v-for="fact in facts[station.id]" :key="fact">{{ fact }}</li>
          </ul>
          <span v-if="stepOf(station.id)" class="station-step mono">{{ stepOf(station.id) }}</span>
        </div>
        <div
          v-if="i < stations.length - 1"
          class="connector"
          :class="{ 'is-active': pathActive(nodes[station.id]) }"
          aria-hidden="true"
        >
          <span class="connector-line" />
          <span v-if="pathActive(nodes[station.id])" class="connector-spark" />
        </div>
      </template>
    </div>
  </PanelShell>
</template>

<style scoped>
.agent-chain-panel { display: flex; flex-direction: column; }
.chain-row {
  display: flex;
  align-items: stretch;
  gap: 4px;
  padding: var(--pad-panel);
  flex-wrap: wrap;
  flex: 1;
}

.station {
  flex: 1 1 160px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: var(--pad-dense) 14px;
  border-radius: var(--radius-control);
  background: var(--color-bg-panel-raised);
  border: var(--border-width) solid var(--color-border-subtle);
  color: var(--color-text-muted);
  transition: border-color 160ms ease, box-shadow 160ms ease, color 160ms ease;
}

.station-label {
  font-size: 14px;
  font-weight: 650;
  color: var(--color-text-primary);
}
.station-role {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
}
.station-step { font-size: 11px; color: var(--color-text-secondary); }
.station-facts {
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--color-text-primary);
}
.station-waiting {
  margin: 0;
  padding: 4px 8px;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--hue-amber) 12%, transparent);
  color: var(--color-state-live);
  font-size: 13px;
  font-weight: 650;
}
.station.is-failed { border-color: var(--color-state-critical); }
.station.is-failed .station-pill { color: var(--color-state-critical); }
.station-pill { align-self: flex-start; margin-top: 4px; }

.station.is-idle { border-color: var(--color-border-subtle); }

.station.is-reasoning {
  border-color: var(--color-border-info);
  color: var(--color-text-secondary);
}
.station.is-reasoning .station-pill { color: var(--color-accent-info); }

/* Acting = live work moving: amber (the colour that replaced gold). */
.station.is-acting {
  border-color: var(--color-state-live);
  box-shadow: var(--glow-active);
  color: var(--color-text-primary);
  animation: station-breathe 2.2s ease-in-out infinite;
}
.station.is-acting .station-pill { color: var(--color-state-live); }

@keyframes station-breathe {
  0%, 100% { box-shadow: var(--glow-active); }
  50% { box-shadow: 0 0 24px color-mix(in srgb, var(--hue-amber) 45%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .station.is-acting { animation: none; }
}

.station.is-done {
  border-color: var(--color-border-info);
  color: var(--color-text-secondary);
}
.station.is-done .station-pill { color: var(--color-state-contained); }

.connector {
  position: relative;
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.connector-line {
  width: 100%;
  height: 2px;
  background: var(--color-border-subtle);
  border-radius: 2px;
}
.connector.is-active .connector-line {
  background: var(--color-state-live);
  box-shadow: var(--glow-active);
}

/* One moving highlight travels the real direction of work — 01_00
 * section 12's own rule ("one moving highlight is enough... duration
 * reflects sequence clearly rather than simulating physical speed"). */
.connector-spark {
  position: absolute;
  left: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-state-live);
  box-shadow: 0 0 8px var(--color-state-live);
  animation: connector-travel 1.4s ease-in-out infinite;
}
@keyframes connector-travel {
  0% { left: 0; opacity: 0; }
  15% { opacity: 1; }
  85% { opacity: 1; }
  100% { left: calc(100% - 6px); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .connector-spark { display: none; }
}

@media (max-width: 720px) {
  .chain-row { flex-direction: column; }
  /* In a column, a 160px basis is a height: as tall as the content instead. */
  .station { flex: 0 0 auto; }
  .connector { flex: 0 0 20px; }
  .connector-line { width: 2px; height: 100%; }
  .connector-spark { animation: none; display: none; }
}
</style>
