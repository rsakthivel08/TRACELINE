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
      id: 'INC-402',
      title: 'Checkout Redis Pool Exhaustion Under Retry Storm',
      service: 'checkout-api',
      severity: 'critical',
      createdAt: '2026-11-29 03:14 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'checkout-api.prod.log',
          `2026-11-29T03:11:02.114Z INFO  [checkout-api] POST /v2/checkout started orderId=ord_98120
2026-11-29T03:11:04.221Z WARN  [redis-pool] active=18/20 waiting=4 acquire_ms=142
2026-11-29T03:11:09.840Z ERROR [gateway] StripeGatewayTimeout: upstream timed out after 1500ms orderId=ord_98121
2026-11-29T03:11:10.005Z WARN  [redis-pool] active=19/20 waiting=9 acquire_ms=480
2026-11-29T03:11:14.312Z ERROR [gateway] StripeGatewayTimeout: upstream timed out after 1500ms orderId=ord_98122
2026-11-29T03:11:15.109Z ERROR [checkout-api] PoolExhaustedError: Timed out waiting for Redis connection after 2000ms (active=20/20, idle=0)
    at RedisPool.acquire (checkoutService.ts:24:11)
    at processCheckout (checkoutService.ts:47:20)
2026-11-29T03:11:16.402Z ERROR [checkout-api] PoolExhaustedError: Timed out waiting for Redis connection after 2000ms (active=20/20, idle=0)
2026-11-29T03:11:18.990Z ERROR [healthcheck] Readiness probe failed: /readyz returned 503 (redis_pool_available=0)`,
          'logs'
        ),
        buildArtifactFile(
          'checkout-metrics.csv',
          `timestamp,p95_latency_ms,error_rate_pct,active_pool_conns
03:06,42,0.2,4
03:08,45,0.2,5
03:10,118,2.4,12
03:11,1890,34.8,20
03:12,2450,78.5,20
03:14,2610,94.2,20`,
          'metrics'
        ),
        buildArtifactFile(
          'checkoutService.ts',
          `export interface PoolClient {
  id: string;
  released: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, val: string): Promise<void>;
  release(): void;
}

export class RedisPool {
  private maxSize: number;
  private inUse = new Set<string>();
  private counter = 0;

  constructor(maxSize = 3) {
    this.maxSize = maxSize;
  }

  get activeCount(): number {
    return this.inUse.size;
  }

  async acquire(): Promise<PoolClient> {
    if (this.inUse.size >= this.maxSize) {
      throw new Error(
        \`PoolExhaustedError: active=\${this.inUse.size}/\${this.maxSize}, idle=0\`
      );
    }
    const id = \`conn_\${++this.counter}\`;
    this.inUse.add(id);
    const store = new Map<string, string>();
    return {
      id,
      released: false,
      async get(key: string) {
        return store.get(key) ?? null;
      },
      async set(key: string, val: string) {
        store.set(key, val);
      },
      release: () => {
        this.inUse.delete(id);
      },
    };
  }
}

export async function processCheckout(
  pool: RedisPool,
  orderId: string,
  chargeGateway: (id: string) => Promise<{ ok: boolean }>
): Promise<{ status: string; orderId: string }> {
  const client = await pool.acquire();
  const cached = await client.get(\`lock:\${orderId}\`);
  if (cached === 'done') {
    client.release();
    return { status: 'already_processed', orderId };
  }

  // BUG: if chargeGateway throws, client.release() is never reached, leaking the slot
  const result = await chargeGateway(orderId);
  if (result.ok) {
    await client.set(\`lock:\${orderId}\`, 'done');
  }
  client.release();
  return { status: 'charged', orderId };
}`,
          'code'
        ),
        buildArtifactFile(
          'INC-318-postmortem.md',
          `# Postmortem: INC-318 — Worker Pool Leak on Upstream Timeout (Aug 2026)

## Root Cause
When the upstream fulfillment API timed out and threw an unhandled exception inside \`reserveInventory\`, the acquired DB connection was never returned to the pool because \`.release()\` sat outside a \`try/finally\` block.

## Action Items Applied
- Always wrap \`pool.acquire()\` callers in \`try { ... } finally { client.release(); }\` so transient gateway errors cannot permanently shrink pool capacity.
- Verify leak resistance by simulating 5 consecutive upstream errors on a \`maxSize=2\` pool and confirming subsequent healthy requests still succeed.`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
    {
      id: 'INC-419',
      title: 'Webhook HMAC Signature Failures After JSON Middleware',
      service: 'billing-webhooks',
      severity: 'high',
      createdAt: '2026-11-29 01:48 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'billing-webhooks.err.log',
          `2026-11-29T01:42:11.019Z INFO  [deploy] Deployed billing-webhooks@2.14.8 (commit 88f12c9)
2026-11-29T01:43:02.411Z WARN  [webhook] Signature mismatch for event evt_1Qx88a (provider=stripe)
2026-11-29T01:43:04.120Z ERROR [webhook] 401 Invalid webhook signature evt_1Qx88b expected=a94f... actual=31c2...
2026-11-29T01:44:19.552Z ERROR [webhook] 401 Invalid webhook signature evt_1Qx88c expected=7b10... actual=9e04...
2026-11-29T01:45:01.008Z ERROR [webhook] Webhook delivery failure rate exceeded 50% threshold (412/430 rejected)`,
          'logs'
        ),
        buildArtifactFile(
          'webhook-metrics.csv',
          `timestamp,p95_latency_ms,rejected_401_pct,events_per_min
01:40,18,0.0,145
01:42,19,4.2,148
01:43,21,68.4,151
01:45,22,95.8,162
01:47,20,96.1,158`,
          'metrics'
        ),
        buildArtifactFile(
          'verifyWebhook.ts',
          `import crypto from 'node:crypto';

export interface WebhookRequest {
  rawBody: string;
  parsedBody: Record<string, unknown>;
  signatureHeader: string;
}

export function computeHmacHex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

export function verifyWebhookRequest(
  req: WebhookRequest,
  secret: string
): boolean {
  if (!req.signatureHeader || !req.rawBody) {
    return false;
  }

  // BUG: Re-serializing parsedBody alters whitespace/key ordering compared to rawBody bytes
  const serialized = JSON.stringify(req.parsedBody);
  const expected = computeHmacHex(secret, serialized);

  return req.signatureHeader === expected;
}`,
          'code'
        ),
        buildArtifactFile(
          'webhook-runbook.md',
          `# Billing Webhooks Verification Runbook

- HMAC-SHA256 signatures from payment providers are computed strictly over the exact raw UTF-8 request bytes (\`req.rawBody\`), never re-serialized \`JSON.stringify(req.parsedBody)\`.
- Use \`crypto.timingSafeEqual\` after verifying equal buffer lengths to prevent timing side channels.`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
    {
      id: 'INC-427',
      title: 'Duplicate Ledger Charges from Async Idempotency Race',
      service: 'payments-ledger',
      severity: 'critical',
      createdAt: '2026-11-28 23:05 UTC',
      status: 'open',
      artifacts: [
        buildArtifactFile(
          'payments-ledger.log',
          `2026-11-28T23:01:12.002Z INFO  [capture] idempotencyKey=idem_7721a started requestId=req_1
2026-11-28T23:01:12.004Z INFO  [capture] idempotencyKey=idem_7721a started requestId=req_2
2026-11-28T23:01:12.089Z WARN  [ledger] Duplicate charge recorded for order=ord_5519 key=idem_7721a amount=12900
2026-11-28T23:01:12.094Z ERROR [reconcile] LedgerInvariantViolation: 2 charges for single idempotencyKey=idem_7721a`,
          'logs'
        ),
        buildArtifactFile(
          'ledger-metrics.csv',
          `timestamp,concurrent_retries,duplicate_charge_count,p95_latency_ms
22:55,12,0,54
22:58,18,0,58
23:00,84,6,112
23:02,140,19,145
23:04,110,14,132`,
          'metrics'
        ),
        buildArtifactFile(
          'capturePayment.ts',
          `export interface ChargeRecord {
  idempotencyKey: string;
  amountCents: number;
  chargeId: string;
}

export class PaymentLedger {
  private completed = new Map<string, ChargeRecord>();
  public chargeExecutions = 0;

  async capturePayment(
    idempotencyKey: string,
    amountCents: number,
    executeCharge: () => Promise<string>
  ): Promise<ChargeRecord> {
    const existing = this.completed.get(idempotencyKey);
    if (existing) {
      return existing;
    }

    // BUG: Two concurrent calls with the same idempotencyKey both pass the check above
    // before either finishes await executeCharge().
    this.chargeExecutions++;
    const chargeId = await executeCharge();
    const record: ChargeRecord = { idempotencyKey, amountCents, chargeId };
    this.completed.set(idempotencyKey, record);
    return record;
  }
}`,
          'code'
        ),
        buildArtifactFile(
          'INC-204-idempotency.md',
          `# Past Incident INC-204: Mobile Retry Double-Submit

When mobile clients experience brief cellular handoffs, identical POST requests arrive within 2-5ms of each other.
Store an in-flight \`Promise<ChargeRecord>\` map keyed by \`idempotencyKey\` synchronously before \`await\`, and clear the in-flight entry in \`finally\`.`,
          'runbook'
        ),
      ],
      chatHistory: [],
    },
  ];
}
