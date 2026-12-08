import { ConvexError, v } from "convex/values";

import { applyAggregation } from "../shared.js";

import { api } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { mutation } from "./_generated/server.js";
import { aggregation, limitResult, recordResult } from "./validators.js";

/** Load a meter or throw `METER_NOT_FOUND`. */
async function loadMeter(
  ctx: MutationCtx,
  scope: string,
  key: string,
): Promise<Doc<"meters">> {
  const meter = await ctx.db
    .query("meters")
    .withIndex("by_scope_key", (q) => q.eq("scope", scope).eq("key", key))
    .unique();
  if (meter === null) {
    throw new ConvexError({
      code: "METER_NOT_FOUND",
      message: `no meter "${key}" in scope "${scope}" — define it first`,
    });
  }
  return meter;
}

/** The `(scope, meter, subject, period)` a usage write or read targets. */
type UsageTarget = {
  meter: string;
  period: string;
  scope: string;
  subjectRef: string;
};

/** A usage write: its target plus the optional idempotency key and actor. */
type UsageWrite = UsageTarget & { actorRef?: string; idempotencyKey?: string };

/** The `(scope, meter, idempotencyKey)` a `seen` ledger row is keyed by. */
type SeenKey = { idempotencyKey?: string; meter: string; scope: string };

/** The rollup for a `(scope, meter, subject, period)`, or `null`. */
function loadRollup(
  ctx: MutationCtx,
  target: UsageTarget,
): Promise<Doc<"rollups"> | null> {
  return ctx.db
    .query("rollups")
    .withIndex("by_scope_meter_subject_period", (q) =>
      q
        .eq("scope", target.scope)
        .eq("meterKey", target.meter)
        .eq("subjectRef", target.subjectRef)
        .eq("period", target.period),
    )
    .unique();
}

/** Throw `PERIOD_CLOSED` when the rollup exists and its period is frozen. */
function guardOpen(rollup: Doc<"rollups"> | null): void {
  if (rollup?.closedAt !== undefined) {
    throw new ConvexError({
      code: "PERIOD_CLOSED",
      message: "this period is closed; record into the next open period",
    });
  }
}

/** The longest accepted string argument, counted in UTF-16 code units (JavaScript `.length`). */
const MAX_STRING_LENGTH = 256;

/** Reject a string argument longer than `MAX_STRING_LENGTH` (bounds stored row and index-key size). */
function guardLength(name: string, value: unknown): void {
  if (typeof value === "string" && value.length > MAX_STRING_LENGTH) {
    throw new ConvexError({
      code: "INVALID_ARGUMENT",
      message: `${name} must be at most ${String(MAX_STRING_LENGTH)} characters`,
    });
  }
}

/**
 * Reject an empty string argument (most often a host bug, and it would bucket usage
 * together without notice) or one longer than `MAX_STRING_LENGTH`.
 */
function guardStrings(fields: readonly (readonly [string, unknown])[]): void {
  for (const [name, value] of fields) {
    if (value === "") {
      throw new ConvexError({
        code: "INVALID_ARGUMENT",
        message: `${name} must not be an empty string`,
      });
    }
    guardLength(name, value);
  }
}

/** Throw `INVALID_QUANTITY` unless `quantity` is a non-negative finite number. */
function guardQuantity(quantity: number): void {
  if (!(quantity >= 0 && Number.isFinite(quantity))) {
    throw new ConvexError({
      code: "INVALID_QUANTITY",
      message: "quantity must be a non-negative finite number",
    });
  }
}

/** Throw `INVALID_LIMIT` unless `limit` is a non-negative finite number. */
function guardLimit(limit: number): void {
  if (!(limit >= 0 && Number.isFinite(limit))) {
    throw new ConvexError({
      code: "INVALID_LIMIT",
      message: "limit must be a non-negative finite number",
    });
  }
}

/** Reject a rollup that would leave the finite float range (sum overflow to Infinity). */
function guardFinite(value: number): void {
  if (!Number.isFinite(value)) {
    throw new ConvexError({
      code: "QUANTITY_OVERFLOW",
      message: "the rollup would exceed the largest finite number",
    });
  }
}

const MAX_BATCH = 500;

/** Reject batch sizes that could stall a sweep or exceed a safe transaction bound. */
function guardBatch(batch: number): void {
  if (
    !Number.isFinite(batch) ||
    !Number.isInteger(batch) ||
    batch < 1 ||
    batch > MAX_BATCH
  ) {
    throw new ConvexError({
      code: "INVALID_BATCH",
      message: `batch must be an integer between 1 and ${MAX_BATCH}`,
    });
  }
}

/** Check whether an idempotency key is already present without mutating the ledger. */
async function alreadySeen(ctx: MutationCtx, key: SeenKey): Promise<boolean> {
  const { idempotencyKey, meter, scope } = key;
  if (idempotencyKey === undefined) {
    return false;
  }
  return (
    (await ctx.db
      .query("seen")
      .withIndex("by_idem", (q) =>
        q
          .eq("scope", scope)
          .eq("meterKey", meter)
          .eq("idempotencyKey", idempotencyKey),
      )
      .first()) !== null
  );
}

/** Add the idempotency key to the `seen` ledger; a no-op when no key is supplied. */
async function markSeen(
  ctx: MutationCtx,
  key: SeenKey,
  now: number,
): Promise<void> {
  const { idempotencyKey, meter, scope } = key;
  if (idempotencyKey !== undefined) {
    await ctx.db.insert("seen", {
      idempotencyKey,
      meterKey: meter,
      scope,
      seenAt: now,
    });
  }
}

/**
 * Idempotency check against the dedicated `seen` ledger (NOT `records`, so pruning
 * audit rows never re-opens a duplicate). Returns `true` if this key was already
 * seen; otherwise marks it and returns `false`. A no-op when no key is supplied.
 */
async function dedupe(
  ctx: MutationCtx,
  key: SeenKey,
  now: number,
): Promise<boolean> {
  if (await alreadySeen(ctx, key)) {
    return true;
  }
  await markSeen(ctx, key, now);
  return false;
}

/**
 * Check a usage write's string arguments and load its meter. An idempotency key
 * needs a `sum` meter: a retried gauge write is not a duplicate.
 */
async function loadUsageMeter(
  ctx: MutationCtx,
  args: UsageWrite,
): Promise<Doc<"meters">> {
  guardStrings(Object.entries(args));
  const meter = await loadMeter(ctx, args.scope, args.meter);
  if (args.idempotencyKey !== undefined && meter.aggregation !== "sum") {
    throw new ConvexError({
      code: "IDEMPOTENCY_NOT_SUPPORTED",
      message:
        "idempotencyKey is only meaningful for sum meters, not max/last gauges",
    });
  }
  return meter;
}

/** Check an `adjust`'s string arguments and require its meter to be a `sum` meter. */
async function requireSumMeter(
  ctx: MutationCtx,
  args: UsageWrite,
): Promise<void> {
  guardStrings(Object.entries(args));
  const meter = await loadMeter(ctx, args.scope, args.meter);
  if (meter.aggregation !== "sum") {
    throw new ConvexError({
      code: "ADJUST_REQUIRES_SUM",
      message: "adjust is only defined for sum meters",
    });
  }
}

/** Append the raw usage record for a write. */
async function insertRecord(
  ctx: MutationCtx,
  write: UsageWrite & { quantity: number },
  now: number,
): Promise<void> {
  await ctx.db.insert("records", {
    meterKey: write.meter,
    period: write.period,
    quantity: write.quantity,
    scope: write.scope,
    subjectRef: write.subjectRef,
    ...(write.idempotencyKey === undefined
      ? {}
      : { idempotencyKey: write.idempotencyKey }),
    ...(write.actorRef === undefined ? {} : { actorRef: write.actorRef }),
    recordedAt: now,
  });
}

/** Create the rollup at `value` with one event, or advance the existing one; returns the new count. */
async function writeRollup(
  ctx: MutationCtx,
  rollup: Doc<"rollups"> | null,
  next: UsageTarget & { now: number; value: number },
): Promise<number> {
  const { meter, now, period, scope, subjectRef, value } = next;
  if (rollup === null) {
    await ctx.db.insert("rollups", {
      count: 1,
      meterKey: meter,
      period,
      scope,
      subjectRef,
      updatedAt: now,
      value,
    });
    return 1;
  }
  const count = rollup.count + 1;
  await ctx.db.patch("rollups", rollup._id, { count, updatedAt: now, value });
  return count;
}

/** Delete every row in `rows` from `table`. */
async function deleteRows<TTable extends "records" | "rollups">(
  ctx: MutationCtx,
  table: TTable,
  rows: readonly Doc<TTable>[],
): Promise<void> {
  for (const row of rows) {
    await ctx.db.delete(table, row._id);
  }
}

/**
 * Throw `AGGREGATION_LOCKED` when a meter's aggregation would change after a rollup
 * exists for it.
 */
async function guardAggregationChange(
  ctx: MutationCtx,
  existing: Doc<"meters">,
  aggregation: Doc<"meters">["aggregation"],
): Promise<void> {
  if (existing.aggregation === aggregation) {
    return;
  }
  const firstRollup = await ctx.db
    .query("rollups")
    .withIndex("by_scope_meter_subject_period", (q) =>
      q.eq("scope", existing.scope).eq("meterKey", existing.key),
    )
    .first();
  if (firstRollup !== null) {
    throw new ConvexError({
      code: "AGGREGATION_LOCKED",
      message:
        "a meter's aggregation is immutable once usage exists; define a new meter key",
    });
  }
}

/** Apply an aggregation or unit change to an existing meter (aggregation locked once used). */
async function updateMeter(
  ctx: MutationCtx,
  existing: Doc<"meters">,
  change: Pick<Doc<"meters">, "aggregation" | "unit">,
): Promise<void> {
  await guardAggregationChange(ctx, existing, change.aggregation);
  if (
    existing.aggregation !== change.aggregation ||
    existing.unit !== change.unit
  ) {
    await ctx.db.patch("meters", existing._id, {
      aggregation: change.aggregation,
      unit: change.unit,
    });
  }
}

/**
 * Create or update a meter definition, keyed by `(scope, key)`. `unit` is a display
 * label and may change freely. `aggregation` is **locked once any rollup exists**
 * for the meter — switching `sum`→`max` mid-flight would leave the rollup computed
 * under two rules. Returns `{ created }`. Time is server-sourced.
 *
 * @throws `ConvexError({ code: "INVALID_ARGUMENT" })` for an empty `scope` or `key`,
 *   or a `scope`, `key` or `unit` longer than 256 UTF-16 code units.
 * @throws `ConvexError({ code: "AGGREGATION_LOCKED" })` on an aggregation change
 *   after usage has been recorded — define a new meter key instead.
 */
export const defineMeter = mutation({
  args: { aggregation, key: v.string(), scope: v.string(), unit: v.string() },
  handler: async (ctx, args) => {
    guardStrings([
      ["scope", args.scope],
      ["key", args.key],
    ]);
    guardLength("unit", args.unit);
    const existing = await ctx.db
      .query("meters")
      .withIndex("by_scope_key", (q) =>
        q.eq("scope", args.scope).eq("key", args.key),
      )
      .unique();
    if (existing === null) {
      await ctx.db.insert("meters", {
        aggregation: args.aggregation,
        createdAt: Date.now(),
        key: args.key,
        scope: args.scope,
        unit: args.unit,
      });
      return { created: true };
    }
    await updateMeter(ctx, existing, args);
    return { created: false };
  },
  returns: v.object({ created: v.boolean() }),
});

/**
 * Record a usage event and advance the rollup per the meter's aggregation. Returns
 * `{ recorded: true, value, count }`, or `{ recorded: false, reason: "duplicate" }`
 * when the `idempotencyKey` was already seen — a retried `record` is a safe no-op,
 * and the dedup survives `pruneRecords`. Time is server-sourced.
 *
 * @throws `INVALID_QUANTITY` (negative/non-finite), `INVALID_ARGUMENT` (an empty
 *   string argument, or one longer than 256 UTF-16 code units), `METER_NOT_FOUND`,
 *   `IDEMPOTENCY_NOT_SUPPORTED` (an `idempotencyKey` on a non-`sum` gauge meter),
 *   `PERIOD_CLOSED` (the period was frozen by `closePeriod`).
 */
export const record = mutation({
  args: {
    actorRef: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    meter: v.string(),
    period: v.string(),
    quantity: v.number(),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    guardQuantity(args.quantity);
    const meter = await loadUsageMeter(ctx, args);
    const now = Date.now();
    const rollup = await loadRollup(ctx, args);
    if (await dedupe(ctx, args, now)) {
      return { reason: "duplicate" as const, recorded: false as const };
    }
    guardOpen(rollup);
    const value =
      rollup === null
        ? args.quantity
        : applyAggregation(meter.aggregation, rollup.value, args.quantity);
    guardFinite(value);
    await insertRecord(ctx, args, now);
    const count = await writeRollup(ctx, rollup, { ...args, now, value });
    return { count, recorded: true as const, value };
  },
  returns: recordResult,
});

/**
 * Record only if it would not push the period rollup over `limit` — an atomic
 * check-and-record that closes the read-then-write race a host-side `usage()` →
 * `record()` leaves open. Returns the recorded outcome, `{ recorded: false, reason:
 * "duplicate" }`, or `{ recorded: false, reason: "limit_exceeded", value, limit }`.
 *
 * @throws same as `record`.
 */
export const recordWithLimit = mutation({
  args: {
    actorRef: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    limit: v.number(),
    meter: v.string(),
    period: v.string(),
    quantity: v.number(),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    guardQuantity(args.quantity);
    guardLimit(args.limit);
    const meter = await loadUsageMeter(ctx, args);
    const now = Date.now();
    const rollup = await loadRollup(ctx, args);
    if (await alreadySeen(ctx, args)) {
      return { reason: "duplicate" as const, recorded: false as const };
    }
    guardOpen(rollup);
    const base = rollup?.value ?? 0;
    const projected = applyAggregation(meter.aggregation, base, args.quantity);
    if (projected > args.limit) {
      return {
        limit: args.limit,
        reason: "limit_exceeded" as const,
        recorded: false as const,
        value: base,
      };
    }
    await markSeen(ctx, args, now);
    await insertRecord(ctx, args, now);
    const next = { ...args, now, value: projected };
    const count = await writeRollup(ctx, rollup, next);
    return { count, recorded: true as const, value: projected };
  },
  returns: limitResult,
});

/**
 * Post a signed correction to a **`sum`** meter's rollup — a refund, credit, void,
 * or over-count fix — appending a reversing record (`delta` may be negative) and
 * re-folding. The rollup never goes negative.
 * Idempotent via `idempotencyKey`. Time is server-sourced.
 *
 * @throws `INVALID_QUANTITY` (non-finite delta), `INVALID_ARGUMENT` (as `record`),
 *   `METER_NOT_FOUND`,
 *   `ADJUST_REQUIRES_SUM` (non-`sum` meter), `PERIOD_CLOSED`, `ADJUST_BELOW_ZERO`
 *   (the correction would make the rollup negative).
 */
export const adjust = mutation({
  args: {
    actorRef: v.optional(v.string()),
    delta: v.number(),
    idempotencyKey: v.optional(v.string()),
    meter: v.string(),
    period: v.string(),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    if (!Number.isFinite(args.delta)) {
      throw new ConvexError({
        code: "INVALID_QUANTITY",
        message: "delta must be a finite number",
      });
    }
    await requireSumMeter(ctx, args);
    const now = Date.now();
    const rollup = await loadRollup(ctx, args);
    if (await dedupe(ctx, args, now)) {
      return { reason: "duplicate" as const, recorded: false as const };
    }
    guardOpen(rollup);
    const value = (rollup?.value ?? 0) + args.delta;
    guardFinite(value);
    if (value < 0) {
      throw new ConvexError({
        code: "ADJUST_BELOW_ZERO",
        message: "the adjustment would make the rollup negative",
      });
    }
    await insertRecord(ctx, { ...args, quantity: args.delta }, now);
    const count = await writeRollup(ctx, rollup, { ...args, now, value });
    return { count, recorded: true as const, value };
  },
  returns: recordResult,
});

/**
 * Freeze a `(meter, subject, period)` so a late event can't restate the
 * invoiced number (`record`/`adjust`/`recordWithLimit` into it throw
 * `PERIOD_CLOSED`, but a retry of an already-seen `idempotencyKey` still returns
 * `duplicate`); `reset`/`eraseSubject` still delete it. Returns `false` when
 * no rollup exists, `true` once frozen.
 */
export const closePeriod = mutation({
  args: {
    meter: v.string(),
    period: v.string(),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    const rollup = await loadRollup(ctx, args);
    if (rollup === null) {
      return false;
    }
    if (rollup.closedAt !== undefined) {
      return true;
    }
    await ctx.db.patch("rollups", rollup._id, { closedAt: Date.now() });
    return true;
  },
  returns: v.boolean(),
});

/**
 * Clear a subject's usage for one `(meter, period)` — deletes the rollup and its
 * raw records in bounded, self-rescheduling batches. Returns the records removed
 * this pass (0 once drained). Idempotency keys in `seen` are NOT cleared, so a late
 * replay stays deduped rather than re-counting after a reset.
 */
export const reset = mutation({
  args: {
    batch: v.number(),
    meter: v.string(),
    period: v.string(),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    guardBatch(args.batch);
    const records = await ctx.db
      .query("records")
      .withIndex("by_scope_meter_subject_period", (q) =>
        q
          .eq("scope", args.scope)
          .eq("meterKey", args.meter)
          .eq("subjectRef", args.subjectRef)
          .eq("period", args.period),
      )
      .take(args.batch);
    await deleteRows(ctx, "records", records);
    if (records.length === args.batch) {
      await ctx.scheduler.runAfter(0, api.mutations.reset, {
        batch: args.batch,
        meter: args.meter,
        period: args.period,
        scope: args.scope,
        subjectRef: args.subjectRef,
      });
      return records.length;
    }
    const rollup = await loadRollup(ctx, args);
    if (rollup !== null) {
      await ctx.db.delete("rollups", rollup._id);
    }
    return records.length;
  },
  returns: v.number(),
});

/**
 * Erase a subject across every meter and period — all their records + rollups —
 * in bounded, self-rescheduling batches. The GDPR right-to-erasure primitive.
 * Returns the rows removed this pass (0 once drained). `seen` (idempotency keys,
 * no subject PII) is left intact.
 */
export const eraseSubject = mutation({
  args: { batch: v.number(), scope: v.string(), subjectRef: v.string() },
  handler: async (ctx, args) => {
    guardBatch(args.batch);
    const records = await ctx.db
      .query("records")
      .withIndex("by_scope_subject", (q) =>
        q.eq("scope", args.scope).eq("subjectRef", args.subjectRef),
      )
      .take(args.batch);
    await deleteRows(ctx, "records", records);
    const rollups = await ctx.db
      .query("rollups")
      .withIndex("by_scope_subject", (q) =>
        q.eq("scope", args.scope).eq("subjectRef", args.subjectRef),
      )
      .take(args.batch);
    await deleteRows(ctx, "rollups", rollups);
    if (records.length === args.batch || rollups.length === args.batch) {
      await ctx.scheduler.runAfter(0, api.mutations.eraseSubject, {
        batch: args.batch,
        scope: args.scope,
        subjectRef: args.subjectRef,
      });
    }
    return records.length + rollups.length;
  },
  returns: v.number(),
});

/**
 * Delete up to `batch` raw records whose `recordedAt < before`, oldest first.
 * Rollups (the billable truth) and `seen` (dedup keys) are never touched, so
 * pruning audit cannot re-open a duplicate. `before` is required. Bounded +
 * self-rescheduling. Returns the count removed this pass.
 */
export const pruneRecords = mutation({
  args: { batch: v.number(), before: v.number() },
  handler: async (ctx, args) => {
    guardBatch(args.batch);
    if (!Number.isFinite(args.before)) {
      throw new ConvexError({
        code: "INVALID_BEFORE",
        message: "before must be finite",
      });
    }
    const stale = await ctx.db
      .query("records")
      .withIndex("by_recorded", (q) => q.lt("recordedAt", args.before))
      .take(args.batch);
    for (const row of stale) {
      await ctx.db.delete("records", row._id);
    }
    if (stale.length === args.batch) {
      await ctx.scheduler.runAfter(0, api.mutations.pruneRecords, {
        batch: args.batch,
        before: args.before,
      });
    }
    return stale.length;
  },
  returns: v.number(),
});

/**
 * Delete up to `batch` idempotency keys whose `seenAt < before`, oldest first.
 * Set `before` older than your longest delivery/retry window — pruning a key
 * re-opens its replay. Bounded + self-rescheduling. Returns the count removed.
 */
export const pruneSeen = mutation({
  args: { batch: v.number(), before: v.number() },
  handler: async (ctx, args) => {
    guardBatch(args.batch);
    if (!Number.isFinite(args.before)) {
      throw new ConvexError({
        code: "INVALID_BEFORE",
        message: "before must be finite",
      });
    }
    const stale = await ctx.db
      .query("seen")
      .withIndex("by_seen", (q) => q.lt("seenAt", args.before))
      .take(args.batch);
    for (const row of stale) {
      await ctx.db.delete("seen", row._id);
    }
    if (stale.length === args.batch) {
      await ctx.scheduler.runAfter(0, api.mutations.pruneSeen, {
        batch: args.batch,
        before: args.before,
      });
    }
    return stale.length;
  },
  returns: v.number(),
});
