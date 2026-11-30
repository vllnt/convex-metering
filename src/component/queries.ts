import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { query } from "./_generated/server.js";
import { applyAggregation } from "../shared.js";
import {
  meterDef,
  subjectUsageEntry,
  usageEntry,
  usageProjection,
  verifyResult,
} from "./validators.js";

/** The meter definition for `(scope, key)`, or `null` if none exists. */
export const getMeter = query({
  args: { scope: v.string(), key: v.string() },
  returns: v.union(v.null(), meterDef),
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
      key: row.key,
      scope: row.scope,
      aggregation: row.aggregation,
      unit: row.unit,
      createdAt: row.createdAt,
    };
  },
});

/** Every meter defined in a scope — the discovery / management surface. */
export const listMeters = query({
  args: { scope: v.string() },
  returns: v.array(meterDef),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("meters")
      .withIndex("by_scope", (q) => q.eq("scope", args.scope))
      .collect();
    return rows.map((row) => ({
      key: row.key,
      scope: row.scope,
      aggregation: row.aggregation,
      unit: row.unit,
      createdAt: row.createdAt,
    }));
  },
});

/**
 * A subject's rolled-up usage for one `(meter, period)`: `{ value, count, closed }`,
 * or `null` if nothing has been recorded. The O(1) read for billing / limit checks.
 */
export const usage = query({
  args: {
    scope: v.string(),
    meter: v.string(),
    subjectRef: v.string(),
    period: v.string(),
  },
  returns: v.union(v.null(), usageProjection),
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
    return { value: row.value, count: row.count, closed: row.closedAt !== undefined };
  },
});

function toUsageEntry(row: Doc<"rollups">) {
  return {
    period: row.period,
    value: row.value,
    count: row.count,
    closed: row.closedAt !== undefined,
  };
}

function toSubjectUsageEntry(row: Doc<"rollups">) {
  return { meter: row.meterKey, ...toUsageEntry(row) };
}

/** Every period's rolled-up usage for a subject on a meter. */
export const listUsage = query({
  args: { scope: v.string(), meter: v.string(), subjectRef: v.string() },
  returns: v.array(usageEntry),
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
});

/** One page of `listUsage`, for a subject with more periods than one query may read. */
export const listUsagePage = query({
  args: {
    scope: v.string(),
    meter: v.string(),
    subjectRef: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(usageEntry),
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
});

/**
 * Every meter+period rollup for a subject across the scope (invoice line items).
 * With `period`, only that period's rollups, read through an index.
 */
export const listSubjectUsage = query({
  args: { scope: v.string(), subjectRef: v.string(), period: v.optional(v.string()) },
  returns: v.array(subjectUsageEntry),
  handler: async (ctx, args) => {
    const { period } = args;
    const rows =
      period === undefined
        ? await ctx.db
            .query("rollups")
            .withIndex("by_scope_subject", (q) =>
              q.eq("scope", args.scope).eq("subjectRef", args.subjectRef),
            )
            .collect()
        : await ctx.db
            .query("rollups")
            .withIndex("by_scope_subject_period", (q) =>
              q.eq("scope", args.scope).eq("subjectRef", args.subjectRef).eq("period", period),
            )
            .collect();
    return rows.map(toSubjectUsageEntry);
  },
});

/** One page of `listSubjectUsage`, for a subject with more rollups than one query may read. */
export const listSubjectUsagePage = query({
  args: { scope: v.string(), subjectRef: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(subjectUsageEntry),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("rollups")
      .withIndex("by_scope_subject", (q) =>
        q.eq("scope", args.scope).eq("subjectRef", args.subjectRef),
      )
      .paginate(args.paginationOpts);
    return { ...result, page: result.page.map(toSubjectUsageEntry) };
  },
});

/**
 * Reconcile the materialized rollup against the surviving raw records for a
 * `(meter, subject, period)`: recomputes the value by re-folding the records under
 * the meter's aggregation and compares. `consistent` is `rollupValue ===
 * recomputedValue`; it is complete only when the full record history survives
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
    scope: v.string(),
    meter: v.string(),
    subjectRef: v.string(),
    period: v.string(),
    paginationOpts: v.optional(paginationOptsValidator),
    previous: v.optional(
      v.object({ recomputedValue: v.number(), recordsRemaining: v.number() }),
    ),
  },
  returns: verifyResult,
  handler: async (ctx, args) => {
    const meter = await ctx.db
      .query("meters")
      .withIndex("by_scope_key", (q) =>
        q.eq("scope", args.scope).eq("key", args.meter),
      )
      .unique();
    if (meter === null) {
      throw new ConvexError({
        code: "METER_NOT_FOUND",
        message: `no meter "${args.meter}" in scope "${args.scope}"`,
      });
    }
    const rollup = await ctx.db
      .query("rollups")
      .withIndex("by_scope_meter_subject_period", (q) =>
        q
          .eq("scope", args.scope)
          .eq("meterKey", args.meter)
          .eq("subjectRef", args.subjectRef)
          .eq("period", args.period),
      )
      .unique();
    const records = ctx.db
      .query("records")
      .withIndex("by_scope_meter_subject_period", (q) =>
        q
          .eq("scope", args.scope)
          .eq("meterKey", args.meter)
          .eq("subjectRef", args.subjectRef)
          .eq("period", args.period),
      );
    const page =
      args.paginationOpts === undefined ? undefined : await records.paginate(args.paginationOpts);
    const rows = page === undefined ? await records.collect() : page.page;
    // `previous` only carries totals between pages; an unpaged call reads every record.
    const previous = page === undefined ? undefined : args.previous;
    let recomputed = previous?.recomputedValue ?? 0;
    let folded = previous?.recordsRemaining ?? 0;
    for (const row of rows) {
      recomputed =
        folded === 0 ? row.quantity : applyAggregation(meter.aggregation, recomputed, row.quantity);
      folded++;
    }
    const rollupValue = rollup?.value ?? 0;
    return {
      rollupValue,
      rollupCount: rollup?.count ?? 0,
      recomputedValue: recomputed,
      recordsRemaining: folded,
      consistent: rollupValue === recomputed,
      ...(page === undefined ? {} : { isDone: page.isDone, continueCursor: page.continueCursor }),
    };
  },
});
