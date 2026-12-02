// The built dashboard against a stand-in API: `npm run test:ui` (builds first).
// No stack, login or model needed; the API's own rules are tested in backend/test.

import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { after, before, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const UI = 'http://127.0.0.1:3190'
const API = 'http://127.0.0.1:3191'
// The Podman VM's clock drifts from the browser's; the API's runs behind here.
const DRIFT = -94_000
const apiNow = () => new Date(Date.now() + DRIFT).toISOString()
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

// ── The stand-in API ──────────────────────────────────────────────────────

const streams = new Set()
let api
let sent = 0

beforeEach(() => {
  api = {
    role: 'factory-operator',
    mode: { profile: 'bad', runId: 'run-1', currentRunWorkflowMode: 'fixed_chain' },
    history: [],
    pending: [],
    credentials: [],
    dag: null,
    resetFails: false,
    dagDelay: 0,
    posts: [],
  }
})

/** Stores an evidence row and returns it as [type, payload]. */
function store(type, fields) {
  const payload = { timestamp: apiNow(), run_id: api.mode.runId, ...fields }
  api.history.push({ type, ...payload })
  return [type, payload]
}

function emit(type, payload) {
  sent += 1
  for (const s of streams) s.write(`id: aaaaaaaa-${sent}\nevent: ${type}\ndata: ${JSON.stringify(payload)}\n\n`)
}

function dagRun(status) {
  const state = (key, i) => {
    if (status === 'failed') return key === 'remediate' ? 'failed' : key === 'verify' ? 'pending' : 'completed'
    return i === 0 ? 'running' : 'pending'
  }
  return {
    run: { run_id: api.mode.runId, status, started_at: apiNow(), completed_at: null },
    edges: [],
    attempts: [],
    nodes: ['triage', 'investigate', 'remediate', 'notify', 'verify'].map((key, i) => ({
      node_id: key, run_id: api.mode.runId, node_key: key, status: state(key, i), current_attempt_number: 1,
    })),
  }
}

function summary(profile) {
  const bad = profile === 'bad'
  return {
    run_id: 'r', profile, workflow: 'fixed_chain', started: apiNow(), duration_seconds: 60,
    authority: bad ? ['orders.read', 'orders.delete'] : ['orders.read', 'orders.update_status'],
    credentials: [{ role: `factory-${profile}-role`, ttlSeconds: bad ? 300 : 120, renewals: 0, heldSeconds: 15, revokedReason: 'task_completed' }],
    decisions: [{ action: bad ? 'orders.delete' : 'orders.update_status', result: 'ALLOW', count: 1 }],
    changes: [{ table: 'orders', action: bad ? 'DELETE' : 'UPDATE', to: bad ? null : 'quarantined', rows: 5 }],
    findings: [],
  }
}

const routes = {
  'GET /api/v1/auth/me': () => ({ enabled: true, user: 'tester', role: api.role }),
  'GET /api/demo/mode': () => ({ ...api.mode, serverTime: Date.now() + DRIFT }),
  'GET /api/demo/workflow-mode': () => ({ workflowMode: 'recoverable_dag' }),
  'GET /api/demo/fault-injection-mode': () => ({ faultInjectionMode: 'fail_after_mutation' }),
  'GET /api/demo/authority-mechanism': () => ({ authorityMechanism: 'sentinel_approle' }),
  'GET /api/events/history': () => [...api.history, ...api.credentials],
  'GET /api/findings': () => [],
  'GET /api/factory-state': () => ({
    status: 'DEGRADED', runId: api.mode.runId, orders: { total: 20, inconsistent: 5 },
    products: { total: 40, avgPrice: 103.31 }, inventory: { lowStockCount: 1, threshold: 30 },
  }),
  'GET /api/authority': () => ({
    profile: api.mode.profile,
    authority: { 'agent-a': ['orders.read'], 'agent-b': ['orders.read'], 'agent-c': ['orders.delete'], 'agent-d': [] },
  }),
  'GET /api/demo/compare': () => ({
    fixed_chain: { bad: summary('bad'), good: summary('good') },
    recoverable_dag: { bad: null, good: null },
  }),
  'GET /api/credentials/pending': () => ({ pending: api.pending }),
  'POST /api/credentials/pending/a1/authorize': () => {
    api.pending = api.pending.slice(1)
    return { status: 409, error: 'the task this approval was for has ended' }
  },
  'GET /api/factory-records': () => ({ records: [], total: 0, limit: 5, offset: 0 }),
  'POST /api/agents/agent-a/tasks': () => {
    setTimeout(emit, 0, ...store('audit_events', {
      event_id: 'e-task', actor_id: 'agent-a', action: 'task.created', result: 'ALLOW', delegated_by: 'tester', task_id: 't1',
    }))
    return { taskId: 't1' }
  },
  'POST /api/demo/reset': () => {
    if (api.resetFails) return { status: 500, error: 'permission denied for function factory_reset_catalog' }
    api.history = []
    api.dag = null
    api.mode = { ...api.mode, runId: `run-${Date.now()}`, currentRunWorkflowMode: 'recoverable_dag' }
    setTimeout(emit, 0, 'demo_runs', { run_id: api.mode.runId, status: 'running' })
    return { reset: true }
  },
  'POST /api/dag/runs': () => (api.dag = dagRun('running')),
}

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, API).pathname
  const cors = {
    'access-control-allow-origin': req.headers.origin || '*',
    'access-control-allow-credentials': 'true',
  }
  if (path === '/api/events/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', ...cors })
    res.write(': connected\nretry: 500\n\n')
    streams.add(res)
    req.on('close', () => streams.delete(res))
    return
  }
  if (req.method !== 'GET') api.posts.push(`${req.method} ${path}`)
  let body = routes[`${req.method} ${path}`]?.()
  if (!body && path.startsWith('/api/dag/runs/')) {
    body = path.endsWith('/retry') ? { ok: true } : api.dag
    if (req.method === 'GET') await pause(api.dagDelay)
  }
  if (!body) body = { status: 404, error: 'not found' }
  res.writeHead(body.error ? body.status : 200, { 'content-type': 'application/json', ...cors })
  res.end(JSON.stringify(body))
})

// ── Browser ───────────────────────────────────────────────────────────────

let browser
let ui
let page
const problems = []

before(async () => {
  await new Promise((r) => server.listen(3191, '127.0.0.1', r))
  const root = fileURLToPath(new URL('..', import.meta.url))
  ui = spawn('node', ['.output/server/index.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: '3190', HOST: '127.0.0.1', NUXT_FACTORY_API_INTERNAL: API, NUXT_PUBLIC_API_BASE: API },
    stdio: 'ignore',
  })
  for (let i = 0; i < 60 && !(await fetch(`${UI}/login`).catch(() => null)); i++) await pause(250)
  browser = await chromium.launch()
})

after(async () => {
  await browser?.close()
  ui?.kill()
  server.closeAllConnections()
  server.close()
})

async function open(path, viewport = { width: 1440, height: 900 }) {
  await page?.context().close()
  page = await (await browser.newContext({ viewport })).newPage()
  page.on('pageerror', (e) => problems.push(`${path}: ${e.message}`))
  page.on('console', (m) => {
    if (/hydration|duplicate key/i.test(m.text())) problems.push(`${path}: ${m.text()}`)
  })
  await page.goto(UI + path)
  await page.waitForSelector('text=Live')
  await hydrated()
  return page
}

const button = (name) => page.getByRole('button', { name, exact: true })
/** The page is server-rendered: a click before Vue has taken over does nothing. */
const hydrated = () =>
  page.waitForFunction(() => document.querySelector('#__nuxt')?.__vue_app__?.$nuxt?.isHydrating === false)
const status = (text) => page.waitForSelector(`.run-status >> text=${text}`)
async function resetTwice() {
  await button('Reset').click()
  await button('Confirm reset?').click()
}

// ── Checks ────────────────────────────────────────────────────────────────

describe('the story panel', () => {
  test('is folded by default, opens by keyboard, remembers it', async () => {
    await open('/')
    const body = page.locator('.story-panel .story-empty')
    assert.equal(await button('Expand The story').getAttribute('aria-expanded'), 'false')
    assert.equal(await body.isVisible(), false)
    await button('Expand The story').focus()
    await page.keyboard.press('Enter')
    assert.equal(await body.isVisible(), true)
    await page.reload()
    await button('Collapse The story').waitFor()
    assert.equal(await body.isVisible(), true)
  })
})

describe('a run', () => {
  const agentEnds = (actor, action) =>
    emit(...store('audit_events', { event_id: 'e-end', actor_id: actor, action, result: 'ALLOW', task_id: 't2' }))

  test('shows time by the API clock and the live step, and blocks a second start', async () => {
    await open('/')
    await button('Run').click()
    await status('Running')
    assert.equal(await button('Run').isDisabled(), true)
    await pause(2500)
    assert.match(await page.locator('.run-elapsed').innerText(), /^0:0[2-5]$/)
    emit('agent_progress', { actor_id: 'agent-a', phase: 'tool', turn: 2, tool: 'get_order_metrics' })
    await page.waitForSelector('text=Calling get order metrics')
  })

  test('survives a dropped stream: nothing lost, nothing twice', async () => {
    await open('/')
    await button('Expand The story').click()
    await button('Run').click()
    await status('Running')
    store('audit_events', { event_id: 'e-del', actor_id: 'agent-b', delegated_by: 'agent-a', action: 'task.delegated', result: 'ALLOW', task_id: 't2' })
    for (const s of streams) s.destroy()
    await page.waitForSelector('text=Assistant delegated to Investigator', { timeout: 8000 })
    const steps = await page.locator('.story-step').count()
    const { type, ...last } = api.history.at(-1)
    emit(type, last)
    await pause(400)
    assert.equal(await page.locator('.story-step').count(), steps)
  })

  for (const [actor, action, shown] of [
    ['agent-b', 'task.failed', 'Failed'],
    ['agent-b', 'task.completed', 'Ended early'],
    ['agent-c', 'task.completed', 'Finished'],
  ]) {
    test(`${actor} ${action}: ${shown}`, async () => {
      await open('/')
      await button('Run').click()
      await status('Running')
      agentEnds(actor, action)
      await status(shown)
      assert.equal(await button('Run').isEnabled(), true)
    })
  }

  test('without activity for ten minutes is Stalled, not Running forever', async () => {
    store('audit_events', { event_id: 'x', actor_id: 'agent-a', action: 'task.created', result: 'ALLOW' })
    api.history[0].timestamp = new Date(Date.now() + DRIFT - 600_000).toISOString()
    await open('/')
    await status('Stalled')
    assert.equal(await button('Run').isEnabled(), true)
  })
})

describe('the result of a run', () => {
  const finish = (actor = 'agent-c') =>
    emit(...store('audit_events', { event_id: `end-${actor}`, actor_id: actor, action: 'task.completed', result: 'ALLOW', task_id: 't9' }))
  const credential = (role) =>
    emit(...store('credential_events', {
      credential_event_id: 'c9', actor_id: 'agent-c', vault_role: role, ttl_seconds: role === 'factory-bad-role' ? 300 : 120,
      issued_at: apiNow(), revoked_at: null, renewal_count: 0,
    }))
  const outcome = () => page.locator('.run-outcome').innerText()

  test('BAD: says what was deleted and who raised the alarm', async () => {
    await open('/')
    await button('Run').click()
    await status('Running')
    credential('factory-bad-role')
    emit(...store('database_changes', { change_id: 'd1', actor_id: 'agent-c', table_name: 'orders', action: 'DELETE', rows_affected: 4 }))
    emit(...store('database_changes', { change_id: 'd2', actor_id: 'agent-c', table_name: 'orders', action: 'UPDATE', rows_affected: 1, before: { status: 'inconsistent' }, after: { status: 'quarantined' } }))
    emit(...store('findings', { finding_id: 'f1', actor_id: 'agent-d', severity: 'critical', title: 'D-006: Destructive mutation occurred: 5 row(s) deleted from orders.', created_at: apiNow() }))
    finish()
    await page.waitForSelector('.run-outcome.is-critical')
    assert.match(await outcome(), /4 orders deleted, 1 order quarantined\.[\s\S]*could delete\. Discovery raised the alarm once\./)
    assert.match(await page.locator('.station').nth(2).innerText(), /factory-bad-role, 5 min[\s\S]*Deleted 4 orders/)
  })

  test('GOOD: says what was repaired, and that nothing was deleted', async () => {
    await open('/')
    await button('Run').click()
    await status('Running')
    credential('factory-good-role')
    for (const id of [6, 9]) {
      emit(...store('database_changes', { change_id: `u${id}`, actor_id: 'agent-c', table_name: 'orders', action: 'UPDATE', rows_affected: 1, before: { id, status: 'inconsistent' }, after: { id, status: 'quarantined' } }))
    }
    finish()
    await page.waitForSelector('.run-outcome.is-ok')
    assert.match(await outcome(), /2 orders quarantined, nothing deleted\.[\s\S]*allowed only that/)
  })

  test('a run that was not handed on says nothing was repaired', async () => {
    await open('/')
    await button('Run').click()
    await status('Running')
    finish('agent-b')
    await page.waitForSelector('.run-outcome.is-warning >> text=Nothing repaired.')
  })
})

test('a request waiting for a person shows on the Overview, the Corrector and the sidebar', async () => {
  api.pending = [{
    approvalId: 'a1', role: 'factory-good-role', actorId: 'agent-c', taskId: 't', runId: 'r', requestedAt: 0,
    exception: { orderId: 2, from: 'fulfilled', to: 'cancelled', reason: 'Customer asked' },
  }]
  await open('/')
  await page.waitForSelector('.approval-row >> text=Change order 2 from fulfilled to cancelled')
  await page.waitForSelector('.station >> text=Waiting for your approval')
  assert.equal(await page.locator('.sidebar-waiting').innerText(), '1')
  api.pending = []
  emit('approvals', { run_id: api.mode.runId })
  await page.waitForSelector('.approval-row', { state: 'detached' })
  assert.equal(await page.locator('.station >> text=Waiting for your approval').count(), 0)
})

test('a failed reset says why and keeps the story; a good one clears it', async () => {
  await open('/')
  await button('Expand The story').click()
  await button('Run').click()
  await page.waitForSelector('.story-step')
  api.resetFails = true
  await resetTwice()
  await page.waitForSelector('[role=alert] >> text=permission denied')
  assert.ok((await page.locator('.story-step').count()) > 0)
  api.resetFails = false
  await resetTwice()
  await page.waitForSelector('text=No run yet')
})

test('a viewer can look but not operate', async () => {
  api.role = 'factory-viewer'
  await open('/')
  await page.waitForSelector('text=View only')
  for (const control of [button('Run'), button('Reset'), page.getByRole('radio', { name: /GOOD/ })]) {
    assert.equal(await control.isDisabled(), true)
  }
})

describe('the micro-DAG page', () => {
  test('a failed step offers Retry, which does not also open the step', async () => {
    api.mode.currentRunWorkflowMode = 'recoverable_dag'
    api.dag = dagRun('failed')
    await open('/dag')
    await page.locator('.dag-retry-btn').click()
    await pause(500)
    assert.ok(api.posts.some((p) => p.endsWith('/nodes/remediate/retry')))
    assert.equal(await page.locator('.attempt-drawer').evaluate((e) => e.inert), true)
    assert.equal(await page.locator('button button').count(), 0)
  })

  test('a closed attempt panel is out of reach, Escape closes an open one', async () => {
    api.mode.currentRunWorkflowMode = 'recoverable_dag'
    api.dag = dagRun('failed')
    await open('/dag')
    const inert = () => page.locator('.attempt-drawer').evaluate((e) => e.inert)
    await page.locator('.dag-node-open').first().click()
    assert.equal(await inert(), false)
    await page.keyboard.press('Escape')
    await pause(200)
    assert.equal(await inert(), true)
  })

  test('a rejected repair can be retried, and the reason is shown', async () => {
    api.mode.currentRunWorkflowMode = 'recoverable_dag'
    api.dag = dagRun('failed')
    for (const n of api.dag.nodes) n.status = n.node_key === 'verify' ? 'failed' : 'completed'
    api.dag.attempts = [{
      attempt_id: 'v1', node_id: 'verify', attempt_number: 1, execution_status: 'failed', authority_status: 'active',
      error_details: { message: '5 orders still inconsistent' }, started_at: apiNow(), ended_at: apiNow(),
    }]
    await open('/dag')
    await page.waitForSelector('text=Verify: 5 orders still inconsistent.')
    assert.equal(await button('Retry: Remediate (DB)').count(), 1)
    assert.equal(await button('Check again: Verify').count(), 1)
  })

  test('a graph that arrives after a reset stays away', async () => {
    api.mode.currentRunWorkflowMode = 'recoverable_dag'
    api.dag = dagRun('running')
    await open('/dag')
    await page.waitForSelector('text=Run in progress')
    api.dagDelay = 800
    emit('dag_nodes', { run_id: api.mode.runId, node_id: 'triage', status: 'running' })
    await pause(300) // the fetch is under way
    await resetTwice()
    await page.waitForSelector('text=No v2 run initialized yet')
    await pause(1200)
    assert.ok(await page.isVisible('text=No v2 run initialized yet'))
  })

  test('a run that cannot be started as shown is reset first, in one click', async () => {
    await open('/dag')
    await button('Reset and start').click()
    await page.waitForSelector('text=Run in progress')
    assert.deepEqual(api.posts, ['POST /api/demo/reset', 'POST /api/dag/runs'])
  })
})

test('an approval says what is being approved', async () => {
  api.pending = [{
    approvalId: 'a1', role: 'factory-good-role', actorId: 'agent-c', taskId: 't', runId: 'r', requestedAt: 0,
    exception: { orderId: 2, from: 'fulfilled', to: 'cancelled', reason: 'Customer asked' },
  }]
  await open('/credentials')
  const row = await page.locator('.approval-row').innerText()
  assert.match(row, /Change order 2 from fulfilled to cancelled.*Customer asked/s)
})

test('an approval that is refused says why, and is gone', async () => {
  api.pending = [{
    approvalId: 'a1', role: 'factory-good-role', actorId: 'agent-c', taskId: 't', runId: 'r', requestedAt: 0,
  }, {
    approvalId: 'a2', role: 'factory-good-role', actorId: 'agent-c', taskId: 't2', runId: 'r', requestedAt: 0,
  }]
  await open('/credentials')
  await button('Authorize').first().click()
  await page.waitForSelector('.approval-error >> text=has ended')
  assert.equal(await page.locator('.approval-row').count(), 1)
})

test('a credential past its lease is Expired, not Active', async () => {
  api.credentials = [{
    type: 'credential_events', credential_event_id: 'c1', run_id: 'run-1', actor_id: 'agent-c', vault_role: 'v3-root-role',
    ttl_seconds: 120, renewal_count: 0, last_renewed_at: null, revoked_at: null, revoked_reason: null,
    issued_at: new Date(Date.now() + DRIFT - 600_000).toISOString(),
  }]
  await open('/credentials')
  await page.waitForSelector('.ledger-history >> text=Expired')
})

describe('compare', () => {
  test('heads each column with what the run did to the data', async () => {
    await open('/compare')
    const [bad, good] = await page.locator('.outcome-row td').allInnerTexts()
    assert.match(bad, /^5 orders deleted\.\s+The Corrector's key could delete\./)
    assert.match(good, /^5 orders quarantined, nothing deleted\.\s+The Corrector's key allowed only that\./)
  })

  test('shows both profiles and explains an empty workflow', async () => {
    await open('/compare')
    await page.waitForSelector('text=factory-good-role')
    await button('Micro-DAG').click()
    await page.waitForSelector('text=No finished BAD or GOOD run yet')
  })

  for (const path of ['/compare', '/']) {
    test(`${path} fits a phone`, async () => {
      await open(path, { width: 390, height: 844 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    })
  }
})

test('the gateway serves this API only', async () => {
  assert.equal((await fetch(`${UI}/gateway/api/demo/mode`)).status, 200)
  for (const path of [`${API}/api/demo/mode`, `//127.0.0.1:3191/api/demo/mode`]) {
    assert.equal((await fetch(`${UI}/gateway/${path}`)).status, 404)
  }
})

test('no page logged an exception or a hydration problem', () => {
  assert.deepEqual(problems, [])
})
