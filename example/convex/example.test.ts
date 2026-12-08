import type { FunctionReturnType } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Metering } from "../../src/client";
import { register } from "../../src/test";

import { api, components } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

type Verified = FunctionReturnType<typeof api.queries.verify>;

/** Fold `verify` pages of two records each until `isDone`; counts the pages read. */
async function foldPages(
  t: ReturnType<typeof setup>,
  base: { meter: string; period: string; subjectRef: string },
  page: Verified,
): Promise<{ pages: number; result: Verified }> {
  if (page.isDone === true) {
    return { pages: 1, result: page };
  }
  const next = await t.query(api.queries.verify, {
    ...base,
    paginationOpts: { cursor: page.continueCursor ?? null, numItems: 2 },
    previous: page,
  });
  const rest = await foldPages(t, base, next);
  return { pages: rest.pages + 1, result: rest.result };
}

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("metering — defineMeter + aggregation lock", () => {
  test("first define inserts; re-define updates; defaults are sum/empty-unit", async () => {
    const t = setup();
    expect(
      await t.mutation(api.mutations.defineMeter, {
        aggregation: "sum",
        key: "m",
        unit: "u",
      }),
    ).toEqual({ created: true });
    expect(
      await t.mutation(api.mutations.defineMeter, {
        aggregation: "sum",
        key: "m",
        unit: "u2",
      }),
    ).toEqual({ created: false });
    await t.mutation(api.mutations.defineMeterDefaults, { key: "d" });
    const definition = await t.query(api.queries.getMeter, { key: "d" });
    expect(definition).toMatchObject({ aggregation: "sum", unit: "" });
  });

  test("aggregation change is allowed before usage, locked after", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    // no usage yet → may change
    expect(
      await t.mutation(api.mutations.defineMeter, {
        aggregation: "max",
        key: "m",
      }),
    ).toEqual({ created: false });
    // record some usage, then a change is locked
    await t.mutation(api.mutations.record, {
      meter: "m",
      period: "p",
      quantity: 5,
      subjectRef: "s",
    });
    await expect(
      t.mutation(api.mutations.defineMeter, { aggregation: "last", key: "m" }),
    ).rejects.toThrow(/AGGREGATION_LOCKED|immutable/);
  });
});

describe("metering — record validation + gauge guard", () => {
  test("negative / non-finite quantity is rejected", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "m" });
    await expect(
      t.mutation(api.mutations.record, {
        meter: "m",
        quantity: -1,
        subjectRef: "s",
      }),
    ).rejects.toThrow(/INVALID_QUANTITY/);
    await expect(
      t.mutation(api.mutations.record, {
        meter: "m",
        quantity: Infinity,
        subjectRef: "s",
      }),
    ).rejects.toThrow(/INVALID_QUANTITY/);
  });

  test("recording against an undefined meter is rejected", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.record, {
        meter: "ghost",
        quantity: 1,
        subjectRef: "s",
      }),
    ).rejects.toThrow(/METER_NOT_FOUND/);
  });

  test("an idempotencyKey on a non-sum gauge meter is rejected", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "max",
      key: "gauge",
    });
    await expect(
      t.mutation(api.mutations.record, {
        idempotencyKey: "k",
        meter: "gauge",
        period: "p",
        quantity: 1,
        subjectRef: "s",
      }),
    ).rejects.toThrow(/IDEMPOTENCY_NOT_SUPPORTED|gauge/);
  });
});

describe("metering — record + rollup (sum / max / last)", () => {
  test("first record inserts the rollup; subsequent records sum", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    expect(
      await t.mutation(api.mutations.record, {
        meter: "api",
        period: "p",
        quantity: 3,
        subjectRef: "o",
      }),
    ).toEqual({ count: 1, recorded: true, value: 3 });
    expect(
      await t.mutation(api.mutations.record, {
        meter: "api",
        period: "p",
        quantity: 4,
        subjectRef: "o",
      }),
    ).toEqual({ count: 2, recorded: true, value: 7 });
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual({ closed: false, count: 2, value: 7 });
  });

  test("record defaults use the client default period", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    await t.mutation(api.mutations.recordDefaults, {
      meter: "api",
      quantity: 5,
      subjectRef: "o",
    });
    expect(
      await t.query(api.queries.usage, { meter: "api", subjectRef: "o" }),
    ).toMatchObject({
      count: 1,
      value: 5,
    });
  });

  test("max keeps the peak, last overwrites", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "max",
      key: "peak",
    });
    await t.mutation(api.mutations.record, {
      meter: "peak",
      period: "p",
      quantity: 10,
      subjectRef: "s",
    });
    expect(
      await t.mutation(api.mutations.record, {
        meter: "peak",
        period: "p",
        quantity: 4,
        subjectRef: "s",
      }),
    ).toEqual({ count: 2, recorded: true, value: 10 });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "last",
      key: "gauge",
    });
    await t.mutation(api.mutations.record, {
      meter: "gauge",
      period: "p",
      quantity: 10,
      subjectRef: "s",
    });
    expect(
      await t.mutation(api.mutations.record, {
        meter: "gauge",
        period: "p",
        quantity: 4,
        subjectRef: "s",
      }),
    ).toEqual({ count: 2, recorded: true, value: 4 });
  });
});

describe("metering — idempotency decoupled from prune (the blocker fix)", () => {
  test("a repeat record with the same key is a no-op, and stays deduped AFTER pruning records", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    expect(
      await t.mutation(api.mutations.record, {
        actorRef: "worker-7",
        idempotencyKey: "evt_1",
        meter: "api",
        period: "p",
        quantity: 2,
        subjectRef: "o",
      }),
    ).toEqual({ count: 1, recorded: true, value: 2 });
    expect(
      await t.mutation(api.mutations.record, {
        idempotencyKey: "evt_1",
        meter: "api",
        period: "p",
        quantity: 2,
        subjectRef: "o",
      }),
    ).toEqual({ reason: "duplicate", recorded: false });

    // prune ALL raw records (rollup + seen survive)
    vi.setSystemTime(1000);
    expect(await t.mutation(api.mutations.pruneRecords, { before: 1000 })).toBe(
      1,
    );
    // a redelivered event with the SAME key still dedups (no double-count)
    expect(
      await t.mutation(api.mutations.record, {
        idempotencyKey: "evt_1",
        meter: "api",
        period: "p",
        quantity: 2,
        subjectRef: "o",
      }),
    ).toEqual({ reason: "duplicate", recorded: false });
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toMatchObject({ count: 1, value: 2 });
  });

  test("concurrent records with the same key yield exactly one recorded", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    const results = await Promise.all([
      t.mutation(api.mutations.record, {
        idempotencyKey: "race",
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
      t.mutation(api.mutations.record, {
        idempotencyKey: "race",
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ]);
    expect(results.filter((r) => r.recorded)).toHaveLength(1);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toMatchObject({ count: 1, value: 1 });
  });

  test("pruneSeen removes old idempotency keys", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.record, {
      idempotencyKey: "old",
      meter: "api",
      period: "p",
      quantity: 1,
      subjectRef: "o",
    });
    vi.setSystemTime(1000);
    expect(await t.mutation(api.mutations.pruneSeen, { before: 1000 })).toBe(1);
    // key gone → the same key now counts again
    expect(
      await t.mutation(api.mutations.record, {
        idempotencyKey: "old",
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ).toMatchObject({ recorded: true });
  });
});

describe("metering — closePeriod (freeze)", () => {
  test("closing a period freezes it; record/adjust then throw PERIOD_CLOSED", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 5,
      subjectRef: "o",
    });
    expect(
      await t.mutation(api.mutations.closePeriod, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toMatchObject({ closed: true });
    await expect(
      t.mutation(api.mutations.record, {
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ).rejects.toThrow(/PERIOD_CLOSED|closed/);
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: -1,
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/PERIOD_CLOSED|closed/);
  });

  test("closing a period with no usage returns false", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    expect(
      await t.mutation(api.mutations.closePeriod, {
        meter: "api",
        period: "p",
        subjectRef: "nobody",
      }),
    ).toBe(false);
  });
});

describe("metering — adjust (signed corrections, sum-only)", () => {
  test("adjust corrects a sum rollup up and down, never below zero", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    // adjust with no prior rollup (positive) seeds it
    expect(
      await t.mutation(api.mutations.adjust, {
        delta: 10,
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual({ count: 1, recorded: true, value: 10 });
    // negative correction
    expect(
      await t.mutation(api.mutations.adjust, {
        delta: -3,
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual({ count: 2, recorded: true, value: 7 });
    // verify the rollup still equals the sum of records
    expect(
      await t
        .query(api.queries.verify, {
          meter: "api",
          period: "p",
          subjectRef: "o",
        })
        .then((value) => value.consistent),
    ).toBe(true);
    // an over-correction is rejected
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: -100,
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/ADJUST_BELOW_ZERO|negative/);
  });

  test("adjust rejects a non-finite delta, an undefined meter, and a non-sum meter", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: 1,
        meter: "ghost",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/METER_NOT_FOUND/);
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: Infinity,
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/INVALID_QUANTITY/);
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "max",
      key: "gauge",
    });
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: 1,
        meter: "gauge",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/ADJUST_REQUIRES_SUM|sum/);
  });

  test("adjust is idempotent via idempotencyKey", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 5,
      subjectRef: "o",
    });
    expect(
      await t.mutation(api.mutations.adjust, {
        actorRef: "support-agent",
        delta: -2,
        idempotencyKey: "refund_1",
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual({ count: 2, recorded: true, value: 3 });
    expect(
      await t.mutation(api.mutations.adjust, {
        delta: -2,
        idempotencyKey: "refund_1",
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual({ reason: "duplicate", recorded: false });
  });
});

describe("metering — recordWithLimit (atomic enforcement)", () => {
  test("records under the limit, refuses over it, and dedups", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    // first call seeds the rollup (under limit) — rollup-null branch
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        actorRef: "worker-7",
        idempotencyKey: "a",
        limit: 10,
        meter: "api",
        period: "p",
        quantity: 3,
        subjectRef: "o",
      }),
    ).toEqual({ count: 1, recorded: true, value: 3 });
    // duplicate key, still under the limit (3+3=6 ≤ 10) → duplicate
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        idempotencyKey: "a",
        limit: 10,
        meter: "api",
        period: "p",
        quantity: 3,
        subjectRef: "o",
      }),
    ).toEqual({ reason: "duplicate", recorded: false });
    // a big event would cross the limit (3+20 > 10) → refused, value unchanged
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        limit: 10,
        meter: "api",
        period: "p",
        quantity: 20,
        subjectRef: "o",
      }),
    ).toEqual({
      limit: 10,
      reason: "limit_exceeded",
      recorded: false,
      value: 3,
    });
    // a small event still fits (3+2=5 ≤ 10) — rollup-present branch
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        limit: 10,
        meter: "api",
        period: "p",
        quantity: 2,
        subjectRef: "o",
      }),
    ).toMatchObject({ recorded: true, value: 5 });
  });

  test("records a value that lands exactly on the limit and refuses one unit more", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    const call = { limit: 10, meter: "api", period: "p", subjectRef: "o" };
    await t.mutation(api.mutations.recordWithLimit, { ...call, quantity: 4 });
    // 4 + 6 = 10 is not over the limit (`<= limit`) → recorded
    expect(
      await t.mutation(api.mutations.recordWithLimit, { ...call, quantity: 6 }),
    ).toEqual({
      count: 2,
      recorded: true,
      value: 10,
    });
    // 10 + 1 = 11 is over it → refused, value unchanged
    expect(
      await t.mutation(api.mutations.recordWithLimit, { ...call, quantity: 1 }),
    ).toEqual({
      limit: 10,
      reason: "limit_exceeded",
      recorded: false,
      value: 10,
    });
  });

  test("a duplicate stays a duplicate even when the current projection exceeds its limit", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    const original = {
      idempotencyKey: "same-delivery",
      limit: 10,
      meter: "api",
      period: "p",
      quantity: 3,
      subjectRef: "o",
    };
    expect(
      await t.mutation(api.mutations.recordWithLimit, original),
    ).toMatchObject({
      recorded: true,
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 7,
      subjectRef: "o",
    });
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        ...original,
        limit: 1,
      }),
    ).toEqual({ reason: "duplicate", recorded: false });
  });

  test("recordWithLimit validates quantity, limit, meter, and the gauge guard", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.recordWithLimit, {
        limit: 10,
        meter: "ghost",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ).rejects.toThrow(/METER_NOT_FOUND/);
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await expect(
      t.mutation(api.mutations.recordWithLimit, {
        limit: 10,
        meter: "api",
        period: "p",
        quantity: -1,
        subjectRef: "o",
      }),
    ).rejects.toThrow(/INVALID_QUANTITY/);
    for (const limit of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        t.mutation(api.mutations.recordWithLimit, {
          limit,
          meter: "api",
          period: "p",
          quantity: 1,
          subjectRef: "o",
        }),
      ).rejects.toThrow(/INVALID_LIMIT|non-negative finite/);
    }
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "max",
      key: "gauge",
    });
    await expect(
      t.mutation(api.mutations.recordWithLimit, {
        idempotencyKey: "k",
        limit: 10,
        meter: "gauge",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ).rejects.toThrow(/IDEMPOTENCY_NOT_SUPPORTED/);
  });

  test("recordWithLimit refuses recording into a closed period", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 1,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.closePeriod, {
      meter: "api",
      period: "p",
      subjectRef: "o",
    });
    await expect(
      t.mutation(api.mutations.recordWithLimit, {
        limit: 100,
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ).rejects.toThrow(/PERIOD_CLOSED|closed/);
  });
});

describe("metering — usage / listUsage / listMeters / verify reads", () => {
  test("usage is null for an unmetered subject; listMeters lists the scope", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
      unit: "req",
    });
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "nobody",
      }),
    ).toBeNull();
    expect(
      await t
        .query(api.queries.listMeters, {})
        .then((value) => value.map((m) => m.key)),
    ).toEqual(["api"]);
    expect(await t.query(api.queries.listMeters, { scope: "empty" })).toEqual(
      [],
    );
  });

  test("listUsage + listSubjectUsage report a subject's periods/meters", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "gb",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-05",
      quantity: 1,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-06",
      quantity: 2,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "2026-06",
      quantity: 9,
      subjectRef: "o",
    });
    expect(
      await t.query(api.queries.listUsage, { meter: "api", subjectRef: "o" }),
    ).toHaveLength(2);
    expect(
      await t.query(api.queries.listSubjectUsage, { subjectRef: "o" }),
    ).toHaveLength(3);
    expect(
      await t.query(api.queries.listSubjectUsage, { subjectRef: "nobody" }),
    ).toEqual([]);
  });

  test("verify reconciles, flags inconsistency after a prune, and rejects an unknown meter", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    // no usage yet → consistent zeros (rollup null branch)
    expect(
      await t.query(api.queries.verify, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual({
      consistent: true,
      recomputedValue: 0,
      recordsRemaining: 0,
      rollupCount: 0,
      rollupValue: 0,
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 2,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 3,
      subjectRef: "o",
    });
    const ok = await t.query(api.queries.verify, {
      meter: "api",
      period: "p",
      subjectRef: "o",
    });
    expect(ok).toMatchObject({
      consistent: true,
      recomputedValue: 5,
      recordsRemaining: 2,
      rollupValue: 5,
    });
    // prune records → rollup survives but can't be recomputed → inconsistent
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.pruneRecords, { before: 1000 });
    const pruned = await t.query(api.queries.verify, {
      meter: "api",
      period: "p",
      subjectRef: "o",
    });
    expect(pruned).toMatchObject({
      consistent: false,
      recordsRemaining: 0,
      rollupValue: 5,
    });
    await expect(
      t.query(api.queries.verify, {
        meter: "ghost",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/METER_NOT_FOUND/);
  });
});

describe("metering — paginated reads", () => {
  test("verify folds a period page by page and is consistent once done", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "max",
      key: "peak",
    });
    for (const quantity of [2, 3, 4, 5, 6]) {
      await t.mutation(api.mutations.record, {
        meter: "api",
        period: "p",
        quantity,
        subjectRef: "o",
      });
      await t.mutation(api.mutations.record, {
        meter: "peak",
        period: "p",
        quantity,
        subjectRef: "o",
      });
    }
    for (const meter of ["api", "peak"]) {
      const base = { meter, period: "p", subjectRef: "o" };
      const first = await t.query(api.queries.verify, {
        ...base,
        paginationOpts: { cursor: null, numItems: 2 },
      });
      const { pages, result } = await foldPages(t, base, first);
      expect(pages).toBe(3);
      const whole = await t.query(api.queries.verify, base);
      expect(whole).not.toHaveProperty("isDone");
      expect(result).toMatchObject({
        consistent: true,
        recomputedValue: whole.recomputedValue,
        recordsRemaining: 5,
        rollupValue: whole.rollupValue,
      });
    }
  });

  test("verify ignores previous when paginationOpts is not passed", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 2,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 3,
      subjectRef: "o",
    });
    const base = { meter: "api", period: "p", subjectRef: "o" };
    const whole = await t.query(api.queries.verify, base);
    expect(
      await t.query(api.queries.verify, { ...base, previous: whole }),
    ).toEqual(whole);
    expect(whole).toMatchObject({
      consistent: true,
      recomputedValue: 5,
      recordsRemaining: 2,
    });
  });

  test("listUsagePage and listSubjectUsagePage page through every rollup", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "gb",
    });
    for (const period of ["2026-05", "2026-06", "2026-07"]) {
      await t.mutation(api.mutations.record, {
        meter: "api",
        period,
        quantity: 1,
        subjectRef: "o",
      });
      await t.mutation(api.mutations.record, {
        meter: "gb",
        period,
        quantity: 2,
        subjectRef: "o",
      });
    }
    const first = await t.query(api.queries.listUsagePage, {
      meter: "api",
      paginationOpts: { cursor: null, numItems: 2 },
      subjectRef: "o",
    });
    expect(first.page.map((row) => row.period)).toEqual(["2026-05", "2026-06"]);
    expect(first.isDone).toBe(false);
    const second = await t.query(api.queries.listUsagePage, {
      meter: "api",
      paginationOpts: { cursor: first.continueCursor, numItems: 2 },
      subjectRef: "o",
    });
    expect(second.page).toEqual([
      { closed: false, count: 1, period: "2026-07", value: 1 },
    ]);
    expect(second.isDone).toBe(true);
    const all = await t.query(api.queries.listSubjectUsage, {
      subjectRef: "o",
    });
    const paged = await t.query(api.queries.listSubjectUsagePage, {
      paginationOpts: { cursor: null, numItems: 10 },
      subjectRef: "o",
    });
    expect(paged.page).toEqual(all);
    expect(paged.isDone).toBe(true);
  });

  test("listSubjectUsage with a period returns only that period's rollups", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "gb",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-05",
      quantity: 1,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-06",
      quantity: 2,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "2026-06",
      quantity: 9,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "2026-06",
      quantity: 4,
      subjectRef: "x",
    });
    const rows = await t.query(api.queries.listSubjectUsage, {
      period: "2026-06",
      subjectRef: "o",
    });
    expect(rows.map(({ meter, value }) => ({ meter, value }))).toEqual([
      { meter: "api", value: 2 },
      { meter: "gb", value: 9 },
    ]);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        period: "2026-01",
        subjectRef: "o",
      }),
    ).toEqual([]);
  });
});

describe("metering — reset (batched)", () => {
  test("reset clears a period's records + rollup in self-rescheduling batches", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    const event = { meter: "api", period: "p", quantity: 1, subjectRef: "o" };
    for (const args of Array.from({ length: 5 }, () => event)) {
      await t.mutation(api.mutations.record, args);
    }
    const firstPass = await t.mutation(api.mutations.reset, {
      batch: 2,
      meter: "api",
      period: "p",
      subjectRef: "o",
    });
    expect(firstPass).toBe(2);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toBeNull();
  });

  test.each([0, -1, 1.5, 501, Number.NaN])(
    "reset rejects invalid batch %s",
    async (batch) => {
      const t = setup();
      await expect(
        t.mutation(api.mutations.reset, {
          batch,
          meter: "api",
          period: "p",
          subjectRef: "o",
        }),
      ).rejects.toThrow(/INVALID_BATCH|integer between/);
    },
  );

  test("reset on a period with no usage returns 0", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    expect(
      await t.mutation(api.mutations.reset, {
        batch: 200,
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toBe(0);
  });
});

describe("metering — eraseSubject (GDPR)", () => {
  test("erases a subject across every meter + period", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "gb",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p1",
      quantity: 1,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "p1",
      quantity: 9,
      subjectRef: "o",
    });
    const firstPass = await t.mutation(api.mutations.eraseSubject, {
      batch: 1,
      subjectRef: "o",
    });
    expect(firstPass).toBeGreaterThan(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.query(api.queries.listSubjectUsage, { subjectRef: "o" }),
    ).toEqual([]);
  });

  test("eraseSubject rejects an invalid batch", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.eraseSubject, { batch: 0, subjectRef: "o" }),
    ).rejects.toThrow(/INVALID_BATCH|integer between/);
  });

  test("erasing an unknown subject removes nothing (0)", async () => {
    const t = setup();
    expect(
      await t.mutation(api.mutations.eraseSubject, {
        batch: 200,
        subjectRef: "ghost",
      }),
    ).toBe(0);
  });
});

describe("metering — pruneRecords / pruneSeen (bounded, self-rescheduling)", () => {
  test("prune with the default batch on an empty table returns 0", async () => {
    const t = setup();
    expect(
      await t.mutation(api.mutations.pruneRecordsDefaults, { before: 9999 }),
    ).toBe(0);
  });

  test("prune operations reject unsafe batches and non-finite cutoffs", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.pruneRecords, { batch: 0, before: 1 }),
    ).rejects.toThrow(/INVALID_BATCH|integer between/);
    await expect(
      t.mutation(api.mutations.pruneSeen, { batch: 501, before: 1 }),
    ).rejects.toThrow(/INVALID_BATCH|integer between/);
    await expect(
      t.mutation(api.mutations.pruneRecords, { batch: 1, before: Number.NaN }),
    ).rejects.toThrow(/INVALID_BEFORE|finite/);
    await expect(
      t.mutation(api.mutations.pruneSeen, {
        batch: 1,
        before: Number.POSITIVE_INFINITY,
      }),
    ).rejects.toThrow(/INVALID_BEFORE|finite/);
  });

  test("pruneRecords self-reschedules on a full batch and clears the tail", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    const event = { meter: "api", period: "p", quantity: 1, subjectRef: "o" };
    for (const args of Array.from({ length: 3 }, () => event)) {
      await t.mutation(api.mutations.record, args);
    }
    vi.setSystemTime(1000);
    expect(
      await t.mutation(api.mutations.pruneRecords, { batch: 2, before: 1000 }),
    ).toBe(2);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t
        .query(api.queries.verify, {
          meter: "api",
          period: "p",
          subjectRef: "o",
        })
        .then((value) => value.recordsRemaining),
    ).toBe(0);
  });

  test("pruneSeen self-reschedules on a full batch and clears the tail", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
    });
    for (const k of ["k1", "k2", "k3"]) {
      await t.mutation(api.mutations.record, {
        idempotencyKey: k,
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      });
    }
    vi.setSystemTime(1000);
    expect(
      await t.mutation(api.mutations.pruneSeen, { batch: 2, before: 1000 }),
    ).toBe(2);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // all keys pruned → "k1" counts again
    expect(
      await t.mutation(api.mutations.record, {
        idempotencyKey: "k1",
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef: "o",
      }),
    ).toMatchObject({ recorded: true });
  });
});

describe("metering — scoped client (defaultScope + defaultPeriod)", () => {
  test("scoped client meters + records + reads in its default scope/period", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeterScoped, { key: "seats" });
    expect(await t.query(api.queries.getMeter, { key: "seats" })).toBeNull();
    expect(
      await t
        .query(api.queries.getMeterScoped, { key: "seats" })
        .then((value) => value?.scope),
    ).toBe("tenant");
    expect(
      await t
        .query(api.queries.listMetersScoped, {})
        .then((value) => value.map((m) => m.key)),
    ).toEqual(["seats"]);
    await t.mutation(api.mutations.recordScoped, {
      meter: "seats",
      quantity: 3,
      subjectRef: "o",
    });
    expect(
      await t.query(api.queries.usageScoped, {
        meter: "seats",
        subjectRef: "o",
      }),
    ).toMatchObject({
      count: 1,
      value: 3,
    });
    expect(
      await t.query(api.queries.listUsageScoped, {
        meter: "seats",
        subjectRef: "o",
      }),
    ).toHaveLength(1);
    expect(
      await t.query(api.queries.listSubjectUsageScoped, { subjectRef: "o" }),
    ).toHaveLength(1);
    expect(
      await t
        .query(api.queries.verifyScoped, {
          meter: "seats",
          subjectRef: "o",
        })
        .then((value) => value.consistent),
    ).toBe(true);
    expect(
      await t.mutation(api.mutations.recordWithLimitScoped, {
        limit: 100,
        meter: "seats",
        quantity: 1,
        subjectRef: "o",
      }),
    ).toMatchObject({ recorded: true });
    expect(
      await t.mutation(api.mutations.adjustScoped, {
        delta: -1,
        meter: "seats",
        subjectRef: "o",
      }),
    ).toMatchObject({ recorded: true });
    expect(
      await t.mutation(api.mutations.closePeriodScoped, {
        meter: "seats",
        subjectRef: "o",
      }),
    ).toBe(true);
    // reset removes the period's records (returns the count this pass), then drains
    expect(
      await t.mutation(api.mutations.resetScoped, {
        meter: "seats",
        subjectRef: "o",
      }),
    ).toBeGreaterThan(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // nothing left for the subject → erase removes 0
    expect(
      await t.mutation(api.mutations.eraseSubjectScoped, { subjectRef: "o" }),
    ).toBe(0);
  });
});

describe("metering — host-side billing (boundary)", () => {
  test("the host turns a period's usage into a bill at its own rate", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "api",
      unit: "requests",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-06",
      quantity: 1000,
      subjectRef: "o",
    });
    const amount = await t.mutation(api.mutations.billFromUsage, {
      meter: "api",
      period: "2026-06",
      rate: 0.002,
      subjectRef: "o",
    });
    expect(amount).toBe(2);
    expect(
      await t.query(api.queries.invoiceTotal, {
        period: "2026-06",
        subjectRef: "o",
      }),
    ).toBe(2);
    expect(
      await t.mutation(api.mutations.billFromUsage, {
        meter: "api",
        period: "2026-06",
        rate: 0.002,
        subjectRef: "no_usage",
      }),
    ).toBeNull();
  });
});

describe("metering — counter correctness hardening", () => {
  test("a sum that would overflow to Infinity is rejected and leaves the rollup intact", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    const big = Number.MAX_VALUE;
    await t.mutation(api.mutations.record, {
      meter: "m",
      period: "p",
      quantity: big,
      subjectRef: "s",
    });
    await expect(
      t.mutation(api.mutations.record, {
        meter: "m",
        period: "p",
        quantity: big,
        subjectRef: "s",
      }),
    ).rejects.toThrow(/QUANTITY_OVERFLOW/);
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: big,
        meter: "m",
        period: "p",
        subjectRef: "s",
      }),
    ).rejects.toThrow(/QUANTITY_OVERFLOW/);
    // recordWithLimit cannot be pushed to Infinity either: it reports limit_exceeded.
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        limit: big,
        meter: "m",
        period: "p",
        quantity: big,
        subjectRef: "s",
      }),
    ).toMatchObject({ reason: "limit_exceeded", recorded: false });
    expect(
      await t.query(api.queries.usage, {
        meter: "m",
        period: "p",
        subjectRef: "s",
      }),
    ).toEqual({
      closed: false,
      count: 1,
      value: big,
    });
  });

  test("NaN, Infinity and negative amounts never reach the rollup", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    for (const quantity of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
    ]) {
      await expect(
        t.mutation(api.mutations.record, {
          meter: "m",
          period: "p",
          quantity,
          subjectRef: "s",
        }),
      ).rejects.toThrow(/INVALID_QUANTITY/);
    }
    for (const delta of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      await expect(
        t.mutation(api.mutations.adjust, {
          delta,
          meter: "m",
          period: "p",
          subjectRef: "s",
        }),
      ).rejects.toThrow(/INVALID_QUANTITY/);
    }
    expect(
      await t.query(api.queries.usage, {
        meter: "m",
        period: "p",
        subjectRef: "s",
      }),
    ).toBeNull();
  });

  test("empty identifiers are rejected on writes", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.defineMeter, { aggregation: "sum", key: "" }),
    ).rejects.toThrow(/INVALID_ARGUMENT/);
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    const base = { meter: "m", period: "p", subjectRef: "s" };
    for (const bad of [
      { subjectRef: "" },
      { period: "" },
      { meter: "" },
      { idempotencyKey: "" },
    ]) {
      await expect(
        t.mutation(api.mutations.record, { ...base, quantity: 1, ...bad }),
      ).rejects.toThrow(/INVALID_ARGUMENT/);
      await expect(
        t.mutation(api.mutations.recordWithLimit, {
          ...base,
          limit: 5,
          quantity: 1,
          ...bad,
        }),
      ).rejects.toThrow(/INVALID_ARGUMENT/);
      await expect(
        t.mutation(api.mutations.adjust, { ...base, delta: 1, ...bad }),
      ).rejects.toThrow(/INVALID_ARGUMENT/);
    }
  });

  test("concurrent writes keep value and count exact; duplicate keys count once", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    await Promise.all([
      ...Array.from({ length: 20 }, () =>
        t.mutation(api.mutations.record, {
          meter: "m",
          period: "p",
          quantity: 2,
          subjectRef: "s",
        }),
      ),
      ...Array.from({ length: 5 }, () =>
        t.mutation(api.mutations.record, {
          idempotencyKey: "same",
          meter: "m",
          period: "p",
          quantity: 100,
          subjectRef: "s",
        }),
      ),
    ]);
    expect(
      await t.query(api.queries.usage, {
        meter: "m",
        period: "p",
        subjectRef: "s",
      }),
    ).toEqual({
      closed: false,
      count: 21,
      value: 140,
    });
    expect(
      await t.query(api.queries.verify, {
        meter: "m",
        period: "p",
        subjectRef: "s",
      }),
    ).toMatchObject({
      consistent: true,
      recordsRemaining: 21,
    });
  });

  test("concurrent recordWithLimit never overshoots the limit", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        t.mutation(api.mutations.recordWithLimit, {
          limit: 10,
          meter: "m",
          period: "p",
          quantity: 3,
          subjectRef: "s",
        }),
      ),
    );
    expect(results.filter((r) => r.recorded)).toHaveLength(3);
    expect(
      await t.query(api.queries.usage, {
        meter: "m",
        period: "p",
        subjectRef: "s",
      }),
    ).toMatchObject({
      count: 3,
      value: 9,
    });
  });

  test("periods are independent buckets and closing one leaves the next open", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
    });
    const a = { meter: "m", subjectRef: "s" };
    await t.mutation(api.mutations.record, {
      ...a,
      period: "2026-06",
      quantity: 5,
    });
    await t.mutation(api.mutations.closePeriod, { ...a, period: "2026-06" });
    await t.mutation(api.mutations.record, {
      ...a,
      period: "2026-07",
      quantity: 7,
    });
    await expect(
      t.mutation(api.mutations.record, {
        ...a,
        period: "2026-06",
        quantity: 1,
      }),
    ).rejects.toThrow(/PERIOD_CLOSED/);
    expect(await t.query(api.queries.listUsage, a)).toEqual([
      { closed: true, count: 1, period: "2026-06", value: 5 },
      { closed: false, count: 1, period: "2026-07", value: 7 },
    ]);
  });
});

describe("metering — documented limits and orderings", () => {
  test("idempotency keys are scoped to (scope, meter): another subject or period dedups, another meter or scope records", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    await t.mutation(api.mutations.defineMeter, { key: "gb" });
    await t.mutation(api.mutations.defineMeter, { key: "api", scope: "t2" });
    const keyed = {
      idempotencyKey: "k",
      meter: "api",
      period: "p",
      quantity: 1,
      subjectRef: "o",
    };
    expect(await t.mutation(api.mutations.record, keyed)).toMatchObject({
      recorded: true,
    });
    expect(
      await t.mutation(api.mutations.record, { ...keyed, subjectRef: "o2" }),
    ).toEqual({
      reason: "duplicate",
      recorded: false,
    });
    expect(
      await t.mutation(api.mutations.record, { ...keyed, period: "p2" }),
    ).toEqual({
      reason: "duplicate",
      recorded: false,
    });
    expect(
      await t.mutation(api.mutations.record, { ...keyed, meter: "gb" }),
    ).toMatchObject({
      recorded: true,
    });
    expect(
      await t.mutation(api.mutations.record, { ...keyed, scope: "t2" }),
    ).toMatchObject({
      recorded: true,
    });
  });

  test("keys survive reset and eraseSubject, so a replay stays a duplicate", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    const keyed = {
      idempotencyKey: "k",
      meter: "api",
      period: "p",
      quantity: 1,
      subjectRef: "o",
    };
    await t.mutation(api.mutations.record, keyed);
    await t.mutation(api.mutations.reset, {
      meter: "api",
      period: "p",
      subjectRef: "o",
    });
    expect(await t.mutation(api.mutations.record, keyed)).toEqual({
      reason: "duplicate",
      recorded: false,
    });
    await t.mutation(api.mutations.record, { ...keyed, idempotencyKey: "k2" });
    await t.mutation(api.mutations.eraseSubject, { subjectRef: "o" });
    expect(
      await t.mutation(api.mutations.record, {
        ...keyed,
        idempotencyKey: "k2",
      }),
    ).toEqual({
      reason: "duplicate",
      recorded: false,
    });
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toBeNull();
  });

  test("a retried key after closePeriod returns duplicate; a new key throws PERIOD_CLOSED", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    const keyed = {
      idempotencyKey: "k",
      meter: "api",
      period: "p",
      quantity: 1,
      subjectRef: "o",
    };
    const duplicate = { reason: "duplicate", recorded: false };
    await t.mutation(api.mutations.record, keyed);
    await t.mutation(api.mutations.closePeriod, {
      meter: "api",
      period: "p",
      subjectRef: "o",
    });
    expect(await t.mutation(api.mutations.record, keyed)).toEqual(duplicate);
    expect(
      await t.mutation(api.mutations.recordWithLimit, { ...keyed, limit: 100 }),
    ).toEqual(duplicate);
    expect(
      await t.mutation(api.mutations.adjust, {
        delta: 1,
        idempotencyKey: "k",
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toEqual(duplicate);
    const fresh = { ...keyed, idempotencyKey: "k2" };
    await expect(t.mutation(api.mutations.record, fresh)).rejects.toThrow(
      /PERIOD_CLOSED/,
    );
    await expect(
      t.mutation(api.mutations.recordWithLimit, { ...fresh, limit: 100 }),
    ).rejects.toThrow(/PERIOD_CLOSED/);
    await expect(
      t.mutation(api.mutations.adjust, {
        delta: 1,
        idempotencyKey: "k2",
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).rejects.toThrow(/PERIOD_CLOSED/);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "o",
      }),
    ).toMatchObject({
      count: 1,
      value: 1,
    });
  });

  test("limit_exceeded stores no key, so a retry under a higher limit records", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    const keyed = {
      idempotencyKey: "k",
      meter: "api",
      period: "p",
      quantity: 5,
      subjectRef: "o",
    };
    expect(
      await t.mutation(api.mutations.recordWithLimit, { ...keyed, limit: 4 }),
    ).toEqual({
      limit: 4,
      reason: "limit_exceeded",
      recorded: false,
      value: 0,
    });
    expect(
      await t.mutation(api.mutations.recordWithLimit, { ...keyed, limit: 10 }),
    ).toEqual({
      count: 1,
      recorded: true,
      value: 5,
    });
  });

  test("recordWithLimit projects the new peak for max and the new value for last", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "max",
      key: "peak",
    });
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "last",
      key: "gauge",
    });
    const peak = { limit: 10, meter: "peak", period: "p", subjectRef: "o" };
    await t.mutation(api.mutations.recordWithLimit, { ...peak, quantity: 8 });
    // max(8, 5) = 8 <= 10 → recorded, the peak stays 8
    expect(
      await t.mutation(api.mutations.recordWithLimit, { ...peak, quantity: 5 }),
    ).toEqual({
      count: 2,
      recorded: true,
      value: 8,
    });
    // max(8, 12) = 12 > 10 → refused
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        ...peak,
        quantity: 12,
      }),
    ).toEqual({
      limit: 10,
      reason: "limit_exceeded",
      recorded: false,
      value: 8,
    });
    const gauge = { limit: 5, meter: "gauge", period: "p", subjectRef: "o" };
    await t.mutation(api.mutations.record, {
      meter: "gauge",
      period: "p",
      quantity: 8,
      subjectRef: "o",
    });
    // last: the projection is the new value 3, not 8 or 8 + 3
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        ...gauge,
        quantity: 3,
      }),
    ).toEqual({
      count: 2,
      recorded: true,
      value: 3,
    });
    expect(
      await t.mutation(api.mutations.recordWithLimit, {
        ...gauge,
        quantity: 6,
      }),
    ).toEqual({
      limit: 5,
      reason: "limit_exceeded",
      recorded: false,
      value: 3,
    });
  });

  test("reset and eraseSubject delete closed periods", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    for (const subjectRef of ["a", "b"]) {
      await t.mutation(api.mutations.record, {
        meter: "api",
        period: "p",
        quantity: 1,
        subjectRef,
      });
      await t.mutation(api.mutations.closePeriod, {
        meter: "api",
        period: "p",
        subjectRef,
      });
    }
    expect(
      await t.mutation(api.mutations.reset, {
        meter: "api",
        period: "p",
        subjectRef: "a",
      }),
    ).toBe(1);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        subjectRef: "a",
      }),
    ).toBeNull();
    expect(
      await t.mutation(api.mutations.eraseSubject, { subjectRef: "b" }),
    ).toBe(2);
    expect(
      await t.query(api.queries.listSubjectUsage, { subjectRef: "b" }),
    ).toEqual([]);
  });

  test("eraseSubject stays in its scope; pruneRecords and pruneSeen span every scope", async () => {
    const t = setup();
    for (const scope of ["a", "b"]) {
      await t.mutation(api.mutations.defineMeter, { key: "api", scope });
      await t.mutation(api.mutations.record, {
        idempotencyKey: "k",
        meter: "api",
        period: "p",
        quantity: 1,
        scope,
        subjectRef: "o",
      });
    }
    expect(
      await t.mutation(api.mutations.eraseSubject, {
        scope: "a",
        subjectRef: "o",
      }),
    ).toBe(2);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        scope: "a",
        subjectRef: "o",
      }),
    ).toEqual([]);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        scope: "b",
        subjectRef: "o",
      }),
    ).toHaveLength(1);

    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "p",
      quantity: 1,
      scope: "a",
      subjectRef: "o",
    });
    vi.setSystemTime(1000);
    expect(await t.mutation(api.mutations.pruneRecords, { before: 1000 })).toBe(
      2,
    );
    for (const scope of ["a", "b"]) {
      expect(
        await t
          .query(api.queries.verify, {
            meter: "api",
            period: "p",
            scope,
            subjectRef: "o",
          })
          .then((value) => value.recordsRemaining),
      ).toBe(0);
    }
    expect(await t.mutation(api.mutations.pruneSeen, { before: 1000 })).toBe(2);
    for (const scope of ["a", "b"]) {
      expect(
        await t.mutation(api.mutations.record, {
          idempotencyKey: "k",
          meter: "api",
          period: "p",
          quantity: 1,
          scope,
          subjectRef: "o",
        }),
      ).toMatchObject({ recorded: true });
    }
  });

  test("listUsage sorts by period string; unknown meters read as null or []", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, { key: "api" });
    for (const period of ["2026-07", "2026-05", "2026-06"]) {
      await t.mutation(api.mutations.record, {
        meter: "api",
        period,
        quantity: 1,
        subjectRef: "o",
      });
    }
    expect(
      await t
        .query(api.queries.listUsage, { meter: "api", subjectRef: "o" })
        .then((value) => value.map((e) => e.period)),
    ).toEqual(["2026-05", "2026-06", "2026-07"]);
    expect(
      await t.query(api.queries.listUsage, { meter: "ghost", subjectRef: "o" }),
    ).toEqual([]);
    expect(
      await t.query(api.queries.usage, {
        meter: "ghost",
        period: "p",
        subjectRef: "o",
      }),
    ).toBeNull();
    expect(await t.query(api.queries.getMeter, { key: "ghost" })).toBeNull();
  });

  test("listSubjectUsage returns rollups in creation order, and listMeters meters in definition order", async () => {
    const t = setup();
    for (const key of ["gb", "api"]) {
      await t.mutation(api.mutations.defineMeter, { key });
    }
    // re-defining keeps a meter's place
    await t.mutation(api.mutations.defineMeter, { key: "gb", unit: "GB" });
    expect(
      await t
        .query(api.queries.listMeters, {})
        .then((value) => value.map((m) => m.key)),
    ).toEqual(["gb", "api"]);

    const lines = async () =>
      await t
        .query(api.queries.listSubjectUsage, { subjectRef: "o" })
        .then((value) => value.map((e) => `${e.meter}/${e.period}`));
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "2026-07",
      quantity: 1,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-06",
      quantity: 1,
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "api",
      period: "2026-05",
      quantity: 1,
      subjectRef: "o",
    });
    // a later write to an existing rollup keeps its place
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "2026-07",
      quantity: 1,
      subjectRef: "o",
    });
    expect(await lines()).toEqual(["gb/2026-07", "api/2026-06", "api/2026-05"]);
    // a period cleared by reset and recorded again is a new rollup, so it moves to the end
    await t.mutation(api.mutations.reset, {
      meter: "gb",
      period: "2026-07",
      subjectRef: "o",
    });
    await t.mutation(api.mutations.record, {
      meter: "gb",
      period: "2026-07",
      quantity: 1,
      subjectRef: "o",
    });
    expect(await lines()).toEqual(["api/2026-06", "api/2026-05", "gb/2026-07"]);
  });

  test("an empty defaultScope or defaultPeriod makes writes throw INVALID_ARGUMENT", async () => {
    const t = setup();
    const noScope = new Metering(components.metering, { defaultScope: "" });
    const noPeriod = new Metering(components.metering, { defaultPeriod: "" });
    const longPeriod = new Metering(components.metering, {
      defaultPeriod: "x".repeat(257),
    });
    await expect(
      t.run((ctx) => noScope.defineMeter(ctx, "api")),
    ).rejects.toThrow(/INVALID_ARGUMENT.*scope must not be an empty string/);
    await t.run((ctx) => noPeriod.defineMeter(ctx, "api"));
    await expect(
      t.run((ctx) => noPeriod.record(ctx, "api", "o", 1)),
    ).rejects.toThrow(/INVALID_ARGUMENT.*period must not be an empty string/);
    await expect(
      t.run((ctx) => longPeriod.record(ctx, "api", "o", 1)),
    ).rejects.toThrow(
      /INVALID_ARGUMENT.*period must be at most 256 characters/,
    );
  });
});
