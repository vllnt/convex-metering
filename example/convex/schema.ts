import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * The example host app's own table. Invoices live in the HOST's table — outside
 * the component's sandboxed tables — to show the boundary: the component
 * owns accurate usage rollups; the host turns a period's usage into a bill at its
 * own rate.
 */
export default defineSchema({
  invoices: defineTable({
    amount: v.number(),
    period: v.string(),
    subjectRef: v.string(),
  }).index("by_subject_period", ["subjectRef", "period"]),
});
