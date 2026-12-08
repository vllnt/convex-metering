<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `example/convex/_generated/ai/guidelines.md` first** for
important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `npx convex ai-files install`.
<!-- convex-ai-end -->

`example/convex/_generated/ai/guidelines.md` is gitignored, so a fresh clone lacks it. Fetch it:
`mkdir -p example/convex/_generated/ai && curl -fsSL https://version.convex.dev/v1/guidelines -o example/convex/_generated/ai/guidelines.md`.
Second option: `pnpm exec convex ai-files install`. It also runs `npx --yes skills@latest` (unpinned,
outside pnpm's release-age gate), rewrites the Convex section above and creates `CLAUDE.md`,
`skills-lock.json`, `.claude/skills/` and `.agents/skills/`. Commit none of them: `git restore
AGENTS.md`, delete exactly those four, then `.claude/` or `.agents/` only if empty. Never touch
`.claude/worktrees/` (`pnpm check:agents` fails while `CLAUDE.md` or `.claude` exists).

# @vllnt/convex-metering

Usage metering as a Convex component: idempotent usage events rolled up per billing period, with
atomic limits, period close and signed corrections.
It follows the vllnt Component Standard (see the `oss-packages` hub
`AGENTS.md`).

## Agent instructions

`AGENTS.md` is the sole agent-instruction source for this repository. Do not add
`CLAUDE.md` or `.claude` content.

## Architecture

```
src/
├── shared.ts              # constants + the pure aggregation rule (applyAggregation)
├── test.ts                # convex-test register() helper
├── react/
│   └── index.tsx          # optional ./react hooks (useUsage, useUsageList)
├── client/
│   ├── index.ts           # Metering class (consumer-facing API)
│   └── types.ts           # public TypeScript interfaces
└── component/
    ├── schema.ts           # sandboxed tables: meters, records, seen, rollups
    ├── convex.config.ts    # defineComponent("metering")
    ├── mutations.ts        # defineMeter, record, recordWithLimit, adjust, closePeriod,
    │                       #   reset, eraseSubject, pruneRecords, pruneSeen
    ├── queries.ts          # getMeter, listMeters, usage, listUsage(Page), listSubjectUsage(Page),
    │                       #   verify (optionally paginated)
    └── validators.ts       # shared validators (aggregation, recordResult, limitResult, …)
scripts/
├── check-documentation.mjs # `pnpm check:docs`: the README/llms.txt/docs/API.md/TSDoc contract (CI)
├── check-package-files.mjs # `pnpm check:package`: tarball contents + shipped links (run by lint)
├── check-package-contents.sh # tarball allowlist/denylist gate before publish (its harness
│                           #   test-check-package-contents.sh runs in the CI lint job)
├── generate-llms.mjs      # `pnpm generate:llms`: llms.txt sanity asserts
└── test-package.mjs       # `pnpm test:package`: installs the packed tarball in a temp consumer,
                           #   imports every entry point and strict-type-checks it (CI and the
                           #   publish `quality` job that `canary` and `release` need)
```

Sandboxed tables, no host tables touched:

- `meters`  — the definition (`aggregation` rule + display `unit`), unique per `(scope, key)`.
- `records` — append-only raw usage events (the audit trail; carries optional `actorRef`).
- `seen`    — the idempotency-key ledger, **separate from `records`** so pruning audit rows never
  re-opens a duplicate.
- `rollups` — the materialized per-`(meter, subject, period)` aggregate; the O(1) read and the
  billable truth (never pruned). `closedAt` freezes a billed period.

## Ownership boundary

**Component owns:**

- The four tables — meter definitions, raw records, the `seen` dedup ledger, materialized rollups
- The aggregation rule per meter (`sum` | `max` | `last`, locked once usage exists) and the rollup math
- Idempotent recording — dedup against `seen` survives `pruneRecords`
- Period-bounded accounting + period freeze (`closePeriod`); corrections (`adjust`); atomic
  enforcement (`recordWithLimit`); reconciliation (`verify`)
- Lifecycle — batched `reset`, GDPR `eraseSubject`, `pruneRecords` + `pruneSeen`
- Validation + server-sourced time

**Host owns:**

- The meter keys and what a unit means (a request, a GB, a seat)
- `subjectRef` / `actorRef` — opaque identity strings; the component never assumes their shape
- `period` — an opaque bucket string; the host owns the calendar/timezone, the component never parses dates
- **Pricing** — turning a period's usage into a bill happens in the host's own tables at the host's rate
- **Precision** — record integer minor-units (bytes, mills) for exact money; `sum` accumulates in f64
- Retention — driving `pruneRecords`/`pruneSeen` with cutoffs; rollups are never pruned
- Auth and authorization — who may define, record, adjust, close, reset, erase, or read

**Auth:** the component is completely auth-agnostic; the host gates every call. `subjectRef` is not
authenticated — a caller can read/write any subject's usage, so the host MUST verify ownership.

## Key design decisions

- **Idempotency is decoupled from record pruning (`seen` table):** dedup is checked against a dedicated
  `seen` ledger, not `records`, so `pruneRecords` deleting raw audit rows can never re-open a
  duplicate and double-count the billable rollup. `seen` has its own retention via `pruneSeen` — set
  its cutoff older than your longest delivery/retry window. (Earlier docs implied prune was
  consequence-free; with a shared dedup-on-records table it wasn't — this fixes it.)

- **Period freeze (`closePeriod`):** marks a `(meter, subject, period)` rollup `closedAt`; `record` /
  `adjust` / `recordWithLimit` into a frozen period throw `PERIOD_CLOSED`, so a late event can't
  silently restate an already-invoiced number. The duplicate check runs first, so a retry of an
  already-seen key still returns `duplicate`.

- **Signed corrections (`adjust`, sum-only):** refunds/credits/voids post a signed `delta` (may be
  negative) that appends a reversing record and re-folds. The rollup never goes negative
  (`ADJUST_BELOW_ZERO` otherwise); `verify` reconciles it while the full record history survives.

- **Atomic enforcement (`recordWithLimit`):** checks the projected rollup against a `limit` and records
  in one serializable mutation, closing the read-then-write race a host-side `usage()` → `record()`
  leaves open. Returns `limit_exceeded` without recording when it would cross.

- **Aggregation locked once usage exists (`AGGREGATION_LOCKED`):** `unit` may change; `aggregation`
  may not (switching `sum`→`max` mid-flight would leave the rollup computed under two rules). Define a
  new meter key instead.

- **Counters vs gauges:** `idempotencyKey` is meaningful only for `sum` counters; on a `max`/`last`
  gauge it throws `IDEMPOTENCY_NOT_SUPPORTED` (dedup-skipping a gauge reading is incoherent).

- **Records + rollups split:** raw `records` are the append-only audit trail; `rollups` are the O(1)
  per-period aggregate and the billable truth (never pruned). `verify` recomputes the rollup from the
  surviving records and flags drift (`consistent` compares values only and is complete only with the
  full record history; `recordsRemaining > 0` alone does not rule out partial pruning).

- **Write-side 256 cap, reads and erasure uncapped:** `defineMeter`, `record`, `recordWithLimit`
  and `adjust` reject a string argument longer than 256 UTF-16 code units (`.length`,
  `INVALID_ARGUMENT`), bounding row and index-key size. Queries and `closePeriod`/`reset`/
  `eraseSubject`/prune are deliberately uncapped so a host can still read and erase (GDPR) rows an
  older version stored with longer values; recording, adjusting or redefining (`defineMeter`) them
  throws.

- **`period` is a host-supplied opaque string:** the component never parses dates — locale/calendar-agnostic.

- **Lifecycle is bounded + self-rescheduling:** `reset` (one meter/period) and `eraseSubject` (GDPR,
  all meters/periods for a subject) delete in batches and self-reschedule; `reset` keeps the subject's
  `seen` keys so a late replay stays deduped rather than re-counting.

- **Metering is not a gate, a balance, or a raw aggregate** — distinct from a rate-limiter, a wallet,
  and a generic counter; those compose around it.

- **Fully typed, zero `v.any()`; server-sourced time.**

- **Optional `./react` front-tooling:** `useUsage` (a live "8,200 / 10,000 this period" meter — derives
  `remaining`/`fraction`/`exceeded` from an optional `limit`) and `useUsageList` wrap `useQuery` over the
  host's **re-exported** query refs — the component never owns the host `api`. `react` is an optional
  peer dep; the hooks are render-tested in jsdom at 100%. No-leak: only the caller's own usage metadata.

## Conventions

- Mutations in `mutations.ts`, queries in `queries.ts` (enforced by the `convexNode` preset of `@vllnt/eslint-config`).
- Explicit `args` + `returns` on every Convex function.
- Concrete typed args throughout — no `v.any()` dumps (none is needed here).
- 100% test coverage is BLOCKING (`vitest.config.mts` thresholds: statements, branches, functions, lines).
- Docs are a checked contract: `pnpm build && pnpm check:docs` must pass. It fails on a missing or
  reordered README section, an install line or first example below line 40, an untagged code block
  or `...` gap, a broken relative link or anchor, a public export without TSDoc / README API row /
  `docs/API.md` heading, a thrown error code missing from README "Errors and fixes" or `docs/API.md`
  "Error codes", a README/`docs/API.md` example that no longer type-checks against `dist/`, or drift
  in the shared Links, footer or `llms.txt` Ecosystem blocks.
- Runtime deps: only official `@convex-dev/*` + `@vllnt/*`.
- The pnpm release-age gate (`minimumReleaseAge`, `minimumReleaseAgeExclude`) lives in
  `pnpm-workspace.yaml`: pnpm 10 ignores it under `package.json` `pnpm`.
- Dependency updates are a manual pass under that 7-day gate; there is no update bot.
- CI and publish get pnpm through Corepack (`corepack enable`), pinned by `package.json`
  `packageManager`; every action in `ci.yml` and `publish.yml` is GitHub's own and pinned to a
  commit SHA.
- `pnpm test` and `pnpm test:coverage` run `pnpm typecheck:tests` (`tsconfig.test.json`, every test
  file in `src/` and `example/`) first.

## Repository policy

- Match surrounding code and make the smallest coherent change.
- Keep public APIs typed, validate trust boundaries, and never commit secrets.
- Use a feature branch, signed no-reply commits, and the repository's required checks.
- Update affected documentation in the same commit and grep stale values.

## Docs sync

| Changed | Update in the same commit |
|---------|--------------------------|
| Public API (defineMeter/record/recordWithLimit/adjust/closePeriod/reset/eraseSubject/prune*/getMeter/listMeters/usage/listUsage(Page)/listSubjectUsage(Page)/verify) | README `## API` table, `docs/API.md` heading per export, `llms.txt` context |
| Config options / defaults (`defaultScope`, `defaultPeriod`, aggregation, batch) | README `## Limits and gotchas`, `docs/API.md` `Metering` section |
| Schema / tables / indexes | this file (Architecture), `docs/API.md` |
| Error codes and messages | README `## Errors and fixes`, `docs/API.md` → `## Error codes` table |
| `peerDependencies.convex` version | `llms.txt` context line (`convex@^X.Y.Z`), `docs/API.md` Compatibility line, README `## Compatibility` |
| Aggregation / idempotency / period / adjust / rollup semantics | `docs/API.md`, Key design decisions above |
| Any change | `pnpm generate:llms`, then `pnpm build && pnpm check:docs` |
| Shipped docs (`README.md`, `CHANGELOG.md`, `llms.txt`, `docs/*.md`) | keep them in `package.json` `files`; `llms.txt` links shipped files as `./path` (`pnpm check:package`) |

Grep old values before committing (e.g. `git grep "1.36.1"` → must be empty).

## Generated code

- Every `**/_generated/**` file is owned exclusively by Convex CLI codegen, except the gitignored
  `example/convex/_generated/ai/` (fetched as described at the top of this file).
- Never create, edit, lint, or format generated files manually.
- Run `pnpm codegen` to regenerate them and commit the generated output unchanged.

## Foundation

This package follows @vllnt/typescript and @vllnt/eslint-config strictly. Never turn off a tsconfig flag, add a
local rule override or ignore, or use an inline eslint config to get green. A disable comment is for one line, names
the rule and gives a reason (`// eslint-disable-next-line <rule> -- <why>`). If a rule is wrong, fix it in
@vllnt/eslint-config. `pnpm lint` and `pnpm typecheck` pass with zero warnings.
