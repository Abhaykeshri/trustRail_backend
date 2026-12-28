# TrustRail Backend

TrustRail is a Sepolia-only backend for KYC-gated marketplace trading, escrow lifecycle management, dispute handling, notifications and administrative governance. The API is a private Next.js/TypeScript service backed by PostgreSQL/Drizzle, Redis, Kafka and a read-only Sepolia indexer. No Docker runtime is required.

## System workflow

```mermaid
flowchart LR
  UI[Web/mobile client] -->|HTTPS + authenticated session| API[Next.js API route handlers]
  API --> AUTH[Privy identity + RBAC + step-up MFA]
  AUTH --> DB[(PostgreSQL / Drizzle)]
  API --> CACHE[(Redis)]
  API --> OUTBOX[Transactional outbox]
  OUTBOX --> KAFKA[(Kafka SASL_SSL)]
  KAFKA --> WORKER[Worker consumers]
  WORKER --> DB
  WORKER --> NOTIFY[Notifications / SSE replay]
  INDEXER[Sepolia persistent indexer] --> CHAIN[(Deployed escrow proxy)]
  INDEXER --> DB
  DB --> RECON[Canonical chain reconciliation]
  API --> PROVIDERS[Privy / Google Calendar / S3-compatible storage]
  PROVIDERS --> DB
```

The request path is authoritative for local business state. PostgreSQL transactions, optimistic versions and persistent idempotency protect mutations. Redis is disposable acceleration/state for reads, wakeups and rate limits; it is never the source of truth for balances, orders or settlement. Finalized chain events are custody truth and are reconciled into local orders by the indexer.

## Business workflows

### KYC and meeting workflow

```mermaid
flowchart TD
  A[User creates KYC draft] --> B[Submit KYC + revisions]
  B --> C[Document upload: encrypt, quarantine, integrity hash]
  C --> D[Pending / In review]
  D --> E[User may schedule verification meeting]
  D --> F[Admin requests missing documents]
  F --> B
  D --> G{Admin review}
  G -->|Reject| H[Rejected + review history]
  G -->|Approve| I[Approved]
  I --> J[Reviewer/admin schedules Google Meet]
  I --> K[Trading permissions enabled by policy]
  E --> L[Meeting does not grant trading permission]
```

### Marketplace and escrow workflow

```mermaid
stateDiagram-v2
  [*] --> ListingActive
  ListingActive --> NegotiationOpen: buyer starts negotiation
  NegotiationOpen --> OfferCreated: buyer/seller posts offer
  OfferCreated --> NegotiationAccepted: participant accepts
  NegotiationAccepted --> OrderPending: buyer creates order
  OrderPending --> Locked: lock action
  Locked --> PaymentMarked: buyer marks payment
  Locked --> Cancelled: cancellation
  Locked --> Expired: deadline worker
  PaymentMarked --> ReleasePending: seller/admin release intent
  ReleasePending --> Released: verified settlement
  Locked --> Disputed: participant opens dispute
  PaymentMarked --> Disputed: participant opens dispute
  Disputed --> ReleasePending: dual-authority release intent
  Disputed --> RefundPending: dual-authority refund intent
  RefundPending --> Refunded: chain/local reconciliation
```

Order creation atomically reserves listing inventory. Cancellation and expiry restore it in the same database transaction. `expectedVersion` rejects stale concurrent transitions; `Idempotency-Key` prevents duplicate critical mutations. A payment-marked order is never automatically refunded.

## API map

All endpoints are under `/api/v1` unless noted. The full request/response contract is generated at `/api/openapi` and stored in [docs/api/openapi.json](docs/api/openapi.json). Every mutation requires `Idempotency-Key`; sensitive admin mutations additionally require `X-Step-Up-Code` containing the current six-digit TOTP.

| Area | Routes and purpose |
|---|---|
| Identity | `GET /me` — authenticated user, role and wallet-safe identity summary. |
| KYC user | `GET /kyc`, `POST /kyc`, `POST /kyc/submit`, `POST /kyc/evidence`, `GET /kyc/evidence/:id`, `POST /kyc/meeting`, `POST /admission/permits` — draft, submit, provider-backed encrypted evidence, meeting scheduling and server-derived accepted-order permits. |
| KYC admin | `GET /admin/kyc/:id/documents`, `GET /admin/kyc/:id/history`, `POST /admin/kyc/:id/missing-documents`, `POST /admin/kyc/:id/meeting`, `POST /admin/kyc/:id/review` — authorized review, missing-document requests and meeting management. |
| Listings | `GET /listings`, `POST /listings`, `PATCH /listings/:id` — seller inventory and price offers. Listing reads may use a short Redis cache. |
| Negotiation | `GET/POST /negotiations`, `GET/POST /negotiations/:id/offers`, `POST /negotiations/:id/accept` — participant-only offers and optimistic acceptance. |
| Orders | `POST /orders`, `GET /orders/:id`, `POST /orders/:id/lock`, `/mark-paid`, `/cancel`, `/release`, `/dispute` — escrow state transitions and dispute entry. |
| Wallet | `GET /wallet/balances`, `GET /wallet/activity`, `POST /wallet/deposit-intents`, `POST /wallet/withdrawal-intents` — live read balances/activity and unsigned user-controlled intents. |
| Chat | `GET/POST /messages` — participant-checked, sanitized, sequenced messages with client-message deduplication. |
| Notifications | `GET /notifications`, `POST /notifications/:id/read`, `GET /events` — recipient-only notifications and authenticated SSE replay. |
| Support/disputes | `POST /cases`, `GET /cases/:id`, `POST /cases/:id/evidence`, `GET /cases/:id/evidence/:evidenceId`, `GET /cases/:id/timeline`, `POST /cases/:id/review`, `POST /cases/:id/approve` — evidence, escalation, review and dual-authority intents. |
| Admin | `GET /admin/users`, `POST /admin/users/:id/status`, `POST /admin/partners/:id/suspend`, `GET/POST /admin/fees/proposals`, `POST /admin/fees/:id/decision` — RBAC-protected management, fees and audit records. |
| Contract | `GET /api/openapi` — generated API contract; `GET /api/health` — service health boundary. |

Unsupported route families return an explicit `501 ROUTE_NOT_IMPLEMENTED`; interfaces or mocks are not presented as live functionality.

## Data stores and responsibilities

### PostgreSQL / Drizzle

PostgreSQL is the durable source of truth for application state. The migration baseline contains 22 tables:

`users`, `wallets`, `kyc_cases`, `kyc_revisions`, `evidence_files`, `listings`, `negotiations`, `offers`, `orders`, `cases`, `case_approvals`, `messages`, `notifications`, `chain_events`, `chain_checkpoints`, `tx_intents`, `ledger_entries`, `outbox`, `inbox`, `idempotency_keys`, `audit_events`, and `fee_proposals`.

Important database guarantees:

- Atomic listing reservation/restoration and order creation.
- Optimistic version checks for listings, negotiations, orders and disputes.
- Persistent idempotency keyed by actor, operation, key and request-body hash.
- Transactional outbox written with domain mutations.
- Inbox deduplication for Kafka consumers.
- Immutable audit records for privileged actions.
- Chain event canonicality, checkpoints and reorg handling.

### Redis

Redis is intentionally non-authoritative:

- Short-TTL cache for read-heavy active listing queries.
- SSE/event wakeup and transient presence/rate-limit state where configured.
- Admin MFA failed-attempt counters are recommended to be distributed through Redis for multi-instance production deployments.
- Cache misses and Redis failures fall back to PostgreSQL for authoritative reads.

Redis must not be used for order state, escrow balances, inventory authority or finalized settlement facts.

### Kafka

Kafka uses the configured SASL_SSL listener with certificate verification enabled. The worker runtime uses:

- `${KAFKA_TOPIC_PREFIX}.domain-events` for transactional outbox domain events.
- `${KAFKA_TOPIC_PREFIX}.dead-letter` for malformed or repeatedly failed events.
- Consumer group `${KAFKA_GROUP_PREFIX}.backend-worker` for idempotent processing.

The outbox publisher claims rows with leases, publishes events, marks successful rows as published, retries failures with backoff and sends exhausted failures to the dead-letter topic. Consumers claim `(consumer group, event id)` in the inbox before handling, so redelivery does not duplicate notifications or side effects. Notification events are persisted in PostgreSQL and delivered through the authenticated SSE replay endpoint.

### Sepolia indexer and chain boundary

```mermaid
flowchart LR
  RPC[Primary / independent Sepolia RPC] --> IDX[Finalized persistent indexer]
  IDX --> CP[chain_checkpoints]
  IDX --> CE[chain_events]
  IDX --> ORDER[Guarded order reconciliation]
  ORDER --> DB[(PostgreSQL)]
  SAFE[Safe + Timelock governance] -. manual approval only .-> CONTRACT[Escrow proxy]
  SIGNER[Admission / Relayer adapter] -. simulation only while disabled .-> CONTRACT
```

The indexer starts at the verified deployment block, scans only finalized blocks, stores canonical event payloads, detects checkpoint parent reorgs and marks non-canonical records. It never broadcasts. Local order state is reconciled only from allowlisted finalized escrow events. Trading and broadcasting remain disabled by default.

## Security boundaries

- Privy verifies identity; the browser never receives Privy secrets, signer references, RPC credentials or raw private object-store URLs.
- Buyer, seller, reviewer, support and admin authorization is checked per resource and participant ownership.
- Pending KYC users may schedule their verification meeting but do not receive trading permission.
- KYC documents are encrypted with AES-256-GCM in development, stored under quarantine keys and protected by uploader/admin authorization plus integrity hashes. Production uses the fail-closed HTTP KMS envelope and malware scanner adapters (`KMS_PROVIDER`, `KMS_ENDPOINT`, `KMS_AUTH_TOKEN`, `MALWARE_SCANNER_PROVIDER`, `MALWARE_SCANNER_ENDPOINT`, `MALWARE_SCANNER_AUTH_TOKEN`).
- Admin sensitive actions require server-only `ADMIN_MFA_SECRET`, a current TOTP and replay/attempt controls.

### One-time admin bootstrap

There is no default admin username or password. Bootstrap is an operator-only CLI and never a public API:

```powershell
pnpm admin:bootstrap -- --privy-user-id did:privy:<existing-user-id> --confirm ADMIN_BOOTSTRAP
```

The command verifies the user directly with Privy and in PostgreSQL, requires the exact interactive confirmation plus the current TOTP generated from server-only `ADMIN_MFA_SECRET`, then atomically assigns `role=ADMIN` and `status=APPROVED` and writes an immutable audit event. PostgreSQL advisory locking makes the initial bootstrap one-time: if another ADMIN already exists, a different target is rejected and must use a separately authorized provisioning workflow. Repeating the command for the same already-complete target is idempotent and reports `ALREADY_COMPLETE` without changing the user or adding another audit record. It never prints MFA secrets, Privy credentials or database credentials. Do not pass the MFA code as a command-line argument or commit it.
- Signer modes support encrypted keystores and demo-only Sepolia private-key mode. Admission and Relayer wallets must be separate and cannot be Safe owners, treasury or privileged governance wallets. Private keys must never be committed or exposed to frontend variables.
- No smart-contract role changes, transaction signatures or broadcasts happen during configuration checks.

## Environment and startup

Copy `.env.example` to `.env` and fill values locally. Never commit `.env` or paste credentials into chat. For Railway/Render, configure the same variables as service secrets; use a dedicated migration job before API traffic.

```powershell
pnpm install --frozen-lockfile
pnpm env:check
pnpm infra:check
pnpm db:migrate
pnpm db:verify-tables
pnpm openapi:check
pnpm dev

`pnpm dev` starts the Next.js API, Kafka worker and blockchain indexer under one
cross-platform supervisor. Production uses `pnpm start` after `pnpm build`.
Logs are prefixed `[API]`, `[WORKER]` and `[INDEXER]`. The supervisor validates
the port, waits for `/api/health/ready`, and stops all children if a required
service fails. SIGINT/SIGTERM perform graceful shutdown. Trading and blockchain
broadcasting remain configuration-gated.

For independently scaled deployments, keep using the individual commands:
```

Production-style processes:

```powershell
pnpm build:api; pnpm start:api
pnpm build:worker; pnpm start:worker
pnpm build:indexer; pnpm start:indexer
```

Signer verification is read-only:

```powershell
pnpm chain:verify-signers
```

`ADMISSION_ROLE` authorization is a governance prerequisite. If it is missing, the command reports `ADMISSION_ROLE_NOT_GRANTED`; it does not modify roles automatically. The Safe/timelock schedule artifact is prepared with `pnpm chain:prepare-admission-rotation` after supplying a new address, then requires the configured Safe threshold and timelock delay for manual execution.

## Verification commands

```powershell
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
pnpm db:check
pnpm openapi:generate
pnpm openapi:check
pnpm build:api
pnpm build:indexer
pnpm build:worker
pnpm build:migrate
pnpm test:live
pnpm test:providers
pnpm test:storage
pnpm test:load
```

Live tests use the configured Railway/Google/Supabase/Privy providers and clearly separate provider failures from local unit-test doubles. `test:load` measures configured PostgreSQL, Redis and Kafka infrastructure only; it is not an HTTP capacity claim.

## Documentation and current blockers

- [Architecture](docs/architecture.md)
- [Frontend handoff](docs/frontend-integration.md)
- [OpenAPI contract](docs/api/openapi.json)
- [Implementation status and evidence](docs/implementation-status.md)
- [Security audit](docs/security-audit.md)
- [Signer configuration](docs/signer-configuration.md)
- [Live integration notes](docs/live-integrations.md)

Current external/configuration blockers are tracked separately in `docs/implementation-status.md`. The known non-local blocker is Privy session listing/revocation because the installed server SDK exposes token verification but no session-management API. Production malware scanning/KMS and Admission-role governance approval also require provider/governance configuration. No blocked item is represented as a successful live feature.
