/** Public TypeScript surface for the metering client. */

/** How a meter rolls successive quantities into a single period value. */
export type Aggregation = "sum" | "max" | "last";

/** Construction options for the {@link Metering} client. */
export interface MeteringOptions {
  /**
   * Namespace applied when a call omits `scope`. Default `"global"`. A value longer
   * than 256 UTF-16 code units makes `defineMeter`, `record`, `recordWithLimit` and
   * `adjust` throw `INVALID_ARGUMENT`.
   */
  defaultScope?: string | undefined;
  /**
   * Period bucket applied when a call omits `period`. Default `"all"`. A value longer
   * than 256 UTF-16 code units makes `record`, `recordWithLimit` and `adjust` throw
   * `INVALID_ARGUMENT`.
   */
  defaultPeriod?: string | undefined;
}

/** Per-call options for {@link Metering.defineMeter}. */
export interface DefineMeterOptions {
  /** Aggregation rule for this meter. Default `"sum"`. */
  aggregation?: Aggregation | undefined;
  /**
   * Display unit label (e.g. `"requests"`, `"GB"`). Default `""`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  unit?: string | undefined;
  /**
   * Namespace for this meter. Defaults to the client `defaultScope`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  scope?: string | undefined;
}

/** Per-call options for {@link Metering.record} / {@link Metering.recordWithLimit}. */
export interface RecordOptions {
  /**
   * Period bucket (opaque host string). Defaults to the client `defaultPeriod`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  period?: string | undefined;
  /**
   * Idempotency key — a repeat with the same key is a no-op (sum meters only).
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  idempotencyKey?: string | undefined;
  /**
   * Opaque actor ref stored on the record for the billing audit trail.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  actorRef?: string | undefined;
  /**
   * Namespace. Defaults to the client `defaultScope`.
   * At most 256 UTF-16 code units (`INVALID_ARGUMENT`).
   */
  scope?: string | undefined;
}

/** A meter definition, as returned by {@link Metering.getMeter} / {@link Metering.listMeters}. */
export interface MeterDefinition {
  /** The meter key passed to `defineMeter`. */
  key: string;
  /** The scope the meter lives in. */
  scope: string;
  /** The aggregation rule (`sum`, `max` or `last`). */
  aggregation: Aggregation;
  /** The display unit label; `""` when none was given. */
  unit: string;
  /** Absolute ms timestamp the meter was first defined. */
  createdAt: number;
}

/**
 * Outcome of {@link Metering.record} / {@link Metering.adjust}. `recorded: true`
 * carries the new period rollup; `recorded: false` with `reason: "duplicate"` means
 * the `idempotencyKey` was already seen and nothing changed.
 */
export type RecordOutcome =
  | { recorded: true; value: number; count: number }
  | { recorded: false; reason: "duplicate" };

/**
 * Outcome of {@link Metering.recordWithLimit} — `RecordOutcome` plus a
 * `limit_exceeded` arm carrying the unchanged `value` and the `limit`.
 */
export type LimitOutcome =
  | { recorded: true; value: number; count: number }
  | { recorded: false; reason: "duplicate" }
  | { recorded: false; reason: "limit_exceeded"; value: number; limit: number };

/** A subject's rolled-up usage for one period, as returned by {@link Metering.usage}. */
export interface Usage {
  /** The aggregated value for the period (sum, max, or last, per the meter). */
  value: number;
  /**
   * The number of records written into the period (`record`, `recordWithLimit` and
   * `adjust` each add one). `pruneRecords` does not lower it.
   */
  count: number;
  /** True once the period has been closed (frozen) for billing. */
  closed: boolean;
}

/** A subject's usage for one period, as returned in the {@link Metering.listUsage} array. */
export interface UsageEntry {
  /** The period bucket. */
  period: string;
  /** The aggregated value for the period. */
  value: number;
  /** The number of records written into the period. */
  count: number;
  /** True once the period has been closed. */
  closed: boolean;
}

/** A subject's usage on one meter+period, as returned in {@link Metering.listSubjectUsage}. */
export interface SubjectUsageEntry {
  /** The meter key. */
  meter: string;
  /** The period bucket. */
  period: string;
  /** The aggregated value for the period. */
  value: number;
  /** The number of records written into the period. */
  count: number;
  /** True once the period has been closed. */
  closed: boolean;
}

/** Reconciliation result, as returned by {@link Metering.verify}. */
export interface VerifyResult {
  /** The stored rollup value; `0` when no rollup exists. */
  rollupValue: number;
  /** The stored rollup count; `0` when no rollup exists. */
  rollupCount: number;
  /** The value re-folded from the surviving records; `0` when none survive. */
  recomputedValue: number;
  /**
   * Records still present; a positive count does not rule out partial pruning. When
   * paginated, the records folded so far, including earlier pages.
   */
  recordsRemaining: number;
  /** `rollupValue === recomputedValue`; final only once `isDone` is `true` when paginated. */
  consistent: boolean;
  /** Paginated calls only: `true` on the page that folded the last record. */
  isDone?: boolean;
  /** Paginated calls only: pass back as `paginationOpts.cursor` to fold the next page. */
  continueCursor?: string;
}
