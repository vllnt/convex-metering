import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";

import { applyAggregation } from "../shared.js";

import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { query } from "./_generated/server.js";
import {
  meterDefinition,
  subjectUsageEntry,
  usageEntry,
  usageProjection,
  verifyResult,
} from "./validators.js";

/** The meter definition for `(scope, key)`, or `null` if none exists. */
export const getMeter = query({
  args: { key: v.string(), scope: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("meters")
      .withIndex("by_scope_key", (q) =>
        q.eq("scope", args.scope).eq("key", args.key),
      )
      .unique();
    if (row === null) {
      return null;
    }
    return {
      aggregation: row.aggregation,
      createdAt: row.createdAt,
      key: row.key,
      scope: row.scope,
      unit: row.unit,
    };
  },
  returns: v.union(v.null(), meterDefinition),
});

/** Every meter defined in a scope — the discovery / management surface. */
export const listMeters = query({
  args: { scope: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("meters")
      .withIndex("by_scope", (q) => q.eq("scope", args.scope))
      .collect();
    return rows.map((row) => ({
      aggregation: row.aggregation,
      createdAt: row.createdAt,
      key: row.key,
      scope: row.scope,
      unit: row.unit,
    }));
  },
  returns: v.array(meterDefinition),
});

/**
 * A subject's rolled-up usage for one `(meter, period)`: `{ value, count, closed }`,
 * or `null` if nothing has been recorded. The O(1) read for billing / limit checks.
 */
export const usage = query({
  args: {
    meter: v.string(),
    period: v.string(),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("rollups")
      .withIndex("by_scope_meter_subject_period", (q) =>
        q
          .eq("scope", args.scope)
          .eq("meterKey", args.meter)
          .eq("subjectRef", args.subjectRef)
          .eq("period", args.period),
      )
      .unique();
    if (row === null) {
      return null;
    }
    return {
      closed: row.closedAt !== undefined,
      count: row.count,
      value: row.value,
    };
  },
  returns: v.union(v.null(), usageProjection),
});

function toUsageEntry(row: Doc<"rollups">) {
  return {
    closed: row.closedAt !== undefined,
    count: row.count,
    period: row.period,
    value: row.value,
  };
}

function toSubjectUsageEntry(row: Doc<"rollups">) {
  return { meter: row.meterKey, ...toUsageEntry(row) };
}

/** Every period's rolled-up usage for a subject on a meter. */
export const listUsage = query({
  args: { meter: v.string(), scope: v.string(), subjectRef: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("rollups")
      .withIndex("by_scope_meter_subject_period", (q) =>
        q
          .eq("scope", args.scope)
          .eq("meterKey", args.meter)
          .eq("subjectRef", args.subjectRef),
      )
      .collect();
    return rows.map(toUsageEntry);
  },
  returns: v.array(usageEntry),
});

/** One page of `listUsage`, for a subject with more periods than one query may read. */
export const listUsagePage = query({
  args: {
    meter: v.string(),
    paginationOpts: paginationOptsValidator,
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("rollups")
      .withIndex("by_scope_meter_subject_period", (q) =>
        q
          .eq("scope", args.scope)
          .eq("meterKey", args.meter)
          .eq("subjectRef", args.subjectRef),
      )
      .paginate(args.paginationOpts);
    return { ...result, page: result.page.map(toUsageEntry) };
  },
  returns: paginationResultValidator(usageEntry),
});

/**
 * Every meter+period rollup for a subject across the scope (invoice line items).
 * With `period`, only that period's rollups, read through an index.
 */
export const listSubjectUsage = query({
  args: {
    period: v.optional(v.string()),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    const { period, scope, subjectRef } = args;
    const rows =
      period === undefined
        ? await ctx.db
            .query("rollups")
            .withIndex("by_scope_subject", (q) =>
              q.eq("scope", scope).eq("subjectRef", subjectRef),
            )
            .collect()
        : await ctx.db
            .query("rollups")
            .withIndex("by_scope_subject_period", (q) =>
              q
                .eq("scope", scope)
                .eq("subjectRef", subjectRef)
                .eq("period", period),
            )
            .collect();
    return rows.map(toSubjectUsageEntry);
  },
  returns: v.array(subjectUsageEntry),
});

/** One page of `listSubjectUsage`, for a subject with more rollups than one query may read. */
export const listSubjectUsagePage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("rollups")
      .withIndex("by_scope_subject", (q) =>
        q.eq("scope", args.scope).eq("subjectRef", args.subjectRef),
      )
      .paginate(args.paginationOpts);
    return { ...result, page: result.page.map(toSubjectUsageEntry) };
  },
  returns: paginationResultValidator(subjectUsageEntry),
});

/** The meter `verify` reconciles, or throw `METER_NOT_FOUND`. */
async function loadMeter(
  ctx: QueryCtx,
  target: { meter: string; scope: string },
): Promise<Doc<"meters">> {
  const meter = await ctx.db
    .query("meters")
    .withIndex("by_scope_key", (q) =>
      q.eq("scope", target.scope).eq("key", target.meter),
    )
    .unique();
  if (meter === null) {
    throw new ConvexError({
      code: "METER_NOT_FOUND",
      message: `no meter "${target.meter}" in scope "${target.scope}"`,
    });
  }
  return meter;
}

/** The `(scope, meter, subject, period)` `verify` reconciles. */
type PeriodTarget = {
  meter: string;
  period: string;
  scope: string;
  subjectRef: string;
};

/** The rollup for a period, or `null`. */
function loadRollup(
  ctx: QueryCtx,
  target: PeriodTarget,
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

/** The raw records of a period, in index order. */
function periodRecords(ctx: QueryCtx, target: PeriodTarget) {
  return ctx.db
    .query("records")
    .withIndex("by_scope_meter_subject_period", (q) =>
      q
        .eq("scope", target.scope)
        .eq("meterKey", target.meter)
        .eq("subjectRef", target.subjectRef)
        .eq("period", target.period),
    );
}

/** The running totals `verify` carries from page to page. */
type Fold = { recomputedValue: number; recordsRemaining: number };

/** Re-fold `rows` under `aggregation`, continuing from `previous` (a prior page's totals). */
function foldRecords(
  aggregation: Doc<"meters">["aggregation"],
  rows: readonly Doc<"records">[],
  previous: Fold | undefined,
): Fold {
  return rows.reduce<Fold>(
    (fold, row) => ({
      recomputedValue:
        fold.recordsRemaining === 0
          ? row.quantity
          : applyAggregation(aggregation, fold.recomputedValue, row.quantity),
      recordsRemaining: fold.recordsRemaining + 1,
    }),
    {
      recomputedValue: previous?.recomputedValue ?? 0,
      recordsRemaining: previous?.recordsRemaining ?? 0,
    },
  );
}

/**
 * Reconcile the materialized rollup against the surviving raw records for a
 * `(meter, subject, period)`: recomputes the value by re-folding the records under
 * the meter's aggregation and compares. `consistent` is `rollupValue ===
 * recomputedValue`, and is complete only when the full record history survives
 * (`recordsRemaining > 0` alone does not rule out partial pruning). The
 * reconciliation guardrail for billing audits.
 *
 * Without `paginationOpts` it reads every record of the period in one call. With
 * `paginationOpts` it folds one page of records on top of `previous` (the prior
 * page's `recomputedValue` and `recordsRemaining`) and returns `isDone` and
 * `continueCursor`; `consistent` is final only on the page with `isDone: true`.
 * `previous` is ignored without `paginationOpts`.
 * Pages are separate transactions, so writes or prunes between them can skew the
 * result; verify a closed period for a stable one.
 *
 * @throws `ConvexError({ code: "METER_NOT_FOUND" })`.
 */
export const verify = query({
  args: {
    meter: v.string(),
    paginationOpts: v.optional(paginationOptsValidator),
    period: v.string(),
    previous: v.optional(
      v.object({ recomputedValue: v.number(), recordsRemaining: v.number() }),
    ),
    scope: v.string(),
    subjectRef: v.string(),
  },
  handler: async (ctx, args) => {
    const meter = await loadMeter(ctx, args);
    const rollup = await loadRollup(ctx, args);
    const records = periodRecords(ctx, args);
    const page =
      args.paginationOpts === undefined
        ? undefined
        : await records.paginate(args.paginationOpts);
    const rows = page === undefined ? await records.collect() : page.page;
    // `previous` only carries totals between pages; an unpaged call reads every record.
    const previous = page === undefined ? undefined : args.previous;
    const fold = foldRecords(meter.aggregation, rows, previous);
    const rollupValue = rollup?.value ?? 0;
    return {
      consistent: rollupValue === fold.recomputedValue,
      ...fold,
      rollupCount: rollup?.count ?? 0,
      rollupValue,
      ...(page === undefined
        ? {}
        : { continueCursor: page.continueCursor, isDone: page.isDone }),
    };
  },
  returns: verifyResult,
});
