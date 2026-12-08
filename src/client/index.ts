import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
  PaginationOptions,
  PaginationResult,
} from "convex/server";

import {
  DEFAULT_PERIOD,
  DEFAULT_PRUNE_BATCH,
  DEFAULT_SCOPE,
} from "../shared.js";

import type {
  Aggregation,
  DefineMeterOptions,
  LimitOutcome,
  MeterDefinition,
  MeteringOptions,
  RecordOptions,
  RecordOutcome,
  SubjectUsageEntry,
  Usage,
  UsageEntry,
  VerifyResult,
} from "./types.js";

type RecordArgs = {
  actorRef?: string;
  idempotencyKey?: string;
  meter: string;
  period: string;
  quantity: number;
  scope: string;
  subjectRef: string;
};

/**
 * The metering component's function references, as exposed on the host via
 * `components.metering`. All values are concrete (no opaque host data), so the
 * client is fully typed end to end.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface MeteringComponent {
  mutations: {
    adjust: FunctionReference<
      "mutation",
      "internal",
      {
        actorRef?: string;
        delta: number;
        idempotencyKey?: string;
        meter: string;
        period: string;
        scope: string;
        subjectRef: string;
      },
      RecordOutcome
    >;
    closePeriod: FunctionReference<
      "mutation",
      "internal",
      { meter: string; period: string; scope: string; subjectRef: string },
      boolean
    >;
    defineMeter: FunctionReference<
      "mutation",
      "internal",
      { aggregation: Aggregation; key: string; scope: string; unit: string },
      { created: boolean }
    >;
    eraseSubject: FunctionReference<
      "mutation",
      "internal",
      { batch: number; scope: string; subjectRef: string },
      number
    >;
    pruneRecords: FunctionReference<
      "mutation",
      "internal",
      { batch: number; before: number },
      number
    >;
    pruneSeen: FunctionReference<
      "mutation",
      "internal",
      { batch: number; before: number },
      number
    >;
    record: FunctionReference<
      "mutation",
      "internal",
      RecordArgs,
      RecordOutcome
    >;
    recordWithLimit: FunctionReference<
      "mutation",
      "internal",
      RecordArgs & { limit: number },
      LimitOutcome
    >;
    reset: FunctionReference<
      "mutation",
      "internal",
      {
        batch: number;
        meter: string;
        period: string;
        scope: string;
        subjectRef: string;
      },
      number
    >;
  };
  queries: {
    getMeter: FunctionReference<
      "query",
      "internal",
      { key: string; scope: string },
      MeterDefinition | null
    >;
    listMeters: FunctionReference<
      "query",
      "internal",
      { scope: string },
      MeterDefinition[]
    >;
    listSubjectUsage: FunctionReference<
      "query",
      "internal",
      { period?: string; scope: string; subjectRef: string },
      SubjectUsageEntry[]
    >;
    listSubjectUsagePage: FunctionReference<
      "query",
      "internal",
      { paginationOpts: PaginationOptions; scope: string; subjectRef: string },
      PaginationResult<SubjectUsageEntry>
    >;
    listUsage: FunctionReference<
      "query",
      "internal",
      { meter: string; scope: string; subjectRef: string },
      UsageEntry[]
    >;
    listUsagePage: FunctionReference<
      "query",
      "internal",
      {
        meter: string;
        paginationOpts: PaginationOptions;
        scope: string;
        subjectRef: string;
      },
      PaginationResult<UsageEntry>
    >;
    usage: FunctionReference<
      "query",
      "internal",
      { meter: string; period: string; scope: string; subjectRef: string },
      null | Usage
    >;
    verify: FunctionReference<
      "query",
      "internal",
      {
        meter: string;
        paginationOpts?: PaginationOptions;
        period: string;
        previous?: { recomputedValue: number; recordsRemaining: number };
        scope: string;
        subjectRef: string;
      },
      VerifyResult
    >;
  };
}

type RunQueryCtx = {
  runQuery<TQuery extends FunctionReference<"query", "internal">>(
    reference: TQuery,
    args: FunctionArgs<TQuery>,
  ): Promise<FunctionReturnType<TQuery>>;
};

type RunMutationCtx = {
  runMutation<TMutation extends FunctionReference<"mutation", "internal">>(
    reference: TMutation,
    args: FunctionArgs<TMutation>,
  ): Promise<FunctionReturnType<TMutation>>;
};

// eslint-disable-next-line write-good-comments/write-good-comments -- TSDoc text that ships in the published .d.ts; kept unchanged in this no-API-change release
/**
 * Consumer-facing client for metered usage. The host owns meaning and auth; it
 * defines meters, records opaque `subjectRef` usage into host-supplied `period`
 * buckets, and reads per-period rollups for billing or limit checks. Distinct from
 * a rate-limiter (a gate), a wallet (a spendable balance), or a raw aggregate —
 * this is accurate, idempotent usage accounting with period boundaries, corrections
 * (`adjust`), period freeze (`closePeriod`), and reconciliation (`verify`).
 *
 * @example
 * ```ts
 * const metering = new Metering(components.metering);
 * await metering.defineMeter(ctx, "api_calls", { aggregation: "sum", unit: "requests" });
 * const r = await metering.recordWithLimit(ctx, "api_calls", orgId, 1, planLimit, {
 *   period: "2026-06",
 *   idempotencyKey: requestId, // a retry won't double-count
 * });
 * if (!r.recorded && r.reason === "limit_exceeded") throw new Error("over plan limit");
 * ```
 *
 * @see https://oss.vllnt.com/packages/convex-metering
 */
export class Metering {
  private readonly defaultScope: string;
  private readonly defaultPeriod: string;

  /**
   * Create a client for one mount of the component.
   *
   * @param component - The mount's function references: `components.metering`, or
   *   `components.<name>` for `app.use(metering, { name })`.
   * @param options - `defaultScope` (default `"global"`) and `defaultPeriod` (default
   *   `"all"`), used when a call omits `scope` or `period`.
   */
  constructor(
    private readonly component: MeteringComponent,
    options: MeteringOptions = {},
  ) {
    this.defaultScope = options.defaultScope ?? DEFAULT_SCOPE;
    this.defaultPeriod = options.defaultPeriod ?? DEFAULT_PERIOD;
  }

  private scopeOf(scope: string | undefined): string {
    return scope ?? this.defaultScope;
  }

  private periodOf(period: string | undefined): string {
    return period ?? this.defaultPeriod;
  }

  /**
   * Create or update a meter. `aggregation` defaults to `"sum"`, `unit` to `""`; an
   * update writes both, so omitting them on a re-define sends the defaults.
   * `unit` may change freely; `aggregation` is locked once usage exists (throws
   * `AGGREGATION_LOCKED`). Returns `{ created }`. Throws `INVALID_ARGUMENT` for an
   * empty `scope` or `key`, or a `scope`, `key` or `unit` longer than 256 UTF-16 code
   * units.
   */
  defineMeter(
    ctx: RunMutationCtx,
    key: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: DefineMeterOptions = {},
  ): Promise<{ created: boolean }> {
    return ctx.runMutation(this.component.mutations.defineMeter, {
      aggregation: opts.aggregation ?? "sum",
      key,
      scope: this.scopeOf(opts.scope),
      unit: opts.unit ?? "",
    });
  }

  /**
   * Record `quantity` of usage. Pass an `idempotencyKey` (sum meters only) to make
   * a retry a no-op — the dedup survives `pruneRecords`. Returns the new rollup or
   * `{ recorded: false, reason: "duplicate" }`. Throws `INVALID_ARGUMENT` for an
   * empty string argument or one longer than 256 UTF-16 code units (`meter`,
   * `subjectRef` and every string option).
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  record(
    ctx: RunMutationCtx,
    meter: string,
    subjectRef: string,
    quantity: number,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: RecordOptions = {},
  ): Promise<RecordOutcome> {
    return ctx.runMutation(this.component.mutations.record, {
      meter,
      period: this.periodOf(opts.period),
      quantity,
      scope: this.scopeOf(opts.scope),
      subjectRef,
      ...(opts.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: opts.idempotencyKey }),
      ...(opts.actorRef === undefined ? {} : { actorRef: opts.actorRef }),
    });
  }

  /**
   * Record only if it would not push the period over `limit` — an atomic
   * check-and-record (no read-then-write race). Returns the rollup, `duplicate`, or
   * `{ recorded: false, reason: "limit_exceeded", value, limit }`. String arguments
   * follow the same 256 UTF-16 code unit cap as `record` (`INVALID_ARGUMENT`).
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  recordWithLimit(
    ctx: RunMutationCtx,
    meter: string,
    subjectRef: string,
    quantity: number,
    limit: number,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: RecordOptions = {},
  ): Promise<LimitOutcome> {
    return ctx.runMutation(this.component.mutations.recordWithLimit, {
      limit,
      meter,
      period: this.periodOf(opts.period),
      quantity,
      scope: this.scopeOf(opts.scope),
      subjectRef,
      ...(opts.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: opts.idempotencyKey }),
      ...(opts.actorRef === undefined ? {} : { actorRef: opts.actorRef }),
    });
  }

  /**
   * Post a signed correction to a **sum** meter (`delta` may be negative — a
   * refund/credit/void). Appends a reversing record; the rollup never goes
   * negative (`ADJUST_BELOW_ZERO` otherwise). Idempotent via `idempotencyKey`.
   * String arguments follow the same 256 UTF-16 code unit cap as `record`
   * (`INVALID_ARGUMENT`).
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  adjust(
    ctx: RunMutationCtx,
    meter: string,
    subjectRef: string,
    delta: number,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: {
      actorRef?: string | undefined;
      idempotencyKey?: string | undefined;
      period?: string | undefined;
      scope?: string | undefined;
    } = {},
  ): Promise<RecordOutcome> {
    return ctx.runMutation(this.component.mutations.adjust, {
      delta,
      meter,
      period: this.periodOf(opts.period),
      scope: this.scopeOf(opts.scope),
      subjectRef,
      ...(opts.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: opts.idempotencyKey }),
      ...(opts.actorRef === undefined ? {} : { actorRef: opts.actorRef }),
    });
  }

  /**
   * Freeze a `(meter, subject, period)`: `record`/`adjust`/`recordWithLimit` into
   * it throw `PERIOD_CLOSED`; `reset`/`eraseSubject` still delete it. Returns
   * `false` if no usage exists for it.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  closePeriod(
    ctx: RunMutationCtx,
    meter: string,
    subjectRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: { period?: string | undefined; scope?: string | undefined } = {},
  ): Promise<boolean> {
    return ctx.runMutation(this.component.mutations.closePeriod, {
      meter,
      period: this.periodOf(opts.period),
      scope: this.scopeOf(opts.scope),
      subjectRef,
    });
  }

  /**
   * Clear a subject's usage for one `(meter, period)` — rollup + raw records, in
   * bounded self-rescheduling batches. Idempotency keys are kept, so a late replay
   * stays deduped. Returns the records removed this pass (0 once drained).
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  reset(
    ctx: RunMutationCtx,
    meter: string,
    subjectRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: {
      batch?: number | undefined;
      period?: string | undefined;
      scope?: string | undefined;
    } = {},
  ): Promise<number> {
    return ctx.runMutation(this.component.mutations.reset, {
      batch: opts.batch ?? DEFAULT_PRUNE_BATCH,
      meter,
      period: this.periodOf(opts.period),
      scope: this.scopeOf(opts.scope),
      subjectRef,
    });
  }

  /**
   * Erase a subject across every meter + period (records + rollups), bounded +
   * self-rescheduling. The GDPR right-to-erasure primitive. Returns the rows
   * removed this pass.
   */
  eraseSubject(
    ctx: RunMutationCtx,
    subjectRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: { batch?: number | undefined; scope?: string | undefined } = {},
  ): Promise<number> {
    return ctx.runMutation(this.component.mutations.eraseSubject, {
      batch: opts.batch ?? DEFAULT_PRUNE_BATCH,
      scope: this.scopeOf(opts.scope),
      subjectRef,
    });
  }

  /**
   * Delete raw records older than `before` (absolute ms), bounded. Rollups and
   * idempotency keys are never touched. `before` is required. Returns the count
   * removed in the first pass.
   */
  pruneRecords(
    ctx: RunMutationCtx,
    before: number,
    batch?: number,
  ): Promise<number> {
    return ctx.runMutation(this.component.mutations.pruneRecords, {
      batch: batch ?? DEFAULT_PRUNE_BATCH,
      before,
    });
  }

  /**
   * Delete idempotency keys older than `before` (set it older than your longest
   * retry/redelivery window — pruning a key re-opens its replay). Bounded.
   */
  pruneSeen(
    ctx: RunMutationCtx,
    before: number,
    batch?: number,
  ): Promise<number> {
    return ctx.runMutation(this.component.mutations.pruneSeen, {
      batch: batch ?? DEFAULT_PRUNE_BATCH,
      before,
    });
  }

  /** The meter definition, or `null` if none exists. */
  getMeter(
    ctx: RunQueryCtx,
    key: string,
    scope?: string,
  ): Promise<MeterDefinition | null> {
    return ctx.runQuery(this.component.queries.getMeter, {
      key,
      scope: this.scopeOf(scope),
    });
  }

  /** Every meter defined in the scope — the discovery surface. */
  listMeters(ctx: RunQueryCtx, scope?: string): Promise<MeterDefinition[]> {
    return ctx.runQuery(this.component.queries.listMeters, {
      scope: this.scopeOf(scope),
    });
  }

  /** A subject's rolled-up usage for one period, or `null` if none recorded. */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  usage(
    ctx: RunQueryCtx,
    meter: string,
    subjectRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: { period?: string | undefined; scope?: string | undefined } = {},
  ): Promise<null | Usage> {
    return ctx.runQuery(this.component.queries.usage, {
      meter,
      period: this.periodOf(opts.period),
      scope: this.scopeOf(opts.scope),
      subjectRef,
    });
  }

  /** Every period's rolled-up usage for a subject on a meter. */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  listUsage(
    ctx: RunQueryCtx,
    meter: string,
    subjectRef: string,
    scope?: string,
  ): Promise<UsageEntry[]> {
    return ctx.runQuery(this.component.queries.listUsage, {
      meter,
      scope: this.scopeOf(scope),
      subjectRef,
    });
  }

  /** One page of {@link Metering.listUsage}, for a subject with more periods than one query may read. */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  listUsagePage(
    ctx: RunQueryCtx,
    meter: string,
    subjectRef: string,
    paginationOpts: PaginationOptions,
    scope?: string,
  ): Promise<PaginationResult<UsageEntry>> {
    return ctx.runQuery(this.component.queries.listUsagePage, {
      meter,
      paginationOpts,
      scope: this.scopeOf(scope),
      subjectRef,
    });
  }

  /**
   * Every meter+period rollup for a subject across the scope (invoice line items).
   * Pass a scope string, or `{ scope?, period? }`; with `period`, only that
   * period's rollups are read.
   */
  listSubjectUsage(
    ctx: RunQueryCtx,
    subjectRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    scopeOrOpts?:
      string | { period?: string | undefined; scope?: string | undefined },
  ): Promise<SubjectUsageEntry[]> {
    const options =
      typeof scopeOrOpts === "object" ? scopeOrOpts : { scope: scopeOrOpts };
    return ctx.runQuery(this.component.queries.listSubjectUsage, {
      scope: this.scopeOf(options.scope),
      subjectRef,
      ...(options.period === undefined ? {} : { period: options.period }),
    });
  }

  /** One page of {@link Metering.listSubjectUsage}, for a subject with more rollups than one query may read. */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  listSubjectUsagePage(
    ctx: RunQueryCtx,
    subjectRef: string,
    paginationOpts: PaginationOptions,
    scope?: string,
  ): Promise<PaginationResult<SubjectUsageEntry>> {
    return ctx.runQuery(this.component.queries.listSubjectUsagePage, {
      paginationOpts,
      scope: this.scopeOf(scope),
      subjectRef,
    });
  }

  // eslint-disable-next-line write-good-comments/write-good-comments -- TSDoc text that ships in the published .d.ts; kept unchanged in this no-API-change release
  /**
   * Reconcile a `(meter, subject, period)` rollup against its surviving records.
   * `consistent` compares values only; it is complete only when the full record
   * history survives (`recordsRemaining > 0` alone does not rule out pruning).
   *
   * Reads every record of the period in one call. For a period with more records
   * than one query may read, pass `paginationOpts` and the previous page's result
   * as `previous`; repeat with `continueCursor` until `isDone`, then read
   * `consistent`. `previous` is ignored without `paginationOpts`. Each page is its own transaction, so writes or prunes between
   * pages can skew the result; verify a closed period for a stable one.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  verify(
    ctx: RunQueryCtx,
    meter: string,
    subjectRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- published parameter name, shown in the .d.ts and named in README.md and docs/API.md
    opts: {
      paginationOpts?: PaginationOptions | undefined;
      period?: string | undefined;
      previous?: undefined | VerifyResult;
      scope?: string | undefined;
    } = {},
  ): Promise<VerifyResult> {
    const { paginationOpts, period, previous, scope } = opts;
    return ctx.runQuery(this.component.queries.verify, {
      meter,
      period: this.periodOf(period),
      scope: this.scopeOf(scope),
      subjectRef,
      ...(paginationOpts === undefined ? {} : { paginationOpts }),
      ...(previous === undefined
        ? {}
        : {
            previous: {
              recomputedValue: previous.recomputedValue,
              recordsRemaining: previous.recordsRemaining,
            },
          }),
    });
  }
}

export {
  type Aggregation,
  type DefineMeterOptions,
  type LimitOutcome,
  type MeterDefinition,
  type MeteringOptions,
  type RecordOptions,
  type RecordOutcome,
  type SubjectUsageEntry,
  type Usage,
  type UsageEntry,
  type VerifyResult,
} from "./types.js";
