/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  return convexTest({ modules, schema, transactionLimits: true });
}

type T = ReturnType<typeof setup>;

type Limits = { databaseQueries?: number; documentsWritten?: number };

async function closeLimited(t: T, limits: Limits): Promise<boolean> {
  return t.run(async (ctx) =>
    ctx.runMutation(
      api.mutations.closePeriod,
      { meter: "api", period: "p", scope: "s", subjectRef: "o" },
      { transactionLimits: limits },
    ),
  );
}

async function scheduledCount(t: T): Promise<number> {
  return t.run(async (ctx) =>
    ctx.db.system
      .query("_scheduled_functions")
      .collect()
      .then((rows) => rows.length),
  );
}

async function seed(
  t: T,
  records: number,
  {
    meter = "api",
    subjectRef = "o",
  }: { meter?: string; subjectRef?: string } = {},
): Promise<void> {
  await t.mutation(api.mutations.defineMeter, {
    aggregation: "sum",
    key: meter,
    scope: "s",
    unit: "",
  });
  const event = { meter, period: "p", quantity: 1, scope: "s", subjectRef };
  // One at a time, in order, like a host recording events.
  for (const args of Array.from({ length: records }, () => event)) {
    await t.mutation(api.mutations.record, args);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reset / eraseSubject schedule no trailing empty pass", () => {
  test("reset with fewer records than the batch drains in one call", async () => {
    const t = setup();
    await seed(t, 3);
    const removed = await t.mutation(api.mutations.reset, {
      batch: 10,
      meter: "api",
      period: "p",
      scope: "s",
      subjectRef: "o",
    });
    expect(removed).toBe(3);
    expect(await scheduledCount(t)).toBe(0);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        scope: "s",
        subjectRef: "o",
      }),
    ).toBeNull();
  });

  test("reset with a full batch schedules exactly one follow-up", async () => {
    const t = setup();
    await seed(t, 2);
    expect(
      await t.mutation(api.mutations.reset, {
        batch: 2,
        meter: "api",
        period: "p",
        scope: "s",
        subjectRef: "o",
      }),
    ).toBe(2);
    expect(await scheduledCount(t)).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await scheduledCount(t)).toBe(1);
    expect(
      await t.query(api.queries.usage, {
        meter: "api",
        period: "p",
        scope: "s",
        subjectRef: "o",
      }),
    ).toBeNull();
  });

  test("eraseSubject under the batch drains in one call", async () => {
    const t = setup();
    await seed(t, 2);
    await seed(t, 1, { meter: "gb" });
    expect(
      await t.mutation(api.mutations.eraseSubject, {
        batch: 10,
        scope: "s",
        subjectRef: "o",
      }),
    ).toBe(5);
    expect(await scheduledCount(t)).toBe(0);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        scope: "s",
        subjectRef: "o",
      }),
    ).toEqual([]);
  });

  test("eraseSubject reschedules when the rollup page alone is full", async () => {
    const t = setup();
    await seed(t, 1);
    await t.mutation(api.mutations.reset, {
      batch: 1,
      meter: "api",
      period: "p",
      scope: "s",
      subjectRef: "o",
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await seed(t, 1, { meter: "gb" });
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("records").collect();
      for (const row of rows) {
        await ctx.db.delete("records", row._id);
      }
    });
    const before = await scheduledCount(t);
    expect(
      await t.mutation(api.mutations.eraseSubject, {
        batch: 1,
        scope: "s",
        subjectRef: "o",
      }),
    ).toBe(1);
    expect(await scheduledCount(t)).toBe(before + 1);
  });
});

describe("closePeriod is idempotent", () => {
  test("a second close writes nothing and keeps the original freeze time", async () => {
    const t = setup();
    await seed(t, 1);
    vi.setSystemTime(1000);
    expect(await closeLimited(t, {})).toBe(true);
    vi.setSystemTime(5000);
    expect(await closeLimited(t, { documentsWritten: 0 })).toBe(true);
    const closedAt = await t.run(async (ctx) =>
      ctx.db
        .query("rollups")
        .first()
        .then((row) => row?.closedAt),
    );
    expect(closedAt).toBe(1000);
  });
});

describe("defineMeter skips unchanged writes", () => {
  test("an identical re-define writes nothing; a unit change still patches", async () => {
    const t = setup();
    const definition = {
      aggregation: "sum" as const,
      key: "m",
      scope: "s",
      unit: "req",
    };
    await t.mutation(api.mutations.defineMeter, definition);
    const noWrites = { transactionLimits: { documentsWritten: 0 } };
    expect(
      await t.run(async (ctx) =>
        ctx.runMutation(api.mutations.defineMeter, definition, noWrites),
      ),
    ).toEqual({
      created: false,
    });
    await expect(
      t.run(async (ctx) =>
        ctx.runMutation(
          api.mutations.defineMeter,
          { ...definition, unit: "calls" },
          noWrites,
        ),
      ),
    ).rejects.toThrow();
    await t.mutation(api.mutations.defineMeter, {
      ...definition,
      unit: "calls",
    });
    expect(
      await t.query(api.queries.getMeter, { key: "m", scope: "s" }),
    ).toMatchObject({ unit: "calls" });
  });

  test("listMeters keeps creation order", async () => {
    const t = setup();
    for (const key of ["b", "a", "c"]) {
      await t.mutation(api.mutations.defineMeter, {
        aggregation: "sum",
        key,
        scope: "s",
        unit: "",
      });
    }
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "z",
      scope: "other",
      unit: "",
    });
    const meters = await t.query(api.queries.listMeters, { scope: "s" });
    expect(meters.map((m) => m.key)).toEqual(["b", "a", "c"]);
  });
});

describe("recordWithLimit with an idempotency key", () => {
  test("queries the seen ledger once per accepted keyed event and dedups the retry", async () => {
    const t = setup();
    await seed(t, 0);
    const args = {
      idempotencyKey: "k",
      limit: 10,
      meter: "api",
      period: "p",
      quantity: 2,
      scope: "s",
      subjectRef: "o",
    };
    const threeQueries = { transactionLimits: { databaseQueries: 3 } };
    expect(
      await t.run(async (ctx) =>
        ctx.runMutation(api.mutations.recordWithLimit, args, threeQueries),
      ),
    ).toEqual({
      count: 1,
      recorded: true,
      value: 2,
    });
    expect(await t.mutation(api.mutations.recordWithLimit, args)).toEqual({
      reason: "duplicate",
      recorded: false,
    });
    expect(
      await t.run(async (ctx) =>
        ctx.db
          .query("seen")
          .collect()
          .then((rows) => rows.length),
      ),
    ).toBe(1);
  });
});

describe("records keep the audit fields", () => {
  test("record, recordWithLimit and adjust store actorRef and idempotencyKey; unset ones stay absent", async () => {
    const t = setup();
    await seed(t, 0);
    const base = { meter: "api", period: "p", scope: "s", subjectRef: "o" };
    await t.mutation(api.mutations.record, {
      ...base,
      actorRef: "a-record",
      idempotencyKey: "k-record",
      quantity: 1,
    });
    await t.mutation(api.mutations.recordWithLimit, {
      ...base,
      actorRef: "a-limit",
      idempotencyKey: "k-limit",
      limit: 10,
      quantity: 1,
    });
    await t.mutation(api.mutations.adjust, {
      ...base,
      actorRef: "a-adjust",
      delta: 1,
      idempotencyKey: "k-adjust",
    });
    await t.mutation(api.mutations.record, { ...base, quantity: 1 });
    const rows = await t.run(async (ctx) => ctx.db.query("records").collect());
    expect(
      rows.map((r) => ({
        actorRef: r.actorRef,
        idempotencyKey: r.idempotencyKey,
      })),
    ).toEqual([
      { actorRef: "a-record", idempotencyKey: "k-record" },
      { actorRef: "a-limit", idempotencyKey: "k-limit" },
      { actorRef: "a-adjust", idempotencyKey: "k-adjust" },
      { actorRef: undefined, idempotencyKey: undefined },
    ]);
    expect(rows.map((r) => "actorRef" in r || "idempotencyKey" in r)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});
