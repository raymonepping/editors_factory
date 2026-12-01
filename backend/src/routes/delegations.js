import { Router } from "express";
import { randomUUID } from "node:crypto";
import { agentJwtAuth } from "../middleware/agentJwtAuth.js";
import * as audit from "../audit.js";
import * as state from "../state.js";
import {
  authorityOf,
  checkAuthority,
  effectiveAuthorityFor,
  intersectEnvelope,
} from "../policy.js";
import { DELEGATION_DEPTH } from "./tasks.js";

export const delegationsRouter = Router();

const ALLOWED_DELEGATIONS = { "agent-a": "agent-b", "agent-b": "agent-c" };

/**
 * Agent-to-agent delegation. The recipient's task carries the requested
 * envelope (by default what its role needs in GOOD), bounded by the
 * recipient's own ceiling, and every action of that
 * task is checked against it (policy.js, authorityOf): a narrower handover
 * really is narrower.
 */
delegationsRouter.post("/delegations", agentJwtAuth, async (req, res, next) => {
  try {
    const fromActor = req.actorId;
    const toActor = ALLOWED_DELEGATIONS[fromActor];
    if (!toActor) {
      return res.status(403).json({ error: `${fromActor} may not delegate` });
    }

    // A v2 attempt has no task to hand on: its run's steps are the delegation.
    if (!req.taskId) {
      return res.status(403).json({ error: "only a task can be delegated" });
    }

    const {
      goal,
      authorityEnvelope = effectiveAuthorityFor(toActor, "good"),
    } = req.body || {};
    if (typeof goal !== "string" || !goal.trim())
      return res.status(400).json({ error: "goal must be text" });
    if (!Array.isArray(authorityEnvelope)) {
      return res
        .status(400)
        .json({ error: "authorityEnvelope must be an array" });
    }

    const runId = state.getCurrentRunId();
    const profile = state.getProfile();

    const decision = checkAuthority({
      actorId: fromActor,
      requestedAction: "delegation.create",
      effectiveAuthority: authorityOf(req, profile),
    });
    if (decision.result === "DENY") {
      await audit.recordAuthorityDecision({
        runId,
        actorId: fromActor,
        requestedAction: "delegation.create",
        policyResult: "DENY",
        reason: decision.reason,
        ...state.getCausalContext(fromActor),
      });
      return res.status(403).json({ error: decision.reason });
    }

    // Bounded by the RECIPIENT's ceiling, not by what the delegator can do
    // itself: an Investigator hands over a repair it may not perform. What
    // matters is that the recipient never gets more than its role allows.
    //
    // BAD profile, agent-c only: the fixed, over-broad factory-bad-role
    // binding — NOT derived from the requested envelope at all. This
    // fixed binding being wrong regardless of what was delegated IS the
    // demonstrated flaw (security/authority-model.md).
    const toActorCeiling = effectiveAuthorityFor(toActor, profile);
    const effectiveAuthority =
      toActor === "agent-c" && profile === "bad"
        ? toActorCeiling
        : intersectEnvelope(authorityEnvelope, toActorCeiling);
    if (!effectiveAuthority.length) {
      return res.status(400).json({
        error: `authorityEnvelope names nothing ${toActor} may do. Choose from: ${toActorCeiling.join(", ")}`,
      });
    }

    // Wave 4: the delegating actor's own active task is this delegation's
    // real parent — propagate its trace_id rather than minting a fresh
    // one, so the whole human-triggered run keeps ONE trace_id from
    // task.created through every hop, the credential it requests, and
    // the database mutation it causes (found live: this used to generate
    // a brand-new trace_id/parent_task_id=null at every single hop,
    // making trace_id useless for reconstructing a chain).
    const parentContext = state.getCausalContext(fromActor);
    const traceId = parentContext.traceId ?? randomUUID();
    const taskId = randomUUID();
    const depth = DELEGATION_DEPTH[toActor];

    state.createTask({
      taskId,
      actorId: toActor,
      delegatedBy: fromActor,
      delegationDepth: depth,
      effectiveAuthority,
      traceId,
      parentTaskId: parentContext.taskId,
      goal,
    });

    const delegation = await audit.recordDelegation({
      runId,
      fromActor,
      toActor,
      taskId,
      authorityEnvelope,
    });

    await audit.recordAuditEvent({
      runId,
      traceId,
      taskId,
      parentTaskId: parentContext.taskId,
      actorId: toActor,
      delegatedBy: fromActor,
      delegationId: delegation.delegation_id,
      delegationDepth: depth,
      requestedAuthority: authorityEnvelope.join(","),
      effectiveAuthority: effectiveAuthority.join(","),
      action: "task.delegated",
      result: "ALLOW",
      target: toActor,
    });

    res.status(201).json({
      taskId,
      traceId,
      actorId: toActor,
      delegatedBy: fromActor,
      delegationDepth: depth,
      effectiveAuthority,
      goal,
      delegationId: delegation.delegation_id,
    });
  } catch (err) {
    next(err);
  }
});
