/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  return convexTest(schema, modules);
}

type T = ReturnType<typeof setup>;

const MAX = 256;
const atMax = "x".repeat(MAX);
const overMax = "x".repeat(MAX + 1);

/** The thrown `ConvexError` for an over-long `field` (any field when omitted). */
function rejected(field = "\\w+"): RegExp {
  return new RegExp(
    `INVALID_ARGUMENT.*"${field} must be at most ${String(MAX)} characters`,
  );
}

async function snapshot(t: T) {
  return t.run(async (ctx) => ({
    meters: await ctx.db.query("meters").collect(),
    records: await ctx.db.query("records").collect(),
    rollups: await ctx.db.query("rollups").collect(),
    seen: await ctx.db.query("seen").collect(),
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

const meterFields = ["scope", "key", "unit"] as const;
const usageFields = [
  "scope",
  "meter",
  "subjectRef",
  "period",
  "idempotencyKey",
  "actorRef",
] as const;
const usageCalls = ["record", "recordWithLimit", "adjust"] as const;
type UsageField = (typeof usageFields)[number];
type UsageCall = (typeof usageCalls)[number];

function defineArgs(field: (typeof meterFields)[number], value: string) {
  const defaults = {
    aggregation: "sum" as const,
    key: "m",
    scope: "s",
    unit: "",
  };
  return { ...defaults, [field]: value };
}

/** Call a usage write with `field` set to `value`, defining the meter it names first. */
async function callUsage(
  t: T,
  fn: UsageCall,
  { field, value }: { field: UsageField; value: string },
) {
  const defaults = { meter: "m", period: "p", scope: "s", subjectRef: "o" };
  const args = { ...defaults, [field]: value };
  if (value.length <= MAX) {
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: args.meter,
      scope: args.scope,
      unit: "",
    });
  }
  if (fn === "record") {
    return t.mutation(api.mutations.record, { ...args, quantity: 1 });
  }
  if (fn === "recordWithLimit") {
    return t.mutation(api.mutations.recordWithLimit, {
      ...args,
      limit: 10,
      quantity: 1,
    });
  }
  return t.mutation(api.mutations.adjust, { ...args, delta: 1 });
}

describe("string arguments are capped at 256 UTF-16 code units", () => {
  test.each(meterFields)(
    "defineMeter accepts a 256-character %s",
    async (field) => {
      const t = setup();
      expect(
        await t.mutation(api.mutations.defineMeter, defineArgs(field, atMax)),
      ).toEqual({
        created: true,
      });
      const {
        meters: [meter],
      } = await snapshot(t);
      expect(meter?.[field]).toBe(atMax);
    },
  );

  test.each(meterFields)(
    "defineMeter rejects a 257-character %s and writes nothing",
    async (field) => {
      const t = setup();
      await expect(
        t.mutation(api.mutations.defineMeter, defineArgs(field, overMax)),
      ).rejects.toThrow(rejected(field));
      // With scope and key both too long, the scope error is the one reported.
      await expect(
        t.mutation(api.mutations.defineMeter, {
          ...defineArgs("scope", overMax),
          key: overMax,
        }),
      ).rejects.toThrow(rejected("scope"));
      const { meters } = await snapshot(t);
      expect(meters).toEqual([]);
    },
  );

  const cases = usageCalls.flatMap((fn) =>
    usageFields.map((field) => [fn, field] as const),
  );

  test.each(cases)("%s accepts a 256-character %s", async (fn, field) => {
    const t = setup();
    expect(await callUsage(t, fn, { field, value: atMax })).toMatchObject({
      count: 1,
      recorded: true,
    });
    const {
      records: [row],
    } = await snapshot(t);
    const stored = field === "meter" ? row?.meterKey : row?.[field];
    expect(stored).toBe(atMax);
  });

  test.each(cases)(
    "%s rejects a 257-character %s and writes nothing",
    async (fn, field) => {
      const t = setup();
      await t.mutation(api.mutations.defineMeter, {
        aggregation: "sum",
        key: "m",
        scope: "s",
        unit: "",
      });
      const before = await snapshot(t);
      await expect(callUsage(t, fn, { field, value: overMax })).rejects.toThrow(
        rejected(field),
      );
      expect(await snapshot(t)).toEqual(before);
    },
  );

  test("length counts UTF-16 code units: a 2-unit emoji counts as 2, a 2-byte character as 1", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
      scope: "s",
      unit: "",
    });
    const base = { meter: "m", period: "p", quantity: 1, scope: "s" };
    const emoji = "\u{1F600}"; // 2 UTF-16 code units, 1 code point, 4 UTF-8 bytes
    const accented = "é"; // 1 UTF-16 code unit, 2 UTF-8 bytes
    expect(emoji.length).toBe(2);

    // 128 emoji = 256 code units (512 UTF-8 bytes): accepted, so the cap is not in bytes.
    expect(
      await t.mutation(api.mutations.record, {
        ...base,
        subjectRef: emoji.repeat(128),
      }),
    ).toMatchObject({ recorded: true });
    // 128 emoji + 1 letter = 257 code units but only 129 code points: rejected, so the cap is
    // not in code points.
    await expect(
      t.mutation(api.mutations.record, {
        ...base,
        subjectRef: `${emoji.repeat(128)}x`,
      }),
    ).rejects.toThrow(rejected("subjectRef"));
    // 256 two-byte characters = 256 code units (512 UTF-8 bytes): accepted; one more is rejected.
    expect(
      await t.mutation(api.mutations.record, {
        ...base,
        subjectRef: accented.repeat(256),
      }),
    ).toMatchObject({ recorded: true });
    await expect(
      t.mutation(api.mutations.record, {
        ...base,
        subjectRef: accented.repeat(257),
      }),
    ).rejects.toThrow(rejected("subjectRef"));
  });
});

describe("rows stored before the cap with longer values", () => {
  const long = "y".repeat(300);
  const other = "z".repeat(300);

  /** Write rows the way an older version could: every string field over the cap. */
  async function seedLegacy(t: T): Promise<void> {
    await t.run(async (ctx) => {
      await ctx.db.insert("meters", {
        aggregation: "sum",
        createdAt: 0,
        key: long,
        scope: long,
        unit: long,
      });
      for (const subjectRef of [long, other]) {
        await ctx.db.insert("records", {
          actorRef: long,
          idempotencyKey: `${subjectRef}-key`,
          meterKey: long,
          period: long,
          quantity: 5,
          recordedAt: 0,
          scope: long,
          subjectRef,
        });
        await ctx.db.insert("seen", {
          idempotencyKey: `${subjectRef}-key`,
          meterKey: long,
          scope: long,
          seenAt: 0,
        });
        await ctx.db.insert("rollups", {
          count: 1,
          meterKey: long,
          period: long,
          scope: long,
          subjectRef,
          updatedAt: 0,
          value: 5,
        });
      }
    });
  }

  const target = { meter: long, period: long, scope: long, subjectRef: long };

  test("queries still return them", async () => {
    const t = setup();
    await seedLegacy(t);
    expect(
      await t.query(api.queries.getMeter, { key: long, scope: long }),
    ).toMatchObject({ aggregation: "sum", key: long, scope: long, unit: long });
    expect(await t.query(api.queries.listMeters, { scope: long })).toHaveLength(
      1,
    );
    expect(await t.query(api.queries.usage, target)).toEqual({
      closed: false,
      count: 1,
      value: 5,
    });
    expect(
      await t.query(api.queries.listUsage, {
        meter: long,
        scope: long,
        subjectRef: long,
      }),
    ).toEqual([{ closed: false, count: 1, period: long, value: 5 }]);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        scope: long,
        subjectRef: long,
      }),
    ).toEqual([
      { closed: false, count: 1, meter: long, period: long, value: 5 },
    ]);
    expect(await t.query(api.queries.verify, target)).toMatchObject({
      consistent: true,
      recordsRemaining: 1,
    });
  });

  test("recording, adjusting or redefining into them throws INVALID_ARGUMENT and writes nothing", async () => {
    const t = setup();
    await seedLegacy(t);
    const before = await snapshot(t);
    await expect(
      t.mutation(api.mutations.record, { ...target, quantity: 1 }),
    ).rejects.toThrow(rejected());
    await expect(
      t.mutation(api.mutations.recordWithLimit, {
        ...target,
        limit: 100,
        quantity: 1,
      }),
    ).rejects.toThrow(rejected());
    await expect(
      t.mutation(api.mutations.adjust, { ...target, delta: -1 }),
    ).rejects.toThrow(rejected());
    await expect(
      t.mutation(api.mutations.defineMeter, {
        aggregation: "sum",
        key: long,
        scope: long,
        unit: "",
      }),
    ).rejects.toThrow(rejected());
    expect(await snapshot(t)).toEqual(before);
  });

  test("a long legacy subject on a short meter rejects new usage; a shorter subject records", async () => {
    const t = setup();
    await t.mutation(api.mutations.defineMeter, {
      aggregation: "sum",
      key: "m",
      scope: "s",
      unit: "",
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("rollups", {
        count: 1,
        meterKey: "m",
        period: "p",
        scope: "s",
        subjectRef: long,
        updatedAt: 0,
        value: 5,
      });
    });
    const base = { meter: "m", period: "p", quantity: 1, scope: "s" };
    await expect(
      t.mutation(api.mutations.record, { ...base, subjectRef: long }),
    ).rejects.toThrow(rejected("subjectRef"));
    expect(
      await t.mutation(api.mutations.record, {
        ...base,
        subjectRef: long.slice(0, MAX),
      }),
    ).toMatchObject({ count: 1, recorded: true, value: 1 });
    expect(
      await t.query(api.queries.usage, {
        meter: "m",
        period: "p",
        scope: "s",
        subjectRef: long,
      }),
    ).toEqual({ closed: false, count: 1, value: 5 });
  });

  test("closePeriod, reset, eraseSubject, pruneRecords and pruneSeen still work on them", async () => {
    const t = setup();
    await seedLegacy(t);

    expect(await t.mutation(api.mutations.closePeriod, target)).toBe(true);
    expect(await t.query(api.queries.usage, target)).toMatchObject({
      closed: true,
    });

    expect(
      await t.mutation(api.mutations.reset, { ...target, batch: 10 }),
    ).toBe(1);
    expect(await t.query(api.queries.usage, target)).toBeNull();

    expect(
      await t.mutation(api.mutations.eraseSubject, {
        batch: 10,
        scope: long,
        subjectRef: other,
      }),
    ).toBe(2);
    expect(
      await t.query(api.queries.listSubjectUsage, {
        scope: long,
        subjectRef: other,
      }),
    ).toEqual([]);

    await t.run(async (ctx) => {
      await ctx.db.insert("records", {
        actorRef: long,
        meterKey: long,
        period: long,
        quantity: 1,
        recordedAt: 0,
        scope: long,
        subjectRef: long,
      });
    });
    expect(
      await t.mutation(api.mutations.pruneRecords, { batch: 10, before: 1 }),
    ).toBe(1);
    expect(
      await t.mutation(api.mutations.pruneSeen, { batch: 10, before: 1 }),
    ).toBe(2);

    const after = await snapshot(t);
    expect(after.records).toEqual([]);
    expect(after.rollups).toEqual([]);
    expect(after.seen).toEqual([]);
  });
});
