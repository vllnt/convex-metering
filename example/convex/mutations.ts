import { v } from "convex/values";

import { mutation } from "./_generated/server";
import {
  aggregationArgument,
  limitResult,
  metering,
  recordResult,
  scoped,
} from "./shared";

/** Full-options defineMeter — exercises explicit aggregation/unit/scope. */
export const defineMeter = mutation({
  args: {
    aggregation: v.optional(aggregationArgument),
    key: v.string(),
    scope: v.optional(v.string()),
    unit: v.optional(v.string()),
  },
  handler: (ctx, a) =>
    metering.defineMeter(ctx, a.key, {
      aggregation: a.aggregation,
      scope: a.scope,
      unit: a.unit,
    }),
  returns: v.object({ created: v.boolean() }),
});

/** Minimal defineMeter — omits aggregation/unit/scope to exercise client defaults. */
export const defineMeterDefaults = mutation({
  args: { key: v.string() },
  handler: (ctx, a) => metering.defineMeter(ctx, a.key),
  returns: v.object({ created: v.boolean() }),
});

export const record = mutation({
  args: {
    actorRef: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    meter: v.string(),
    period: v.optional(v.string()),
    quantity: v.number(),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.record(ctx, a.meter, a.subjectRef, a.quantity, {
      actorRef: a.actorRef,
      idempotencyKey: a.idempotencyKey,
      period: a.period,
      scope: a.scope,
    }),
  returns: recordResult,
});

/** Minimal record — omits options to exercise the client defaults. */
export const recordDefaults = mutation({
  args: { meter: v.string(), quantity: v.number(), subjectRef: v.string() },
  handler: (ctx, a) => metering.record(ctx, a.meter, a.subjectRef, a.quantity),
  returns: recordResult,
});

export const recordWithLimit = mutation({
  args: {
    actorRef: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    limit: v.number(),
    meter: v.string(),
    period: v.optional(v.string()),
    quantity: v.number(),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.recordWithLimit(ctx, a.meter, a.subjectRef, a.quantity, a.limit, {
      actorRef: a.actorRef,
      idempotencyKey: a.idempotencyKey,
      period: a.period,
      scope: a.scope,
    }),
  returns: limitResult,
});

export const adjust = mutation({
  args: {
    actorRef: v.optional(v.string()),
    delta: v.number(),
    idempotencyKey: v.optional(v.string()),
    meter: v.string(),
    period: v.optional(v.string()),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.adjust(ctx, a.meter, a.subjectRef, a.delta, {
      actorRef: a.actorRef,
      idempotencyKey: a.idempotencyKey,
      period: a.period,
      scope: a.scope,
    }),
  returns: recordResult,
});

export const closePeriod = mutation({
  args: {
    meter: v.string(),
    period: v.optional(v.string()),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.closePeriod(ctx, a.meter, a.subjectRef, {
      period: a.period,
      scope: a.scope,
    }),
  returns: v.boolean(),
});

export const reset = mutation({
  args: {
    batch: v.optional(v.number()),
    meter: v.string(),
    period: v.optional(v.string()),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.reset(ctx, a.meter, a.subjectRef, {
      batch: a.batch,
      period: a.period,
      scope: a.scope,
    }),
  returns: v.number(),
});

export const eraseSubject = mutation({
  args: {
    batch: v.optional(v.number()),
    scope: v.optional(v.string()),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    metering.eraseSubject(ctx, a.subjectRef, {
      batch: a.batch,
      scope: a.scope,
    }),
  returns: v.number(),
});

export const pruneRecords = mutation({
  args: { batch: v.optional(v.number()), before: v.number() },
  handler: (ctx, a) => metering.pruneRecords(ctx, a.before, a.batch),
  returns: v.number(),
});

/** Minimal pruneRecords — omits batch to exercise the default page size. */
export const pruneRecordsDefaults = mutation({
  args: { before: v.number() },
  handler: (ctx, a) => metering.pruneRecords(ctx, a.before),
  returns: v.number(),
});

export const pruneSeen = mutation({
  args: { batch: v.optional(v.number()), before: v.number() },
  handler: (ctx, a) => metering.pruneSeen(ctx, a.before, a.batch),
  returns: v.number(),
});

/** Scoped-client variants — exercise the `defaultScope` / `defaultPeriod` defaults. */
export const defineMeterScoped = mutation({
  args: { key: v.string() },
  handler: (ctx, a) => scoped.defineMeter(ctx, a.key),
  returns: v.object({ created: v.boolean() }),
});

export const recordScoped = mutation({
  args: { meter: v.string(), quantity: v.number(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.record(ctx, a.meter, a.subjectRef, a.quantity),
  returns: recordResult,
});

export const resetScoped = mutation({
  args: { meter: v.string(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.reset(ctx, a.meter, a.subjectRef),
  returns: v.number(),
});

export const eraseSubjectScoped = mutation({
  args: { subjectRef: v.string() },
  handler: (ctx, a) => scoped.eraseSubject(ctx, a.subjectRef),
  returns: v.number(),
});

export const closePeriodScoped = mutation({
  args: { meter: v.string(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.closePeriod(ctx, a.meter, a.subjectRef),
  returns: v.boolean(),
});

export const adjustScoped = mutation({
  args: { delta: v.number(), meter: v.string(), subjectRef: v.string() },
  handler: (ctx, a) => scoped.adjust(ctx, a.meter, a.subjectRef, a.delta),
  returns: recordResult,
});

export const recordWithLimitScoped = mutation({
  args: {
    limit: v.number(),
    meter: v.string(),
    quantity: v.number(),
    subjectRef: v.string(),
  },
  handler: (ctx, a) =>
    scoped.recordWithLimit(ctx, a.meter, a.subjectRef, a.quantity, a.limit),
  returns: limitResult,
});

/**
 * Host-side billing — reads a period's usage from the component, multiplies by the
 * host's own rate, and writes an invoice to the host's own table. Demonstrates the
 * boundary: the component owns accurate usage; the host owns pricing.
 */
export const billFromUsage = mutation({
  args: {
    meter: v.string(),
    period: v.string(),
    rate: v.number(),
    subjectRef: v.string(),
  },
  handler: async (ctx, a) => {
    const used = await metering.usage(ctx, a.meter, a.subjectRef, {
      period: a.period,
    });
    if (used === null) {
      return null;
    }
    const amount = used.value * a.rate;
    await ctx.db.insert("invoices", {
      amount,
      period: a.period,
      subjectRef: a.subjectRef,
    });
    return amount;
  },
  returns: v.union(v.null(), v.number()),
});
