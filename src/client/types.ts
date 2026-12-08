/** Public TypeScript surface for the metering client. */

/** How a meter rolls successive quantities into a single period value. */
export type Aggregation = "last" | "max" | "sum";

/** Construction options for the {@link Metering} client. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface MeteringOptions {
  /**
   * Period bucket applied when a call omits `period`. Default `"all"`. A value longer
   * than 256 UTF-16 code units makes `record`, `recordWithLimit` and `adjust` throw
   * `INVALID_ARGUMENT`.
   */
  defaultPeriod?: string | undefined;
  /**
   * Namespace applied when a call omits `scope`. Default `"global"`. A value longer
   * than 256 UTF-16 code units makes `defineMeter`, `record`, `recordWithLimit` and
   * `adjust` throw `INVALID_ARGUMENT`.
   */
  defaultScope?: string | undefined;
}

/** Per-call options for {@link Metering.defineMeter}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface DefineMeterOptions {
  /** Aggregation rule for this meter. Default `"sum"`. */
  aggregation?: Aggregation | undefined;
  /**
   * Namespace for this meter. Defaults to the client `defaultScope`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  scope?: string | undefined;
  /**
   * Display unit label (e.g. `"requests"`, `"GB"`). Default `""`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  unit?: string | undefined;
}

/** Per-call options for {@link Metering.record} / {@link Metering.recordWithLimit}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface RecordOptions {
  /**
   * Opaque actor ref stored on the record for the billing audit trail.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  actorRef?: string | undefined;
  /**
   * Idempotency key — a repeat with the same key is a no-op (sum meters only).
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  idempotencyKey?: string | undefined;
  /**
   * Period bucket (opaque host string). Defaults to the client `defaultPeriod`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  period?: string | undefined;
  /**
   * Namespace. Defaults to the client `defaultScope`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  scope?: string | undefined;
}

/** A meter definition, as returned by {@link Metering.getMeter} / {@link Metering.listMeters}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface MeterDefinition {
  /** The aggregation rule (`sum`, `max` or `last`). */
  aggregation: Aggregation;
  /** Absolute ms timestamp the meter was first defined. */
  createdAt: number;
  /** The meter key passed to `defineMeter`. */
  key: string;
  /** The scope the meter lives in. */
  scope: string;
  /** The display unit label; `""` when none was given. */
  unit: string;
}

/**
 * Outcome of {@link Metering.record} / {@link Metering.adjust}. `recorded: true`
 * carries the new period rollup; `recorded: false` with `reason: "duplicate"` means
 * the `idempotencyKey` was already seen and nothing changed.
 */
export type RecordOutcome =
  | { count: number; recorded: true; value: number }
  | { reason: "duplicate"; recorded: false };

/**
 * Outcome of {@link Metering.recordWithLimit} — `RecordOutcome` plus a
 * `limit_exceeded` arm carrying the unchanged `value` and the `limit`.
 */
export type LimitOutcome =
  | { count: number; recorded: true; value: number }
  | { limit: number; reason: "limit_exceeded"; recorded: false; value: number }
  | { reason: "duplicate"; recorded: false };

/** A subject's rolled-up usage for one period, as returned by {@link Metering.usage}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface Usage {
  /** True once the period has been closed (frozen) for billing. */
  closed: boolean;
  /**
   * The number of records written into the period (`record`, `recordWithLimit` and
   * `adjust` each add one). `pruneRecords` does not lower it.
   */
  count: number;
  /** The aggregated value for the period (sum, max, or last, per the meter). */
  value: number;
}

/** A subject's usage for one period, as returned in the {@link Metering.listUsage} array. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface UsageEntry {
  /** True once the period has been closed. */
  closed: boolean;
  /** The number of records written into the period. */
  count: number;
  /** The period bucket. */
  period: string;
  /** The aggregated value for the period. */
  value: number;
}

/** A subject's usage on one meter+period, as returned in {@link Metering.listSubjectUsage}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface SubjectUsageEntry {
  /** True once the period has been closed. */
  closed: boolean;
  /** The number of records written into the period. */
  count: number;
  /** The meter key. */
  meter: string;
  /** The period bucket. */
  period: string;
  /** The aggregated value for the period. */
  value: number;
}

/** Reconciliation result, as returned by {@link Metering.verify}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- published interface; switching to a type alias changes the .d.ts
export interface VerifyResult {
  /** `rollupValue === recomputedValue`; final only once `isDone` is `true` when paginated. */
  consistent: boolean;
  /** Paginated calls only: pass back as `paginationOpts.cursor` to fold the next page. */
  continueCursor?: string;
  /** Paginated calls only: `true` on the page that folded the last record. */
  isDone?: boolean;
  /** The value re-folded from the surviving records; `0` when none survive. */
  recomputedValue: number;
  /**
   * Records still present; a positive count does not rule out partial pruning. When
   * paginated, the records folded so far, including earlier pages.
   */
  recordsRemaining: number;
  /** The stored rollup count; `0` when no rollup exists. */
  rollupCount: number;
  /** The stored rollup value; `0` when no rollup exists. */
  rollupValue: number;
}
