import { v } from "convex/values";

/** How a meter rolls successive quantities into a period value. */
export const aggregation = v.union(
  v.literal("sum"),
  v.literal("max"),
  v.literal("last"),
);

/**
 * Result of `record` / `adjust`. `recorded: true` — the event was written and the
 * period rollup advanced to `value` over `count` events. `recorded: false` with
 * `reason: "duplicate"` — an event with the same `idempotencyKey` was already
 * recorded; nothing changed.
 */
export const recordResult = v.union(
  v.object({
    count: v.number(),
    recorded: v.literal(true),
    value: v.number(),
  }),
  v.object({
    reason: v.literal("duplicate"),
    recorded: v.literal(false),
  }),
);

/**
 * Result of `recordWithLimit` — `recordResult` plus a `limit_exceeded` arm carrying
 * the unchanged `value` and the `limit` it would have crossed.
 */
export const limitResult = v.union(
  v.object({
    count: v.number(),
    recorded: v.literal(true),
    value: v.number(),
  }),
  v.object({
    reason: v.literal("duplicate"),
    recorded: v.literal(false),
  }),
  v.object({
    limit: v.number(),
    reason: v.literal("limit_exceeded"),
    recorded: v.literal(false),
    value: v.number(),
  }),
);

/** Projection of a meter definition returned by `getMeter` / `listMeters`. */
export const meterDefinition = v.object({
  aggregation,
  createdAt: v.number(),
  key: v.string(),
  scope: v.string(),
  unit: v.string(),
});

/** A subject's rolled-up usage for one period, returned by `usage`. */
export const usageProjection = v.object({
  /** True once the period has been closed (frozen) for billing. */
  closed: v.boolean(),
  count: v.number(),
  value: v.number(),
});

/** A subject's usage for a single period, returned in the `listUsage` array. */
export const usageEntry = v.object({
  closed: v.boolean(),
  count: v.number(),
  period: v.string(),
  value: v.number(),
});

/** A subject's usage on one meter+period, returned in the `listSubjectUsage` array. */
export const subjectUsageEntry = v.object({
  closed: v.boolean(),
  count: v.number(),
  meter: v.string(),
  period: v.string(),
  value: v.number(),
});

/**
 * Result of `verify` — reconciliation of the materialized rollup against the
 * surviving raw records. `consistent` is `rollupValue === recomputedValue`, and is
 * complete only when the full record history survives (`recordsRemaining > 0`
 * alone does not rule out partial pruning). A paginated call (`paginationOpts`)
 * also returns `isDone` and `continueCursor`.
 */
export const verifyResult = v.object({
  consistent: v.boolean(),
  continueCursor: v.optional(v.string()),
  isDone: v.optional(v.boolean()),
  recomputedValue: v.number(),
  recordsRemaining: v.number(),
  rollupCount: v.number(),
  rollupValue: v.number(),
});
