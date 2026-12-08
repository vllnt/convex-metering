// @vitest-environment jsdom

/**
 * Tests for the optional `./react` front-tooling layer. Runs under jsdom (per-file
 * pragma; the global vitest env is edge-runtime). `convex/react` is mocked so the
 * hooks are exercised as thin pass-throughs to `useQuery` with client-side derivation.
 */

import { renderHook } from "@testing-library/react";
import { useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";
import { describe, expect, test, vi } from "vitest";

import type { Usage, UsageEntry } from "../client/types.js";

import { useUsage, useUsageList } from "./index.js";

vi.mock("convex/react", () => ({ useQuery: vi.fn() }));
const useQueryMock = vi.mocked(useQuery);

const usageRef = "metering.usage" as unknown as FunctionReference<
  "query",
  "public",
  { meter: string; period: string; scope?: string; subjectRef: string },
  null | Usage
>;
const listRef = "metering.listUsage" as unknown as FunctionReference<
  "query",
  "public",
  { meter: string; scope?: string; subjectRef: string },
  UsageEntry[]
>;

const args = { meter: "api", period: "p", subjectRef: "o" };

describe("useUsage", () => {
  test("keeps its runtime key order (Object.keys, JSON.stringify)", () => {
    useQueryMock.mockReturnValue({ closed: true, count: 5, value: 8200 });
    const plain = renderHook(() => useUsage(usageRef, args)).result.current;
    expect(Object.keys(plain)).toEqual([
      "isLoading",
      "value",
      "count",
      "closed",
    ]);
    const limited = renderHook(() =>
      useUsage(usageRef, args, { limit: 10_000 }),
    ).result.current;
    expect(Object.keys(limited)).toEqual([
      "isLoading",
      "value",
      "count",
      "closed",
      "limit",
      "remaining",
      "fraction",
      "exceeded",
    ]);
  });

  test("loading → isLoading true, zeros", () => {
    // A bare mock returns undefined, which is what useQuery returns while loading.
    useQueryMock.mockReset();
    const { result } = renderHook(() => useUsage(usageRef, args));
    expect(useQueryMock).toHaveBeenCalledWith(usageRef, args);
    expect(result.current).toEqual({
      closed: false,
      count: 0,
      isLoading: true,
      value: 0,
    });
  });

  test("null usage → not loading, zeros", () => {
    // eslint-disable-next-line unicorn/no-null -- useQuery yields `null` when no rollup exists; the published type is `Usage | null`
    useQueryMock.mockReturnValue(null);
    const { result } = renderHook(() => useUsage(usageRef, args));
    expect(result.current).toEqual({
      closed: false,
      count: 0,
      isLoading: false,
      value: 0,
    });
  });

  test("present, no limit → raw value/count/closed", () => {
    useQueryMock.mockReturnValue({ closed: true, count: 5, value: 8200 });
    const { result } = renderHook(() => useUsage(usageRef, args));
    expect(result.current).toEqual({
      closed: true,
      count: 5,
      isLoading: false,
      value: 8200,
    });
  });

  test("with a limit → derives remaining / fraction / exceeded (under)", () => {
    useQueryMock.mockReturnValue({ closed: false, count: 5, value: 8200 });
    const { result } = renderHook(() =>
      useUsage(usageRef, args, { limit: 10_000 }),
    );
    expect(result.current).toMatchObject({
      exceeded: false,
      fraction: 0.82,
      limit: 10_000,
      remaining: 1800,
      value: 8200,
    });
  });

  test("with a limit → exceeded when over", () => {
    useQueryMock.mockReturnValue({ closed: false, count: 9, value: 12_000 });
    const { result } = renderHook(() =>
      useUsage(usageRef, args, { limit: 10_000 }),
    );
    expect(result.current).toMatchObject({
      exceeded: true,
      fraction: 1,
      remaining: 0,
    });
  });

  test("limit of 0 → fraction 0", () => {
    useQueryMock.mockReturnValue({ closed: false, count: 1, value: 5 });
    const { result } = renderHook(() => useUsage(usageRef, args, { limit: 0 }));
    expect(result.current).toMatchObject({ exceeded: true, fraction: 0 });
  });
});

describe("useUsageList", () => {
  test("forwards to useQuery and returns its data", () => {
    const data: UsageEntry[] = [
      { closed: false, count: 2, period: "2026-06", value: 3 },
    ];
    useQueryMock.mockReturnValue(data);
    const { result } = renderHook(() =>
      useUsageList(listRef, { meter: "api", subjectRef: "o" }),
    );
    expect(result.current).toBe(data);
  });
});

describe("optional args accept an explicit undefined (exactOptionalPropertyTypes)", () => {
  // Typed as possibly-undefined on purpose: `pnpm typecheck` fails if a hook's
  // `scope` / `limit` is narrowed back to `?: T`.
  const scope: string | undefined = undefined as string | undefined;
  const limit: number | undefined = undefined as number | undefined;

  test("useUsage takes scope: string | undefined and { limit: number | undefined }", () => {
    useQueryMock.mockReturnValue({ closed: false, count: 1, value: 1 });
    const usageArgs = { meter: "api", period: "p", scope, subjectRef: "o" };
    const { result } = renderHook(() =>
      useUsage(usageRef, usageArgs, { limit }),
    );
    expect(useQueryMock).toHaveBeenCalledWith(usageRef, usageArgs);
    expect(result.current).toEqual({
      closed: false,
      count: 1,
      isLoading: false,
      value: 1,
    });
  });

  test("useUsageList takes scope: string | undefined", () => {
    useQueryMock.mockReturnValue([]);
    const listArgs = { meter: "api", scope, subjectRef: "o" };
    const { result } = renderHook(() => useUsageList(listRef, listArgs));
    expect(useQueryMock).toHaveBeenCalledWith(listRef, listArgs);
    expect(result.current).toEqual([]);
  });
});
