// src/runs.js — which finished runs survive a reset, and the BAD/GOOD
// comparison built from them. Both read the same definition of "latest
// finished run", so the Compare page can never ask for evidence a reset
// has already deleted.

import { getPool } from "./db.js";
import { effectiveAuthorityFor } from "./policy.js";

// A run counts once its work really ended: the v1 chain's last agent
// completed (routes/tasks.js), or the v2 DAG reached `completed`. Failed
// and abandoned runs prove nothing about the profile, and neither does one
// in which the model never asked for a credential.
const FINISHED_RUNS_SQL = `
  SELECT r.run_id, r.profile, r.started_at,
         CASE WHEN d.run_id IS NULL THEN 'fixed_chain' ELSE 'recoverable_dag' END AS workflow
    FROM demo_runs r
    LEFT JOIN dag_runs d ON d.run_id = r.run_id
   WHERE EXISTS (SELECT 1 FROM credential_events c WHERE c.run_id = r.run_id)
     AND (d.status = 'completed'
      OR (d.run_id IS NULL AND EXISTS (
            SELECT 1 FROM audit_events e
             WHERE e.run_id = r.run_id AND e.actor_id = 'agent-c'
               AND e.action = 'task.completed')))`;

const LATEST_FINISHED_SQL = `
  SELECT DISTINCT ON (profile, workflow) run_id, profile, workflow
    FROM (${FINISHED_RUNS_SQL}) finished
   ORDER BY profile, workflow, started_at DESC`;

// One statement per table, in foreign-key order. The kept set is frozen in
// a temporary table first: it is derived from rows this very batch deletes.
// Agent D can file a finding about the old run under the new one, so a
// finding also goes when the event it points at goes.
export const DELETE_STALE_EVIDENCE_SQL = `
  CREATE TEMP TABLE kept_runs ON COMMIT DROP AS ${LATEST_FINISHED_SQL};
  DELETE FROM findings WHERE run_id NOT IN (SELECT run_id FROM kept_runs)
     OR correlates_with_event_id IN
        (SELECT event_id FROM audit_events WHERE run_id NOT IN (SELECT run_id FROM kept_runs));
  DELETE FROM database_changes    WHERE run_id NOT IN (SELECT run_id FROM kept_runs);
  DELETE FROM credential_events   WHERE run_id NOT IN (SELECT run_id FROM kept_runs);
  DELETE FROM authority_decisions WHERE run_id NOT IN (SELECT run_id FROM kept_runs);
  DELETE FROM audit_events        WHERE run_id NOT IN (SELECT run_id FROM kept_runs);
  DELETE FROM delegations         WHERE run_id NOT IN (SELECT run_id FROM kept_runs);
  DELETE FROM demo_runs           WHERE run_id NOT IN (SELECT run_id FROM kept_runs)`;

/** The latest finished BAD and GOOD run per workflow, summarised from evidence only. */
export async function compareRuns() {
  const { rows } = await getPool().query(
    `WITH latest AS (${LATEST_FINISHED_SQL}),
     span AS (
       SELECT run_id, min("timestamp") AS started, max("timestamp") AS ended
         FROM (SELECT run_id, "timestamp" FROM audit_events
                WHERE tool_name IS DISTINCT FROM 'create_finding'
                  AND action IS DISTINCT FROM 'create_finding'
               UNION ALL
               SELECT run_id, "timestamp" FROM authority_decisions
                WHERE actor_id <> 'agent-d') t
        GROUP BY run_id)
     SELECT l.run_id, l.profile, l.workflow, s.started,
            round(extract(epoch FROM s.ended - s.started))::int AS duration_seconds,
            (SELECT string_to_array(effective_authority, ',')
               FROM audit_events
              WHERE run_id = l.run_id AND actor_id = 'agent-c'
                AND action = 'task.delegated'
              ORDER BY "timestamp" DESC LIMIT 1) AS authority,
            (SELECT coalesce(json_agg(json_build_object(
                      'role', vault_role, 'ttlSeconds', ttl_seconds,
                      'renewals', renewal_count, 'revokedReason', revoked_reason,
                      'heldSeconds', round(extract(epoch FROM revoked_at - issued_at))::int)
                      ORDER BY issued_at), '[]')
               FROM credential_events WHERE run_id = l.run_id) AS credentials,
            (SELECT coalesce(json_agg(json_build_object(
                      'action', requested_action, 'result', policy_result, 'count', n)
                      ORDER BY requested_action, policy_result), '[]')
               FROM (SELECT requested_action, policy_result, count(*)::int AS n
                       FROM authority_decisions
                      WHERE run_id = l.run_id AND actor_id = 'agent-c'
                      GROUP BY 1, 2) d) AS decisions,
            (SELECT coalesce(json_agg(json_build_object(
                      'table', table_name, 'action', action, 'to', to_status, 'rows', n)
                      ORDER BY table_name, action, to_status), '[]')
               FROM (SELECT table_name, action, after->>'status' AS to_status,
                            sum(rows_affected)::int AS n
                       FROM database_changes WHERE run_id = l.run_id
                      GROUP BY 1, 2, 3) c) AS changes,
            (SELECT coalesce(json_agg(json_build_object(
                      'severity', severity, 'title', title) ORDER BY created_at), '[]')
               FROM findings WHERE run_id = l.run_id
                AND severity IN ('critical', 'low')) AS findings
       FROM latest l JOIN span s ON s.run_id = l.run_id`,
  );
  // What every action was checked against (policy.js, authorityOf): the
  // delegated authority, or the role ceiling in v2, which has no delegation.
  const pick = (workflow, profile) => {
    const run = rows.find(
      (r) => r.workflow === workflow && r.profile === profile,
    );
    return run
      ? {
          ...run,
          authority: run.authority ?? effectiveAuthorityFor("agent-c", profile),
        }
      : null;
  };
  return {
    fixed_chain: {
      bad: pick("fixed_chain", "bad"),
      good: pick("fixed_chain", "good"),
    },
    recoverable_dag: {
      bad: pick("recoverable_dag", "bad"),
      good: pick("recoverable_dag", "good"),
    },
  };
}
