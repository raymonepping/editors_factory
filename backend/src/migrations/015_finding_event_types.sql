-- 015_finding_event_types.sql — a finding may point at a DAG attempt.
-- The check from 005 predates v2, so Discovery's D-104 (a credential still
-- there after its attempt ended) was refused every time it fired.
ALTER TABLE findings
    DROP CONSTRAINT IF EXISTS findings_correlates_with_event_type_check;
ALTER TABLE findings
    ADD CONSTRAINT findings_correlates_with_event_type_check
        CHECK (correlates_with_event_type IN
               ('audit_events', 'authority_decisions', 'credential_events',
                'database_changes', 'dag_node_attempts'));
