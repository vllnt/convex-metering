import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import { aggregation } from "./validators.js";

/**
 * Sandboxed tables — the metering ledger's own concern. No host tables are
 * touched. `subjectRef`, `meterKey`, `scope`, and `period` are all opaque
 * host-owned strings.
 *
 * - `meters`  — the meter definition (its aggregation rule + display unit).
 * - `records` — the append-only raw usage events (the audit trail).
 * - `seen`    — the idempotency-key ledger, **separate from `records`** so pruning
 *   raw audit rows never re-opens a duplicate (the prune-vs-dedup double-count).
 * - `rollups` — the materialized per-(meter, subject, period) total, the fast
 *   read for billing/limits; the billable truth (never pruned). `closedAt` freezes
 *   a billed period so late events can't restate the invoiced number.
 */
export default defineSchema({
  meters: defineTable({
    aggregation,
    createdAt: v.number(),
    key: v.string(),
    scope: v.string(),
    unit: v.string(),
  })
    .index("by_scope_key", ["scope", "key"])
    .index("by_scope", ["scope"]),

  records: defineTable({
    actorRef: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    meterKey: v.string(),
    period: v.string(),
    quantity: v.number(),
    recordedAt: v.number(),
    scope: v.string(),
    subjectRef: v.string(),
  })
    .index("by_scope_meter_subject_period", [
      "scope",
      "meterKey",
      "subjectRef",
      "period",
    ])
    .index("by_scope_subject", ["scope", "subjectRef"])
    .index("by_recorded", ["recordedAt"]),

  rollups: defineTable({
    closedAt: v.optional(v.number()),
    count: v.number(),
    meterKey: v.string(),
    period: v.string(),
    scope: v.string(),
    subjectRef: v.string(),
    updatedAt: v.number(),
    value: v.number(),
  })
    .index("by_scope_meter_subject_period", [
      "scope",
      "meterKey",
      "subjectRef",
      "period",
    ])
    .index("by_scope_subject", ["scope", "subjectRef"])
    .index("by_scope_subject_period", ["scope", "subjectRef", "period"]),

  seen: defineTable({
    idempotencyKey: v.string(),
    meterKey: v.string(),
    scope: v.string(),
    seenAt: v.number(),
  })
    .index("by_idem", ["scope", "meterKey", "idempotencyKey"])
    .index("by_seen", ["seenAt"]),
});
