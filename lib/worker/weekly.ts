/**
 * The weekly snapshot worker (task 4.4, PROJECT-PLAN §4D). A Railway cron
 * service runs scripts/weekly-snapshots.ts every Monday 05:00 UTC (Sunday
 * 11pm Central in winter, midnight in summer): one snapshot per active watch
 * item, then exit.
 *
 * - Once a week: an item with a complete or partial weekly snapshot this week
 *   (weeks start Monday 00:00 UTC), or one still running, is skipped. A failed
 *   one doesn't count, so a re-run retries it.
 * - One item failing never stops the others.
 * - A spending cap for the week's runs (WEEKLY_RUN_CAP_USD, default $15) is
 *   shared across items: each snapshot gets at most what's left, up to its
 *   item's own weekly cap (WEEKLY_ITEM_CAP_USD, default $6). Below $1 left,
 *   the rest are skipped. Both count what this week's earlier weekly runs
 *   spent (task 4.9), so a run stopped by a deploy and retried, or a re-run by
 *   hand, can't spend the caps twice.
 * - Once an earlier snapshot exists, the new one is compared with its
 *   baselines (the most recent snapshot and the last two weekly ones; a
 *   change must hold against all of them, lib/snapshots/baselines.ts). The
 *   result goes on Run.stats.comparison, then afterSnapshot() makes its
 *   alerts (5.2).
 */
import type { PrismaClient, RunStatus } from "@/app/generated/prisma/client";
import { compareRuns, compareWithBaselines, runSnapshot, type RunSnapshotOptions, type RunSnapshotResult, type SnapshotStats } from "@/lib/snapshots";
import { afterSnapshot } from "@/lib/alerts";
import { failureHeadline, summarizeFailures, type FailureSummary } from "@/lib/pipeline/failures";
import { ACCOUNT_FAILURES } from "@/lib/pipeline/run";
import { providerErrorLabel, type ProviderErrorKind, type ProviderId } from "@/lib/answers";
import { providerLabel } from "@/lib/providers";
import { spentSoFar } from "./active-runs";

export const DEFAULT_RUN_CAP_USD = 15;
export const DEFAULT_ITEM_CAP_USD = 6;
/** Don't start a snapshot with less than this left under the run cap. */
export const MIN_ITEM_BUDGET_USD = 1;
/** A snapshot "running" longer than this was orphaned (the process died); it no longer blocks the week. */
export const STALE_RUNNING_MS = 3 * 60 * 60 * 1000;

/** Start of the week (Monday 00:00 UTC) that `now` falls in. */
export function weekStart(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return d;
}

export interface ExistingRun {
  id: string;
  status: RunStatus;
  startedAt: Date;
}

/** Why an item should be skipped this week, or null to run it. `runs` are this item's weekly runs since weekStart(now). */
export function weeklySkipReason(runs: ExistingRun[], now: Date): string | null {
  const since = weekStart(now).getTime();
  for (const r of runs) {
    if (r.startedAt.getTime() < since) continue;
    if (r.status === "complete" || r.status === "partial") return `already has a ${r.status} snapshot this week (${r.id})`;
    if (r.status === "running" && now.getTime() - r.startedAt.getTime() < STALE_RUNNING_MS) return `a snapshot is still running (${r.id})`;
  }
  return null;
}

/** Positive dollar amount from an env var, or the default. */
export function capFromEnv(value: string | undefined, fallback: number): number {
  if (value == null || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Spending cap must be a positive number of dollars, got "${value}"`);
  return n;
}

export interface ItemOutcome {
  watchItemId: string;
  name: string;
  outcome: "ran" | "skipped" | "failed";
  reason?: string;
  runId?: string;
  status?: RunStatus;
  questions?: number;
  calls?: number;
  failedCalls?: number;
  /** Which AIs' calls failed and why, when any did (lib/pipeline/failures.ts). */
  failures?: FailureSummary;
  costUsd?: number;
  held?: number;
  noisy?: number;
  stoppedAtCapUsd?: number;
  comparedWith?: string;
  swings?: number;
  /** Earlier snapshots the swings held against (see lib/snapshots/baselines.ts). */
  baselines?: number;
  error?: unknown;
}

export interface WeeklyOptions {
  now?: Date;
  runCapUsd?: number;
  itemCapUsd?: number;
  /** Swappable for tests. */
  snapshot?: (db: PrismaClient, watchItemId: string, options: RunSnapshotOptions) => Promise<RunSnapshotResult>;
  compare?: typeof compareRuns;
  alerts?: typeof afterSnapshot;
  snapshotOptions?: Omit<RunSnapshotOptions, "kind" | "maxCostUsd">;
  log?: (line: string) => void;
}

export interface WeeklyResult {
  items: ItemOutcome[];
  /** What this run spent. */
  costUsd: number;
  /** What this week's earlier weekly runs spent, counted against both caps. */
  earlierUsd: number;
  runCapUsd: number;
}

/** Cost of this week's weekly runs so far, in total and per item. A run with no stored cost (stopped, or still running) counts its answers. */
export async function weeklySpend(db: PrismaClient, now: Date): Promise<{ total: number; byItem: Map<string, number> }> {
  const runs = await db.run.findMany({ where: { kind: "weekly", startedAt: { gte: weekStart(now) } }, select: { id: true, watchItemId: true, costUsd: true } });
  const byItem = new Map<string, number>();
  let total = 0;
  for (const r of runs) {
    const cost = r.costUsd ?? (await spentSoFar(db, r.id));
    total += cost;
    if (r.watchItemId) byItem.set(r.watchItemId, (byItem.get(r.watchItemId) ?? 0) + cost);
  }
  return { total, byItem };
}

/** What this item's weekly runs started since `since` spent: stored cost, or their answers and extractions. */
async function spentSince(db: PrismaClient, watchItemId: string, since: Date): Promise<number> {
  const runs = await db.run.findMany({ where: { watchItemId, kind: "weekly", startedAt: { gte: since } }, select: { id: true, costUsd: true } });
  let total = 0;
  for (const r of runs) total += r.costUsd ?? (await spentSoFar(db, r.id));
  return total;
}

export async function runWeekly(db: PrismaClient, options: WeeklyOptions = {}): Promise<WeeklyResult> {
  const now = options.now ?? new Date();
  const runCapUsd = options.runCapUsd ?? DEFAULT_RUN_CAP_USD;
  const itemCapUsd = options.itemCapUsd ?? DEFAULT_ITEM_CAP_USD;
  const snapshot = options.snapshot ?? runSnapshot;
  const compare = options.compare ?? compareRuns;
  const log = options.log ?? (() => {});

  const items = await db.watchItem.findMany({
    where: { active: true, retiredAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  const since = weekStart(now);
  const outcomes: ItemOutcome[] = [];
  const earlier = await weeklySpend(db, now);
  if (earlier.total > 0) log(`Earlier weekly runs this week spent $${earlier.total.toFixed(2)}; it counts against the caps.`);
  let spent = 0;

  for (const item of items) {
    const existing = await db.run.findMany({
      where: { watchItemId: item.id, kind: "weekly", startedAt: { gte: since } },
      select: { id: true, status: true, startedAt: true },
    });
    const skip = weeklySkipReason(existing, now);
    if (skip) {
      outcomes.push({ watchItemId: item.id, name: item.name, outcome: "skipped", reason: skip });
      log(`${item.name}: skipped, ${skip}`);
      continue;
    }
    const runLeft = runCapUsd - earlier.total - spent;
    if (runLeft < MIN_ITEM_BUDGET_USD) {
      const reason = `run spending cap $${runCapUsd} reached ($${(earlier.total + spent).toFixed(2)} spent this week)`;
      outcomes.push({ watchItemId: item.id, name: item.name, outcome: "skipped", reason });
      log(`${item.name}: skipped, ${reason}`);
      continue;
    }
    const itemSpent = earlier.byItem.get(item.id) ?? 0;
    const itemLeft = itemCapUsd - itemSpent;
    if (itemLeft < MIN_ITEM_BUDGET_USD) {
      const reason = `item spending cap $${itemCapUsd} reached ($${itemSpent.toFixed(2)} spent this week)`;
      outcomes.push({ watchItemId: item.id, name: item.name, outcome: "skipped", reason });
      log(`${item.name}: skipped, ${reason}`);
      continue;
    }

    const itemStarted = new Date();
    let calls = 0;
    let failedCalls = 0;
    try {
      const result = await snapshot(db, item.id, {
        ...options.snapshotOptions,
        kind: "weekly",
        maxCostUsd: Math.min(itemLeft, runLeft),
        note: "weekly worker",
        onAnswer: (e) => {
          calls++;
          if (!e.ok) failedCalls++;
          options.snapshotOptions?.onAnswer?.(e);
        },
      });
      spent += result.costUsd;
      const outcome = summarize(item, result, calls, failedCalls);

      // Compare against this item's earlier snapshots, when there are any.
      let stats: SnapshotStats = result.stats;
      try {
        const comparison = await compareWithBaselines(db, item.id, result.runId, { before: itemStarted, compare });
        if (comparison) {
          stats = { ...stats, comparison };
          outcome.comparedWith = comparison.againstRunId;
          outcome.swings = comparison.swings.length;
          outcome.baselines = comparison.confirmedAgainst.length;
        }
      } catch (err) {
        outcome.error = err;
        log(`${item.name}: comparison failed: ${String(err)}`);
      }
      const note = `weekly worker: ${calls} calls, ${failedCalls} failed${result.stats.stoppedAtCapUsd ? `, stopped at $${result.stats.stoppedAtCapUsd} cap` : ""}`;
      await db.run.update({ where: { id: result.runId }, data: { stats: JSON.parse(JSON.stringify(stats)), note } });
      await (options.alerts ?? afterSnapshot)(db, result.runId, { log: (l) => log(`${item.name}: ${l}`) });
      outcomes.push(outcome);
      log(summaryLine(outcome));
    } catch (err) {
      // What the failed snapshot spent still counts against the run cap for
      // the items after it (task 6.6, code review M3).
      const lost = await spentSince(db, item.id, itemStarted).catch(() => 0);
      spent += lost;
      // runSnapshot marks a run failed when its questions fail; anything that threw later leaves it "running".
      await db.run
        .updateMany({
          where: { watchItemId: item.id, kind: "weekly", status: "running", startedAt: { gte: itemStarted } },
          data: { status: "failed", finishedAt: new Date(), note: `weekly worker: ${String(err)}`.slice(0, 1000) },
        })
        .catch(() => {});
      const outcome: ItemOutcome = { watchItemId: item.id, name: item.name, outcome: "failed", reason: String(err), calls, failedCalls, costUsd: lost, error: err };
      outcomes.push(outcome);
      log(`${item.name}: FAILED after ${calls} calls: ${String(err)}`);
    }
  }
  return { items: outcomes, costUsd: spent, earlierUsd: earlier.total, runCapUsd };
}

function summarize(item: { id: string; name: string }, result: RunSnapshotResult, calls: number, failedCalls: number): ItemOutcome {
  const totals = Object.values(result.stats.agreement.totals);
  const failures = summarizeFailures(result.pipeline.answers);
  return {
    ...(failures.headline ? { failures } : {}),
    watchItemId: item.id,
    name: item.name,
    outcome: "ran",
    runId: result.runId,
    status: result.pipeline.status,
    questions: new Set(result.pipeline.answers.map((a) => a.question)).size,
    calls,
    failedCalls,
    costUsd: result.costUsd,
    held: totals.reduce((n, t) => n + t.held, 0),
    noisy: totals.reduce((n, t) => n + t.noisy, 0),
    stoppedAtCapUsd: result.stats.stoppedAtCapUsd,
  };
}

/** One line per item for the logs. */
export function summaryLine(o: ItemOutcome): string {
  if (o.outcome !== "ran") return `${o.name}: ${o.outcome}${o.reason ? `, ${o.reason}` : ""}`;
  return [
    `${o.name}: ${o.status} (run ${o.runId})`,
    `${o.questions} questions`,
    `${o.calls} calls`,
    `${o.failedCalls} failed`,
    `$${(o.costUsd ?? 0).toFixed(2)}`,
    `${o.held} held / ${o.noisy} noisy`,
    o.comparedWith ? `${o.swings} swings vs ${o.comparedWith}${(o.baselines ?? 1) > 1 ? ` (held against ${o.baselines} snapshots)` : ""}` : "first snapshot, nothing to compare",
    ...(o.stoppedAtCapUsd ? [`STOPPED at $${o.stoppedAtCapUsd} cap`] : []),
    ...(o.failures ? [o.failures.headline] : []),
  ].join(", ");
}

/** One error report for the Error Reporter (the script passes it to reportError). */
export interface WeeklyReport {
  level: "error" | "warning";
  message: string;
  context: Record<string, unknown>;
  rawError?: unknown;
}

/** An AI whose account refused calls (out of credits, bad key) in one or more of this run's snapshots. */
export interface ProviderOutage {
  provider: ProviderId;
  kind: ProviderErrorKind;
  items: { watchItemId: string; name: string; runId?: string; failed: number; of: number }[];
  /** The provider's own words, from the first snapshot it failed in. */
  sample: string;
}

/** The account-level kind behind an AI's failures in one snapshot, if any (the more frequent, when both). */
function accountKind(kinds: Record<string, number>): ProviderErrorKind | null {
  const hits = Object.entries(kinds).filter(([k]) => ACCOUNT_FAILURES.has(k as ProviderErrorKind));
  if (!hits.length) return null;
  return hits.sort((a, b) => b[1] - a[1])[0][0] as ProviderErrorKind;
}

/** AIs refused at the account level, grouped across snapshots: one outage per AI and kind. */
export function providerOutages(items: ItemOutcome[]): ProviderOutage[] {
  const byKey = new Map<string, ProviderOutage>();
  for (const item of items) {
    for (const p of item.failures?.providers ?? []) {
      const kind = accountKind(p.kinds);
      if (!kind) continue;
      const key = `${p.provider}:${kind}`;
      const outage = byKey.get(key) ?? { provider: p.provider, kind, items: [], sample: p.sample };
      byKey.set(key, outage);
      outage.items.push({ watchItemId: item.watchItemId, name: item.name, runId: item.runId, failed: p.failed, of: p.of });
    }
  }
  return [...byKey.values()];
}

/**
 * What the worker reports. An AI out of credits (or with a bad key) fails in
 * every snapshot, so it gets one report naming the AI and the cause, worded
 * the same every week so the Error Reporter files repeats together; the Nov 29,
 * 2026 Grok outage came in as three warnings, one per topic. A snapshot is
 * reported on its own only for anything else: another AI's failures, failed
 * extractions, the spending cap, a failed comparison or a failed snapshot.
 */
export function weeklyReports(items: ItemOutcome[]): WeeklyReport[] {
  const reports: WeeklyReport[] = [];
  const outages = providerOutages(items);
  const ran = items.filter((i) => i.outcome === "ran").length;
  for (const o of outages) {
    reports.push({
      level: "warning",
      message: `Weekly snapshots missing ${providerLabel(o.provider)}: ${providerErrorLabel(o.kind)}`,
      context: { provider: o.provider, kind: o.kind, snapshots: `${o.items.length} of ${ran}`, items: o.items, sample: o.sample },
    });
  }
  const outageProviders = (watchItemId: string) =>
    new Set(outages.filter((o) => o.items.some((i) => i.watchItemId === watchItemId)).map((o) => o.provider));

  for (const item of items) {
    if (item.outcome === "failed") {
      reports.push({
        level: "error",
        message: `Weekly snapshot failed for ${item.name}: ${item.reason ?? "unknown error"}`,
        rawError: item.error,
        context: { watchItemId: item.watchItemId, calls: item.calls, failedCalls: item.failedCalls },
      });
    } else if (item.outcome === "ran") {
      const covered = outageProviders(item.watchItemId);
      const rest = (item.failures?.providers ?? []).filter((p) => !covered.has(p.provider));
      const extractionFailed = item.failures?.extractionFailed ?? 0;
      const headline = failureHeadline(rest, extractionFailed);
      // Not complete, yet nothing to show for it: still worth a look.
      const unexplained = item.status !== "complete" && !headline && covered.size === 0;
      if (!headline && !unexplained && !item.stoppedAtCapUsd && !item.error) continue;
      const missing = covered.size ? ` (${[...covered].map(providerLabel).join(", ")} reported separately)` : "";
      reports.push({
        level: "warning",
        message: `Weekly snapshot for ${item.name} finished ${item.status}${item.stoppedAtCapUsd ? ` (stopped at $${item.stoppedAtCapUsd} cap)` : ""}${headline ? `: ${headline}` : ""}${missing}${item.error ? `; comparison failed: ${String(item.error)}` : ""}`,
        rawError: item.error,
        context: {
          watchItemId: item.watchItemId,
          runId: item.runId,
          calls: item.calls,
          failedCalls: item.failedCalls,
          costUsd: item.costUsd,
          ...(item.failures ? { failures: item.failures.providers, extractionFailed, extractionSample: item.failures.extractionSample } : {}),
        },
      });
    } else if (item.reason?.startsWith("run spending cap")) {
      reports.push({ level: "warning", message: `Weekly snapshot skipped for ${item.name}: ${item.reason}`, context: { watchItemId: item.watchItemId } });
    }
  }
  return reports;
}
