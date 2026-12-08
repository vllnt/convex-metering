import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { v } from "convex/values";

import { query } from "./_generated/server";
import {
  metering,
  meterObject,
  meterOrNull,
  scoped,
  subjectUsageEntries,
  subjectUsageEntry,
  usageEntries,
  usageEntry,
  usageProjection,
  verifyResult,
} from "./shared";

export const getMeter = query({
  args: { key: v.string(), scope: v.optional(v.string()) },
  handler: (ctx, a) => metering.getMeter(ctx, a.key, a.scope),
  returns: meterOrNull,
});

export const listMeters = query({
  args: { scope: v.optional(v.string()) },
  handler: (ctx, a) => metering.listMeters(ctx, a.scope),
  returns: v.array(meterObject),
});

export const usage = query({
  args: {
    meter: v.string(),
    period: v.optional(v.string()),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.usage(ctx, a.meter, a.subjectRef, {
      period: a.period,
      scope: a.scope,
    }),
  returns: usageProjection,
});

export const listUsage = query({
  args: {
    meter: v.string(),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) => metering.listUsage(ctx, a.meter, a.subjectRef, a.scope),
  returns: usageEntries,
});

export const listUsagePage = query({
  args: {
    meter: v.string(),
    paginationOpts: paginationOptsValidator,
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.listUsagePage(
      ctx,
      a.meter,
      a.subjectRef,
      a.paginationOpts,
      a.scope,
    ),
  returns: paginationResultValidator(usageEntry),
});

export const listSubjectUsage = query({
  args: {
    period: v.optional(v.string()),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.listSubjectUsage(
      ctx,
      a.subjectRef,
      a.period === undefined ? a.scope : { period: a.period, scope: a.scope },
    ),
  returns: subjectUsageEntries,
});

export const listSubjectUsagePage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.listSubjectUsagePage(ctx, a.subjectRef, a.paginationOpts, a.scope),
  returns: paginationResultValidator(subjectUsageEntry),
});

export const verify = query({
  args: {
    meter: v.string(),
    paginationOpts: v.optional(paginationOptsValidator),
    period: v.optional(v.string()),
    previous: v.optional(verifyResult),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.verify(ctx, a.meter, a.subjectRef, {
      paginationOpts: a.paginationOpts,
      period: a.period,
      previous: a.previous,
      scope: a.scope,
    }),
  returns: verifyResult,
});

export const usageScoped = query({
  args: { meter: v.string(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.usage(ctx, a.meter, a.subjectRef),
  returns: usageProjection,
});

export const getMeterScoped = query({
  args: { key: v.string() },
  handler: (ctx, a) => scoped.getMeter(ctx, a.key),
  returns: meterOrNull,
});

export const listMetersScoped = query({
  args: {},
  handler: (ctx) => scoped.listMeters(ctx),
  returns: v.array(meterObject),
});

export const listUsageScoped = query({
  args: { meter: v.string(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.listUsage(ctx, a.meter, a.subjectRef),
  returns: usageEntries,
});

export const listSubjectUsageScoped = query({
  args: { subjectRef: v.string() },
  handler: (ctx, a) => scoped.listSubjectUsage(ctx, a.subjectRef),
  returns: subjectUsageEntries,
});

export const verifyScoped = query({
  args: { meter: v.string(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.verify(ctx, a.meter, a.subjectRef),
  returns: verifyResult,
});

export const invoiceTotal = query({
  args: { period: v.string(), subjectRef: v.string() },
  handler: async (ctx, a) => {
    const rows = await ctx.db
      .query("invoices")
      .withIndex("by_subject_period", (q) =>
        q.eq("subjectRef", a.subjectRef).eq("period", a.period),
      )
      .collect();
    return rows.reduce((sum, row) => sum + row.amount, 0);
  },
  returns: v.number(),
});
