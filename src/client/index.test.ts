import type { FunctionReference } from "convex/server";
import { describe, expect, test } from "vitest";

import { Metering, type MeteringComponent } from "./index.js";

/**
 * Unit tests of the client's argument forwarding, against a fake ctx that captures
 * what each method sends to the component. No component query exposes `actorRef`,
 * so these are what fail if the client stops forwarding it.
 */
function fakeCtx() {
  const calls: { args: Record<string, unknown>; ref: unknown }[] = [];
  const ctx = {
    runMutation: (
      ref: FunctionReference<"mutation", "internal">,
      args: Record<string, unknown>,
    ) => {
      calls.push({ args, ref });
      return Promise.resolve({ count: 0, recorded: true, value: 0 });
    },
  };
  return { calls, ctx };
}

const component = {
  mutations: {
    adjust: "adjust",
    eraseSubject: "eraseSubject",
    pruneRecords: "pruneRecords",
    pruneSeen: "pruneSeen",
    record: "record",
    recordWithLimit: "recordWithLimit",
    reset: "reset",
  },
} as unknown as MeteringComponent;

describe("Metering forwards actorRef", () => {
  test("record, recordWithLimit and adjust send actorRef when set", async () => {
    const { calls, ctx } = fakeCtx();
    const metering = new Metering(component);
    await metering.record(ctx, "api", "o", 1, { actorRef: "a-record" });
    await metering.recordWithLimit(ctx, "api", "o", 1, 10, {
      actorRef: "a-limit",
    });
    await metering.adjust(ctx, "api", "o", -1, { actorRef: "a-adjust" });
    expect(calls.map((c) => [c.ref, c.args.actorRef])).toEqual([
      ["record", "a-record"],
      ["recordWithLimit", "a-limit"],
      ["adjust", "a-adjust"],
    ]);
  });

  test("an unset or undefined actorRef is omitted, not sent as undefined", async () => {
    const { calls, ctx } = fakeCtx();
    const metering = new Metering(component);
    await metering.record(ctx, "api", "o", 1);
    await metering.recordWithLimit(ctx, "api", "o", 1, 10, {
      actorRef: undefined,
    });
    await metering.adjust(ctx, "api", "o", -1, { actorRef: undefined });
    expect(calls.map((c) => "actorRef" in c.args)).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe("Metering cleanup batch", () => {
  test("reset, eraseSubject, pruneRecords and pruneSeen send batch 200 when it is omitted or undefined", async () => {
    const { calls, ctx } = fakeCtx();
    const metering = new Metering(component);
    await metering.reset(ctx, "api", "o");
    await metering.eraseSubject(ctx, "o", { batch: undefined });
    await metering.pruneRecords(ctx, 1);
    await metering.pruneSeen(ctx, 1);
    expect(calls.map((c) => [c.ref, c.args.batch])).toEqual([
      ["reset", 200],
      ["eraseSubject", 200],
      ["pruneRecords", 200],
      ["pruneSeen", 200],
    ]);
  });

  test("an explicit batch is forwarded unchanged", async () => {
    const { calls, ctx } = fakeCtx();
    const metering = new Metering(component);
    await metering.reset(ctx, "api", "o", { batch: 7 });
    await metering.eraseSubject(ctx, "o", { batch: 8 });
    await metering.pruneRecords(ctx, 1, 9);
    await metering.pruneSeen(ctx, 1, 10);
    expect(calls.map((c) => c.args.batch)).toEqual([7, 8, 9, 10]);
  });
});
