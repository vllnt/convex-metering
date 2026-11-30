/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

// convex-test enforces Convex's per-execution limits only with `transactionLimits`.
// 33,000 rows is above the 32,000 documents one function may read.
const ROWS = 33_000;
const CHUNK = 11_000;
const PAGE = { numItems: 8_000 };

function setup() {
  return convexTest({ schema, modules, transactionLimits: true });
}

describe("reads past the per-query read limit", () => {
  test("verify folds a period with more records than one query may read, page by page", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      scope: "s",
      key: "api",
      aggregation: "sum",
      unit: "requests",
    });
    for (let done = 0; done < ROWS; done += CHUNK) {
      await t.run(async (ctx) => {
        for (let i = 0; i < CHUNK; i++) {
          await ctx.db.insert("records", {
            scope: "s",
            meterKey: "api",
            subjectRef: "u",
            quantity: 1,
            period: "p",
            recordedAt: 1,
          });
        }
      });
    }
    await t.run(async (ctx) => {
      await ctx.db.insert("rollups", {
        scope: "s",
        meterKey: "api",
        subjectRef: "u",
        period: "p",
        value: ROWS,
        count: ROWS,
        updatedAt: 1,
      });
    });
    const base = { scope: "s", meter: "api", subjectRef: "u", period: "p" };
    await expect(t.query(api.queries.verify, base)).rejects.toThrow(/Scanned too many documents/);
    let result = await t.query(api.queries.verify, {
      ...base,
      paginationOpts: { ...PAGE, cursor: null },
    });
    while (result.isDone !== true) {
      result = await t.query(api.queries.verify, {
        ...base,
        paginationOpts: { ...PAGE, cursor: result.continueCursor ?? null },
        previous: {
          recomputedValue: result.recomputedValue,
          recordsRemaining: result.recordsRemaining,
        },
      });
    }
    expect(result).toMatchObject({
      rollupValue: ROWS,
      recomputedValue: ROWS,
      recordsRemaining: ROWS,
      consistent: true,
    });
  }, 120_000);

  test("listSubjectUsagePage and a period filter read a subject with more rollups than one query may", async () => {
    const t = setup();
    for (let done = 0; done < ROWS; done += CHUNK) {
      await t.run(async (ctx) => {
        for (let i = done; i < done + CHUNK; i++) {
          await ctx.db.insert("rollups", {
            scope: "s",
            meterKey: `m${String(i % 30)}`,
            subjectRef: "u",
            period: `p${String(Math.floor(i / 30))}`,
            value: 1,
            count: 1,
            updatedAt: 1,
          });
        }
      });
    }
    await expect(
      t.query(api.queries.listSubjectUsage, { scope: "s", subjectRef: "u" }),
    ).rejects.toThrow(/Scanned too many documents/);
    expect(
      await t.query(api.queries.listSubjectUsage, { scope: "s", subjectRef: "u", period: "p7" }),
    ).toHaveLength(30);
    const page = (cursor: string | null) =>
      t.query(api.queries.listSubjectUsagePage, {
        scope: "s",
        subjectRef: "u",
        paginationOpts: { ...PAGE, cursor },
      });
    let result = await page(null);
    let rows = result.page.length;
    while (!result.isDone) {
      result = await page(result.continueCursor);
      rows += result.page.length;
    }
    expect(rows).toBe(ROWS);
  }, 120_000);
});
