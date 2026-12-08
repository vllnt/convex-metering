/// <reference types="vite/client" />
import type { FunctionReturnType } from "convex/server";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

// convex-test enforces Convex's per-execution limits only with `transactionLimits`.
// 33,000 rows is above the 32,000 documents one function may read.
const ROWS = 33_000;
const CHUNK = 11_000;
const PAGE = { numItems: 8000 };

/** `start`, `start + step`, ... below `end`. */
function range(start: number, end: number, step = 1): number[] {
  return Array.from(
    { length: Math.ceil((end - start) / step) },
    (_value, offset) => start + offset * step,
  );
}

function setup() {
  return convexTest({ modules, schema, transactionLimits: true });
}

describe("reads past the per-query read limit", () => {
  test("verify folds a period with more records than one query may read, page by page", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
      scope: "s",
      unit: "requests",
    });
    const row = {
      meterKey: "api",
      period: "p",
      quantity: 1,
      recordedAt: 1,
      scope: "s",
      subjectRef: "u",
    };
    const chunks = range(0, ROWS, CHUNK).map(() =>
      Array.from({ length: CHUNK }, () => row),
    );
    for (const chunk of chunks) {
      await t.run(async (ctx) => {
        for (const record of chunk) {
          await ctx.db.insert("records", { ...record });
        }
      });
    }
    await t.run(async (ctx) => {
      await ctx.db.insert("rollups", {
        count: ROWS,
        meterKey: "api",
        period: "p",
        scope: "s",
        subjectRef: "u",
        updatedAt: 1,
        value: ROWS,
      });
    });
    const base = { meter: "api", period: "p", scope: "s", subjectRef: "u" };
    await expect(t.query(api.queries.verify, base)).rejects.toThrow(
      /Scanned too many documents/,
    );
    type Verified = FunctionReturnType<typeof api.queries.verify>;
    const fold = async (result: Verified): Promise<Verified> =>
      result.isDone === true
        ? result
        : fold(
            await t.query(api.queries.verify, {
              ...base,
              paginationOpts: {
                ...PAGE,
                cursor: result.continueCursor ?? null,
              },
              previous: {
                recomputedValue: result.recomputedValue,
                recordsRemaining: result.recordsRemaining,
              },
            }),
          );
    const first = await t.query(api.queries.verify, {
      ...base,
      paginationOpts: { ...PAGE, cursor: null },
    });
    expect(await fold(first)).toMatchObject({
      consistent: true,
      recomputedValue: ROWS,
      recordsRemaining: ROWS,
      rollupValue: ROWS,
    });
  }, 120_000);

  test("listSubjectUsagePage and a period filter read a subject with more rollups than one query may", async () => {
    const t = setup();
    for (const done of range(0, ROWS, CHUNK)) {
      await t.run(async (ctx) => {
        for (const index of range(done, done + CHUNK)) {
          await ctx.db.insert("rollups", {
            count: 1,
            meterKey: `m${String(index % 30)}`,
            period: `p${String(Math.floor(index / 30))}`,
            scope: "s",
            subjectRef: "u",
            updatedAt: 1,
            value: 1,
          });
        }
      });
    }
    await expect(
      t.query(api.queries.listSubjectUsage, { scope: "s", subjectRef: "u" }),
    ).rejects.toThrow(/Scanned too many documents/);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        period: "p7",
        scope: "s",
        subjectRef: "u",
      }),
    ).toHaveLength(30);
    const page = (cursor: null | string) =>
      t.query(api.queries.listSubjectUsagePage, {
        paginationOpts: { ...PAGE, cursor },
        scope: "s",
        subjectRef: "u",
      });
    const countRows = async (cursor: null | string): Promise<number> => {
      const result = await page(cursor);
      return result.isDone
        ? result.page.length
        : result.page.length + (await countRows(result.continueCursor));
    };
    expect(await countRows(null)).toBe(ROWS);
  }, 120_000);
});
