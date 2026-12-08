/**
 * Optional, tree-shakeable React front-tooling for `@vllnt/convex-metering`.
 *
 * Thin reactive hooks over `useQuery` from `convex/react`. Each takes the HOST's
 * re-exported query reference plus its args — the component never imports the host
 * `api`. `react` and `convex/react` are optional peer deps: a backend-only consumer
 * pulls none of this code.
 *
 * NO-LEAK CONTRACT: these hooks expose only the caller's own usage metadata
 * (value/count/closed) — non-secret, the subject's own numbers. There is no secret
 * or cross-subject payload.
 */

import { useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";

import type { Usage, UsageEntry } from "../client/types.js";

/** A live usage view for a "8,200 / 10,000 this period" meter, derived against an optional `limit`. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface UsageView {
  /** True once the period is closed; `false` while loading. */
  closed: boolean;
  /** The period's record count; `0` while loading or when nothing is recorded. */
  count: number;
  /** `value > limit`. Present only when a `limit` was supplied. */
  exceeded?: boolean;
  /** `min(1, value / limit)`, or `0` when `limit <= 0`. Present only with a `limit`. */
  fraction?: number;
  /** True until the query returns its first result. */
  isLoading: boolean;
  /** The supplied `limit`. Present only when a `limit` was supplied. */
  limit?: number;
  /** `max(0, limit - value)`. Present only when a `limit` was supplied. */
  remaining?: number;
  /** The period value; `0` while loading or when nothing is recorded. */
  value: number;
}

/**
 * Reactive usage for a `(meter, subject, period)` — wraps the host's re-exported
 * `usage` query. Pass `{ limit }` to derive `remaining` / `fraction` (0..1, for a
 * progress bar) / `exceeded` client-side. `value`/`count` are 0 while loading or
 * when nothing is recorded.
 */
export function useUsage(
  usageRef: FunctionReference<
    "query",
    "public",
    {
      meter: string;
      period: string;
      scope?: string | undefined;
      subjectRef: string;
    },
    null | Usage
  >,
  args: {
    meter: string;
    period: string;
    scope?: string | undefined;
    subjectRef: string;
  },
  // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
  opts: { limit?: number | undefined } = {},
): UsageView {
  const view = usageView(useQuery(usageRef, args));
  return opts.limit === undefined ? view : limitView(view, opts.limit);
}

/** The loading-aware view of one usage row (`undefined` while loading, `null` when none). */
function usageView(raw: null | undefined | Usage): UsageView {
  return {
    isLoading: raw === undefined,
    value: raw?.value ?? 0,
    // eslint-disable-next-line perfectionist/sort-objects -- callers get this object; its key order (Object.keys, JSON.stringify) stays as released
    count: raw?.count ?? 0,
    // eslint-disable-next-line perfectionist/sort-objects -- callers get this object; its key order (Object.keys, JSON.stringify) stays as released
    closed: raw?.closed ?? false,
  };
}

/** Add the client-side limit fields to a usage view. */
function limitView(view: UsageView, limit: number): UsageView {
  return {
    ...view,
    limit,
    remaining: Math.max(0, limit - view.value),
    // eslint-disable-next-line perfectionist/sort-objects -- callers get this object; its key order (Object.keys, JSON.stringify) stays as released
    fraction: limit > 0 ? Math.min(1, view.value / limit) : 0,
    // eslint-disable-next-line perfectionist/sort-objects -- callers get this object; its key order (Object.keys, JSON.stringify) stays as released
    exceeded: view.value > limit,
  };
}

/**
 * Reactive per-period usage history for a subject on a meter (a sparkline / table)
 * — wraps the host's re-exported `listUsage` query. `undefined` while loading.
 */
export function useUsageList(
  listUsageRef: FunctionReference<
    "query",
    "public",
    { meter: string; scope?: string | undefined; subjectRef: string },
    UsageEntry[]
  >,
  args: { meter: string; scope?: string | undefined; subjectRef: string },
): undefined | UsageEntry[] {
  return useQuery(listUsageRef, args);
}
