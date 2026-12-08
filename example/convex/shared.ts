import { v } from "convex/values";

import { Metering } from "../../src/client";

import { components } from "./_generated/api";

/**
 * Host-app wrappers. The host owns auth: resolve identity here, then pass an
 * opaque `subjectRef` (and host-chosen `period`) into the metering client. Time is
 * server-sourced inside the component.
 */
export const metering = new Metering(components.metering);

/** A second client with non-default options — exercises the client defaults. */
export const scoped = new Metering(components.metering, {
  defaultPeriod: "2026-Q2",
  defaultScope: "tenant",
});

export const aggregationArgument = v.union(
  v.literal("sum"),
  v.literal("max"),
  v.literal("last"),
);
export const recordResult = v.union(
  v.object({ count: v.number(), recorded: v.literal(true), value: v.number() }),
  v.object({ reason: v.literal("duplicate"), recorded: v.literal(false) }),
);
export const limitResult = v.union(
  v.object({ count: v.number(), recorded: v.literal(true), value: v.number() }),
  v.object({ reason: v.literal("duplicate"), recorded: v.literal(false) }),
  v.object({
    limit: v.number(),
    reason: v.literal("limit_exceeded"),
    recorded: v.literal(false),
    value: v.number(),
  }),
);
export const meterObject = v.object({
  aggregation: aggregationArgument,
  createdAt: v.number(),
  key: v.string(),
  scope: v.string(),
  unit: v.string(),
});
export const meterOrNull = v.union(v.null(), meterObject);
export const usageProjection = v.union(
  v.null(),
  v.object({ closed: v.boolean(), count: v.number(), value: v.number() }),
);
export const usageEntry = v.object({
  closed: v.boolean(),
  count: v.number(),
  period: v.string(),
  value: v.number(),
});
export const usageEntries = v.array(usageEntry);
export const subjectUsageEntry = v.object({
  closed: v.boolean(),
  count: v.number(),
  meter: v.string(),
  period: v.string(),
  value: v.number(),
});
export const subjectUsageEntries = v.array(subjectUsageEntry);
export const verifyResult = v.object({
  consistent: v.boolean(),
  continueCursor: v.optional(v.string()),
  isDone: v.optional(v.boolean()),
  recomputedValue: v.number(),
  recordsRemaining: v.number(),
  rollupCount: v.number(),
  rollupValue: v.number(),
});
