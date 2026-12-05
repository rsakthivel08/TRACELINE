import type { IncidentBundle } from '../types/incident';
import { buildArtifactFile } from '../utils/artifactParser';

export function createBlankIncident(index: number): IncidentBundle {
  return {
    id: `INC-${500 + index}`,
    title: 'New Uploaded Incident',
    service: 'custom-service',
    severity: 'high',
    createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    status: 'open',
    artifacts: [],
    chatHistory: [],
  };
}

export function getPresetIncidents(): IncidentBundle[] {
  return [
    {
      id: 'INC-428',
      title: 'Gateway memory climbs to the container limit during traffic from unseen IPs',
      service: 'edge-gateway',
      severity: 'critical',
      createdAt: '2026-11-29 02:15 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'edge-gateway.log',
          `2026-11-29T02:00:00.000Z INFO  [gateway] edge-gateway started rate_limit=20 burst, 5 req/s per client ip, memory_budget=192MB
2026-11-29T02:00:59.000Z INFO  [gateway] minute=0 requests=480 rejected=0 tracked_keys=60 heap_used=7MB
2026-11-29T02:01:59.000Z INFO  [gateway] minute=1 requests=480 rejected=0 tracked_keys=60 heap_used=7MB
2026-11-29T02:02:59.000Z INFO  [gateway] minute=2 requests=480 rejected=0 tracked_keys=60 heap_used=7MB
2026-11-29T02:03:59.000Z INFO  [gateway] minute=3 requests=480 rejected=0 tracked_keys=60 heap_used=7MB
2026-11-29T02:04:00.000Z WARN  [gateway] request volume from previously unseen client ips rising sharply
2026-11-29T02:04:59.000Z INFO  [gateway] minute=4 requests=110480 rejected=0 tracked_keys=110061 heap_used=21MB
2026-11-29T02:05:59.000Z INFO  [gateway] minute=5 requests=110480 rejected=0 tracked_keys=220062 heap_used=36MB
2026-11-29T02:06:59.000Z INFO  [gateway] minute=6 requests=110480 rejected=0 tracked_keys=330063 heap_used=53MB
2026-11-29T02:07:59.000Z INFO  [gateway] minute=7 requests=110480 rejected=0 tracked_keys=440064 heap_used=64MB
2026-11-29T02:08:59.000Z INFO  [gateway] minute=8 requests=110480 rejected=0 tracked_keys=550065 heap_used=89MB
2026-11-29T02:09:59.000Z INFO  [gateway] minute=9 requests=110480 rejected=0 tracked_keys=660066 heap_used=100MB
2026-11-29T02:10:59.000Z INFO  [gateway] minute=10 requests=110480 rejected=0 tracked_keys=770067 heap_used=112MB
2026-11-29T02:11:59.000Z INFO  [gateway] minute=11 requests=110480 rejected=0 tracked_keys=880068 heap_used=124MB
2026-11-29T02:11:59.000Z WARN  [mem-monitor] heap_used=124MB is 65% of the 192MB budget and still climbing
2026-11-29T02:12:59.000Z INFO  [gateway] minute=12 requests=110480 rejected=0 tracked_keys=990069 heap_used=137MB
2026-11-29T02:13:59.000Z INFO  [gateway] minute=13 requests=110480 rejected=0 tracked_keys=1100070 heap_used=177MB
2026-11-29T02:13:59.000Z ERROR [mem-monitor] heap_used=177MB is 92% of the 192MB budget; gc pauses expected
2026-11-29T02:14:59.000Z INFO  [gateway] minute=14 requests=110480 rejected=0 tracked_keys=1210071 heap_used=189MB
2026-11-29T02:15:59.000Z INFO  [gateway] minute=15 requests=110480 rejected=0 tracked_keys=1320072 heap_used=201MB
2026-11-29T02:15:59.000Z ERROR [mem-monitor] heap_used=201MB exceeded the 192MB budget; a container with this limit would be OOM-killed now
2026-11-29T02:15:59.000Z INFO  [harness] stopping simulation at minute 15; baseline heap before traffic was 7MB`,
          'logs'
        ),
        buildArtifactFile(
          'edge-gateway-metrics.csv',
          `minute,requests,rejected,tracked_keys,heap_used_mb
02:00,480,0,60,7
02:01,480,0,60,7
02:02,480,0,60,7
02:03,480,0,60,7
02:04,110480,0,110061,21
02:05,110480,0,220062,36
02:06,110480,0,330063,53
02:07,110480,0,440064,64
02:08,110480,0,550065,89
02:09,110480,0,660066,100
02:10,110480,0,770067,112
02:11,110480,0,880068,124
02:12,110480,0,990069,137
02:13,110480,0,1100070,177
02:14,110480,0,1210071,189
02:15,110480,0,1320072,201
`,
          'metrics'
        ),
        buildArtifactFile(
          'rateLimiter.ts',
          `export interface Clock {
  now(): number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private capacity = 20,
    private refillPerSec = 5,
    private clock: Clock = { now: () => Date.now() }
  ) {}

  get trackedKeys(): number {
    return this.buckets.size;
  }

  allow(key: string): boolean {
    const now = this.clock.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAt: now };
      this.buckets.set(key, bucket);
    }
    const elapsedSec = (now - bucket.updatedAt) / 1000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSec);
    bucket.updatedAt = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }
    return false;
  }
}
`,
          'code'
        ),
        buildArtifactFile(
          'rate-limiter-runbook.md',
          `# Runbook: In-memory per-client state in the edge gateway

(Sample guideline written for testing Traceline - not a record of a real past incident.)

## Principles
- Any map keyed by client identity (ip, api key, session) must have a bounded size. Clients you will never see again must not stay in memory.
- A token bucket that has been idle long enough to refill completely behaves exactly like a brand-new bucket, so it is safe to forget it.
- Track the size of every per-client map as a metric and alert when it grows without a matching rise in legitimate users.

## Verification checklist
1. Create many unique keys, advance the clock past the refill window, and confirm the tracked key count falls back to near zero.
2. Confirm a client that is still being rate limited stays limited after cleanup runs.
`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
    {
      id: 'INC-429',
      title: 'Finance audit: 16 subscriptions skipped February and bill on the wrong day',
      service: 'billing-subscriptions',
      severity: 'high',
      createdAt: '2026-07-01 06:00 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'billing-subscriptions.log',
          `2026-02-01T00:05:00.000Z INFO  [renewal-job] nightly renewal job started, 28 active monthly subscriptions
2026-02-01T00:05:00.000Z INFO  [renewal-job] day=2026-02-01 due=2 charged=2 total_cents=6800
2026-02-10T00:05:00.000Z INFO  [renewal-job] day=2026-02-10 due=2 charged=2 total_cents=12800
2026-02-15T00:05:00.000Z INFO  [renewal-job] day=2026-02-15 due=2 charged=2 total_cents=4800
2026-02-28T00:05:00.000Z INFO  [renewal-job] day=2026-02-28 due=6 charged=6 total_cents=34400
2026-03-01T00:05:00.000Z INFO  [renewal-job] day=2026-03-01 due=6 charged=6 total_cents=26400
2026-03-02T00:05:00.000Z INFO  [renewal-job] day=2026-03-02 due=6 charged=6 total_cents=24400
2026-03-03T00:05:00.000Z INFO  [renewal-job] day=2026-03-03 due=6 charged=6 total_cents=34400
2026-03-10T00:05:00.000Z INFO  [renewal-job] day=2026-03-10 due=2 charged=2 total_cents=12800
2026-03-15T00:05:00.000Z INFO  [renewal-job] day=2026-03-15 due=2 charged=2 total_cents=4800
2026-03-28T00:05:00.000Z INFO  [renewal-job] day=2026-03-28 due=6 charged=6 total_cents=34400
2026-04-01T00:05:00.000Z INFO  [renewal-job] day=2026-04-01 due=6 charged=6 total_cents=26400
2026-04-02T00:05:00.000Z INFO  [renewal-job] day=2026-04-02 due=6 charged=6 total_cents=24400
2026-04-03T00:05:00.000Z INFO  [renewal-job] day=2026-04-03 due=6 charged=6 total_cents=34400
2026-04-10T00:05:00.000Z INFO  [renewal-job] day=2026-04-10 due=2 charged=2 total_cents=12800
2026-04-15T00:05:00.000Z INFO  [renewal-job] day=2026-04-15 due=2 charged=2 total_cents=4800
2026-04-28T00:05:00.000Z INFO  [renewal-job] day=2026-04-28 due=6 charged=6 total_cents=34400
2026-05-01T00:05:00.000Z INFO  [renewal-job] day=2026-05-01 due=6 charged=6 total_cents=26400
2026-05-02T00:05:00.000Z INFO  [renewal-job] day=2026-05-02 due=6 charged=6 total_cents=24400
2026-05-03T00:05:00.000Z INFO  [renewal-job] day=2026-05-03 due=6 charged=6 total_cents=34400
2026-05-10T00:05:00.000Z INFO  [renewal-job] day=2026-05-10 due=2 charged=2 total_cents=12800
2026-05-15T00:05:00.000Z INFO  [renewal-job] day=2026-05-15 due=2 charged=2 total_cents=4800
2026-05-28T00:05:00.000Z INFO  [renewal-job] day=2026-05-28 due=6 charged=6 total_cents=34400
2026-06-01T00:05:00.000Z INFO  [renewal-job] day=2026-06-01 due=6 charged=6 total_cents=26400
2026-06-02T00:05:00.000Z INFO  [renewal-job] day=2026-06-02 due=6 charged=6 total_cents=24400
2026-06-03T00:05:00.000Z INFO  [renewal-job] day=2026-06-03 due=6 charged=6 total_cents=34400
2026-06-10T00:05:00.000Z INFO  [renewal-job] day=2026-06-10 due=2 charged=2 total_cents=12800
2026-06-15T00:05:00.000Z INFO  [renewal-job] day=2026-06-15 due=2 charged=2 total_cents=4800
2026-06-28T00:05:00.000Z INFO  [renewal-job] day=2026-06-28 due=6 charged=6 total_cents=34400
2026-07-01T06:00:00.000Z INFO  [audit] monthly renewal audit started (expected = same day-of-month each month, clamped to month length)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1013 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1014 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1015 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1016 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1017 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1018 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1019 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1020 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1021 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1022 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1023 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1024 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1025 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1026 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1027 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z ERROR [audit] sub_1028 no renewal charged in 2026-02 (expected 2026-02-28)
2026-07-01T06:00:00.000Z WARN  [audit] sub_1013 renewal off schedule: charged 2026-03-01, expected 2026-03-29
2026-07-01T06:00:00.000Z WARN  [audit] sub_1014 renewal off schedule: charged 2026-03-01, expected 2026-03-29
2026-07-01T06:00:00.000Z WARN  [audit] sub_1015 renewal off schedule: charged 2026-03-01, expected 2026-03-29
2026-07-01T06:00:00.000Z WARN  [audit] sub_1016 renewal off schedule: charged 2026-03-01, expected 2026-03-29
2026-07-01T06:00:00.000Z WARN  [audit] sub_1017 renewal off schedule: charged 2026-03-02, expected 2026-03-30
2026-07-01T06:00:00.000Z WARN  [audit] sub_1018 renewal off schedule: charged 2026-03-02, expected 2026-03-30
2026-07-01T06:00:00.000Z WARN  [audit] sub_1019 renewal off schedule: charged 2026-03-02, expected 2026-03-30
2026-07-01T06:00:00.000Z WARN  [audit] sub_1020 renewal off schedule: charged 2026-03-02, expected 2026-03-30
2026-07-01T06:00:00.000Z WARN  [audit] sub_1021 renewal off schedule: charged 2026-03-02, expected 2026-03-30
2026-07-01T06:00:00.000Z WARN  [audit] sub_1022 renewal off schedule: charged 2026-03-02, expected 2026-03-30
2026-07-01T06:00:00.000Z WARN  [audit] sub_1023 renewal off schedule: charged 2026-03-03, expected 2026-03-31
2026-07-01T06:00:00.000Z WARN  [audit] sub_1024 renewal off schedule: charged 2026-03-03, expected 2026-03-31
2026-07-01T06:00:00.000Z WARN  [audit] sub_1025 renewal off schedule: charged 2026-03-03, expected 2026-03-31
2026-07-01T06:00:00.000Z WARN  [audit] sub_1026 renewal off schedule: charged 2026-03-03, expected 2026-03-31
2026-07-01T06:00:00.000Z WARN  [audit] sub_1027 renewal off schedule: charged 2026-03-03, expected 2026-03-31
2026-07-01T06:00:00.000Z WARN  [audit] sub_1028 renewal off schedule: charged 2026-03-03, expected 2026-03-31
2026-07-01T06:00:00.000Z ERROR [audit] audit failed: 16 subscriptions skipped a billing month, 16 subscriptions billed on the wrong day (16 missed renewals Feb-Jun)
`,
          'logs'
        ),
        buildArtifactFile(
          'billing-metrics.csv',
          `month,expected_renewals,charged_renewals,missed_renewals,off_schedule_renewals
2026-02,28,12,16,0
2026-03,28,28,0,16
2026-04,28,28,0,16
2026-05,28,28,0,16
2026-06,28,28,0,16
`,
          'metrics'
        ),
        buildArtifactFile(
          'renewal.ts',
          `export type Plan = 'monthly' | 'annual';

export interface Subscription {
  id: string;
  customerId: string;
  plan: Plan;
  startedOn: string;
  amountCents: number;
}

export function nextRenewal(current: Date, plan: Plan): Date {
  const next = new Date(current.getTime());
  if (plan === 'monthly') {
    next.setUTCMonth(next.getUTCMonth() + 1);
  } else {
    next.setUTCFullYear(next.getUTCFullYear() + 1);
  }
  return next;
}

export function renewalSchedule(startedOn: string, plan: Plan, count: number): Date[] {
  const dates: Date[] = [];
  let current = new Date(\`\${startedOn}T00:00:00Z\`);
  for (let i = 0; i < count; i++) {
    current = nextRenewal(current, plan);
    dates.push(current);
  }
  return dates;
}

export function isRenewalDue(sub: Subscription, isoDay: string): boolean {
  return renewalSchedule(sub.startedOn, sub.plan, 36).some(
    (d) => d.toISOString().slice(0, 10) === isoDay
  );
}
`,
          'code'
        ),
        buildArtifactFile(
          'renewal-runbook.md',
          `# Runbook: Subscription renewal dates

(Sample guideline written for testing Traceline - not a record of a real past incident.)

## Principles
- A subscription renews on its anchor day-of-month. In shorter months it renews on the last day of that month, and returns to the anchor day afterwards.
- Never derive the next renewal date from the previous renewal date alone, because any one-off adjustment then carries forward forever. Derive every renewal from the original start date.
- Do date arithmetic in UTC and compare calendar dates, not timestamps.

## Verification checklist
1. A monthly subscription started on 31 January renews on 28 February (non-leap year), then 31 March, 30 April and 31 May.
2. A monthly subscription started on 15 January renews on the 15th every month.
3. Run the nightly audit for a full quarter and confirm no billing month is skipped.
`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
    {
      id: 'INC-430',
      title: 'Nightly orders export is missing rows compared with the orders table',
      service: 'orders-export',
      severity: 'high',
      createdAt: '2026-11-30 01:04 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'orders-export.log',
          `2026-11-30T01:00:00.000Z INFO  [export] nightly orders export started for 2026-11-29 (source table has 3000 rows)
2026-11-30T01:01:00.000Z INFO  [export] page_size=50 finished pages=56 rows_exported=2763
2026-11-30T01:01:00.000Z ERROR [reconcile] page_size=50 export has 2763 rows but orders table has 3000 (missing 237, 7.9%)
2026-11-30T01:01:00.000Z WARN  [reconcile] page_size=50 first missing orders: id=2287@1795960801 id=2288@1795960801 id=2289@1795960801
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=1 rows=100 first_created_at=1795910412 last_created_at=1795914497
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=2 rows=100 first_created_at=1795914504 last_created_at=1795918106
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=3 rows=100 first_created_at=1795918115 last_created_at=1795921932
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=4 rows=100 first_created_at=1795921949 last_created_at=1795925010
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=5 rows=100 first_created_at=1795925085 last_created_at=1795928383
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=6 rows=100 first_created_at=1795928418 last_created_at=1795932795
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=7 rows=100 first_created_at=1795932876 last_created_at=1795936996
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=8 rows=100 first_created_at=1795936998 last_created_at=1795941129
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=9 rows=100 first_created_at=1795941171 last_created_at=1795944322
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=10 rows=100 first_created_at=1795944359 last_created_at=1795948342
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=11 rows=100 first_created_at=1795948445 last_created_at=1795951932
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=12 rows=100 first_created_at=1795951938 last_created_at=1795956003
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=13 rows=100 first_created_at=1795956045 last_created_at=1795959948
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=14 rows=100 first_created_at=1795959956 last_created_at=1795960802
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=15 rows=100 first_created_at=1795960803 last_created_at=1795960806
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=16 rows=100 first_created_at=1795960807 last_created_at=1795960810
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=17 rows=100 first_created_at=1795960811 last_created_at=1795960814
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=18 rows=100 first_created_at=1795960815 last_created_at=1795960818
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=19 rows=100 first_created_at=1795960819 last_created_at=1795963668
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=20 rows=100 first_created_at=1795963780 last_created_at=1795967198
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=21 rows=100 first_created_at=1795967211 last_created_at=1795971465
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=22 rows=100 first_created_at=1795971498 last_created_at=1795971600
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=23 rows=100 first_created_at=1795971666 last_created_at=1795975703
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=24 rows=100 first_created_at=1795975750 last_created_at=1795980222
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=25 rows=100 first_created_at=1795980236 last_created_at=1795984062
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=26 rows=100 first_created_at=1795984091 last_created_at=1795987293
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=27 rows=100 first_created_at=1795987301 last_created_at=1795990840
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=28 rows=100 first_created_at=1795990841 last_created_at=1795994388
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 page=29 rows=63 first_created_at=1795994412 last_created_at=1795996744
2026-11-30T01:02:00.000Z INFO  [export] page_size=100 finished pages=58 rows_exported=2863
2026-11-30T01:02:00.000Z ERROR [reconcile] page_size=100 export has 2863 rows but orders table has 3000 (missing 137, 4.6%)
2026-11-30T01:02:00.000Z WARN  [reconcile] page_size=100 first missing orders: id=2337@1795960802 id=2338@1795960802 id=2339@1795960802
2026-11-30T01:03:00.000Z INFO  [export] page_size=200 finished pages=15 rows_exported=2863
2026-11-30T01:03:00.000Z ERROR [reconcile] page_size=200 export has 2863 rows but orders table has 3000 (missing 137, 4.6%)
2026-11-30T01:03:00.000Z WARN  [reconcile] page_size=200 first missing orders: id=2337@1795960802 id=2338@1795960802 id=2339@1795960802
2026-11-30T01:04:00.000Z INFO  [export] page_size=500 finished pages=6 rows_exported=2976
2026-11-30T01:04:00.000Z ERROR [reconcile] page_size=500 export has 2976 rows but orders table has 3000 (missing 24, 0.8%)
2026-11-30T01:04:00.000Z WARN  [reconcile] page_size=500 first missing orders: id=2437@1795960806 id=2438@1795960806 id=2439@1795960806
`,
          'logs'
        ),
        buildArtifactFile(
          'orders-export-metrics.csv',
          `run,page_size,pages,rows_exported,orders_in_table,missing_rows,missing_pct
export-50,50,56,2763,3000,237,7.90
export-100,100,58,2863,3000,137,4.57
export-200,200,15,2863,3000,137,4.57
export-500,500,6,2976,3000,24,0.80
`,
          'metrics'
        ),
        buildArtifactFile(
          'exportOrders.ts',
          `export interface Order {
  id: number;
  createdAt: number;
  totalCents: number;
}

export interface OrderStore {
  fetchPage(afterCreatedAt: number | null, limit: number, afterId?: number): Promise<Order[]>;
}

export async function exportAllOrders(store: OrderStore, pageSize = 100): Promise<Order[]> {
  const exported: Order[] = [];
  let cursor: number | null = null;

  while (true) {
    const page = await store.fetchPage(cursor, pageSize);
    if (page.length === 0) break;
    exported.push(...page);
    cursor = page[page.length - 1].createdAt;
    if (page.length < pageSize) break;
  }

  return exported;
}
`,
          'code'
        ),
        buildArtifactFile(
          'export-runbook.md',
          `# Runbook: Paginated data exports

(Sample guideline written for testing Traceline - not a record of a real past incident.)

## Principles
- When paging through a table, the cursor must identify one exact row position. A column that can repeat, such as a timestamp, is not enough on its own: add the unique id as a tie-breaker.
- Sort by the same columns the cursor uses, and always include the id in the sort.
- Every export run must compare its row count with a COUNT(*) of the source and fail loudly on any difference.

## Verification checklist
1. Export a table where many rows share one timestamp across a page boundary and confirm every row appears exactly once.
2. Repeat with several page sizes, including a size smaller than the largest group of identical timestamps.
`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
    {
      id: 'INC-431',
      title: 'Daily ledger close blocked: settlement totals differ from the bank file by cents',
      service: 'settlement-service',
      severity: 'high',
      createdAt: '2026-11-29 23:50 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'settlement.log',
          `2026-11-22T23:50:00.000Z INFO  [settlement] nightly settlement run started; comparing computed batches with the bank settlement file
2026-11-23T23:50:00.000Z WARN  [reconcile] date=2026-11-23 batch=1 payments=203 our_net=17521.32 bank_net=17521.34 diff=-0.02
2026-11-23T23:50:00.000Z WARN  [reconcile] date=2026-11-23 batch=2 payments=378 our_net=34599.11 bank_net=34599.10 diff=0.01
2026-11-23T23:50:00.000Z WARN  [reconcile] date=2026-11-23 batch=3 payments=71 our_net=6236.14 bank_net=6236.10 diff=0.04
2026-11-23T23:50:00.000Z WARN  [reconcile] date=2026-11-23 batch=4 payments=335 our_net=29490.50 bank_net=29490.48 diff=0.02
2026-11-23T23:50:00.000Z WARN  [reconcile] date=2026-11-23 batch=5 payments=175 our_net=14794.58 bank_net=14794.53 diff=0.05
2026-11-23T23:50:00.000Z WARN  [reconcile] date=2026-11-23 batch=6 payments=242 our_net=20697.54 bank_net=20697.57 diff=-0.03
2026-11-23T23:50:00.000Z ERROR [ledger-close] date=2026-11-23 close blocked: 6 of 6 batches do not match the bank settlement file to the cent
2026-11-24T23:50:00.000Z WARN  [reconcile] date=2026-11-24 batch=1 payments=97 our_net=8983.31 bank_net=8983.28 diff=0.03
2026-11-24T23:50:00.000Z WARN  [reconcile] date=2026-11-24 batch=2 payments=82 our_net=6885.20 bank_net=6885.19 diff=0.01
2026-11-24T23:50:00.000Z WARN  [reconcile] date=2026-11-24 batch=3 payments=266 our_net=23433.81 bank_net=23433.79 diff=0.02
2026-11-24T23:50:00.000Z WARN  [reconcile] date=2026-11-24 batch=4 payments=296 our_net=26885.86 bank_net=26885.77 diff=0.09
2026-11-24T23:50:00.000Z WARN  [reconcile] date=2026-11-24 batch=5 payments=272 our_net=24092.53 bank_net=24092.56 diff=-0.03
2026-11-24T23:50:00.000Z WARN  [reconcile] date=2026-11-24 batch=6 payments=258 our_net=24026.68 bank_net=24026.69 diff=-0.01
2026-11-24T23:50:00.000Z ERROR [ledger-close] date=2026-11-24 close blocked: 6 of 6 batches do not match the bank settlement file to the cent
2026-11-25T23:50:00.000Z WARN  [reconcile] date=2026-11-25 batch=1 payments=98 our_net=8949.74 bank_net=8949.75 diff=-0.01
2026-11-25T23:50:00.000Z WARN  [reconcile] date=2026-11-25 batch=2 payments=302 our_net=26465.75 bank_net=26465.73 diff=0.02
2026-11-25T23:50:00.000Z WARN  [reconcile] date=2026-11-25 batch=3 payments=332 our_net=28243.18 bank_net=28243.16 diff=0.02
2026-11-25T23:50:00.000Z WARN  [reconcile] date=2026-11-25 batch=4 payments=295 our_net=24429.38 bank_net=24429.34 diff=0.04
2026-11-25T23:50:00.000Z WARN  [reconcile] date=2026-11-25 batch=5 payments=331 our_net=29931.83 bank_net=29931.81 diff=0.02
2026-11-25T23:50:00.000Z WARN  [reconcile] date=2026-11-25 batch=6 payments=66 our_net=6237.69 bank_net=6237.67 diff=0.02
2026-11-25T23:50:00.000Z ERROR [ledger-close] date=2026-11-25 close blocked: 6 of 6 batches do not match the bank settlement file to the cent
2026-11-26T23:50:00.000Z WARN  [reconcile] date=2026-11-26 batch=1 payments=165 our_net=13858.37 bank_net=13858.35 diff=0.02
2026-11-26T23:50:00.000Z WARN  [reconcile] date=2026-11-26 batch=3 payments=394 our_net=34930.84 bank_net=34930.86 diff=-0.02
2026-11-26T23:50:00.000Z WARN  [reconcile] date=2026-11-26 batch=4 payments=134 our_net=11290.72 bank_net=11290.77 diff=-0.05
2026-11-26T23:50:00.000Z WARN  [reconcile] date=2026-11-26 batch=5 payments=371 our_net=33321.66 bank_net=33321.69 diff=-0.03
2026-11-26T23:50:00.000Z WARN  [reconcile] date=2026-11-26 batch=6 payments=93 our_net=8255.30 bank_net=8255.35 diff=-0.05
2026-11-26T23:50:00.000Z ERROR [ledger-close] date=2026-11-26 close blocked: 5 of 6 batches do not match the bank settlement file to the cent
2026-11-27T23:50:00.000Z WARN  [reconcile] date=2026-11-27 batch=2 payments=382 our_net=32703.97 bank_net=32704.03 diff=-0.06
2026-11-27T23:50:00.000Z WARN  [reconcile] date=2026-11-27 batch=3 payments=273 our_net=23391.81 bank_net=23391.82 diff=-0.01
2026-11-27T23:50:00.000Z WARN  [reconcile] date=2026-11-27 batch=4 payments=131 our_net=11010.88 bank_net=11010.94 diff=-0.06
2026-11-27T23:50:00.000Z WARN  [reconcile] date=2026-11-27 batch=5 payments=84 our_net=7838.79 bank_net=7838.76 diff=0.03
2026-11-27T23:50:00.000Z WARN  [reconcile] date=2026-11-27 batch=6 payments=243 our_net=20891.41 bank_net=20891.43 diff=-0.02
2026-11-27T23:50:00.000Z ERROR [ledger-close] date=2026-11-27 close blocked: 5 of 6 batches do not match the bank settlement file to the cent
2026-11-28T23:50:00.000Z WARN  [reconcile] date=2026-11-28 batch=1 payments=378 our_net=32307.65 bank_net=32307.62 diff=0.03
2026-11-28T23:50:00.000Z WARN  [reconcile] date=2026-11-28 batch=3 payments=397 our_net=34489.23 bank_net=34489.27 diff=-0.04
2026-11-28T23:50:00.000Z WARN  [reconcile] date=2026-11-28 batch=5 payments=297 our_net=25792.11 bank_net=25792.09 diff=0.02
2026-11-28T23:50:00.000Z WARN  [reconcile] date=2026-11-28 batch=6 payments=315 our_net=28343.44 bank_net=28343.37 diff=0.07
2026-11-28T23:50:00.000Z ERROR [ledger-close] date=2026-11-28 close blocked: 4 of 6 batches do not match the bank settlement file to the cent
2026-11-29T23:50:00.000Z WARN  [reconcile] date=2026-11-29 batch=1 payments=379 our_net=33293.57 bank_net=33293.46 diff=0.11
2026-11-29T23:50:00.000Z WARN  [reconcile] date=2026-11-29 batch=2 payments=269 our_net=23484.09 bank_net=23484.05 diff=0.04
2026-11-29T23:50:00.000Z WARN  [reconcile] date=2026-11-29 batch=3 payments=128 our_net=12126.06 bank_net=12126.04 diff=0.02
2026-11-29T23:50:00.000Z WARN  [reconcile] date=2026-11-29 batch=4 payments=47 our_net=4136.47 bank_net=4136.48 diff=-0.01
2026-11-29T23:50:00.000Z WARN  [reconcile] date=2026-11-29 batch=5 payments=163 our_net=13589.06 bank_net=13589.12 diff=-0.06
2026-11-29T23:50:00.000Z WARN  [reconcile] date=2026-11-29 batch=6 payments=81 our_net=7152.23 bank_net=7152.19 diff=0.04
2026-11-29T23:50:00.000Z ERROR [ledger-close] date=2026-11-29 close blocked: 6 of 6 batches do not match the bank settlement file to the cent
`,
          'logs'
        ),
        buildArtifactFile(
          'settlement-metrics.csv',
          `date,batches,payments,our_net,bank_net,diff_cents,mismatched_batches
2026-11-23,6,1404,123339.19,123339.12,7,6
2026-11-24,6,1271,114307.39,114307.28,11,6
2026-11-25,6,1424,124257.57,124257.46,11,6
2026-11-26,6,1326,116075.24,116075.37,-13,5
2026-11-27,6,1348,115998.41,115998.53,-12,5
2026-11-28,6,1930,170145.66,170145.58,8,4
2026-11-29,6,1067,93781.48,93781.34,14,6
`,
          'metrics'
        ),
        buildArtifactFile(
          'settlement.ts',
          `export interface Payment {
  id: string;
  amount: number;
  feePct: number;
}

export interface Settlement {
  gross: number;
  fees: number;
  net: number;
  count: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function settleBatch(payments: Payment[]): Settlement {
  let gross = 0;
  let fees = 0;
  for (const p of payments) {
    gross += p.amount;
    fees += (p.amount * p.feePct) / 100;
  }
  return {
    gross: round2(gross),
    fees: round2(fees),
    net: round2(gross - fees),
    count: payments.length,
  };
}
`,
          'code'
        ),
        buildArtifactFile(
          'settlement-runbook.md',
          `# Runbook: Money arithmetic and settlement

(Sample guideline written for testing Traceline - not a record of a real past incident.)

## Principles
- Keep money in integer minor units (cents) from the moment an amount enters the system. Do not accumulate fractional currency values in floating point.
- Round each payment's fee to a whole cent individually, using the same rounding rule as the payment processor (half up), then sum the rounded values.
- Daily ledger close requires an exact match with the bank settlement file. A mismatch of even one cent blocks the close.

## Verification checklist
1. Ten payments of 1.50 at a 2.5% fee must produce fees of 0.40 (ten fees of 0.04), not 0.38.
2. Compare computed batch totals against a settlement computed in integer cents and confirm a zero difference.
`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
  ];
}
