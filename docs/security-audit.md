# TrustRail backend business-logic and security audit

Audit date: 2026-12-26. Live evidence uses the existing Railway/Sepolia configuration without printing secret values, disabling TLS, modifying contracts, or broadcasting transactions.

## Feature matrix

| Area | Result | Evidence / limitation |
|---|---|---|
| Buyer auth and RBAC | PASS / E2E BLOCKED | Privy verification, PostgreSQL actor lookup, suspended-user rejection, role and approval gates are implemented. A valid isolated user token is still required for authenticated HTTP E2E. |
| Seller listings | PASS locally | Wallet ownership, approval gate, strict schemas, amount DB checks. Live seller E2E requires isolated authenticated account. |
| Negotiations/offers | PASS locally / E2E BLOCKED | Repository-backed participant authorization now validates negotiation expiry, listing revision, amount bounds and fee bounds. Live authenticated workflow still requires isolated Buyer/Seller tokens. |
| Orders | PASS local persistence / CHAIN BLOCKED | Order creation reserves inventory transactionally; cancel/expiry restore it; optimistic state versions prevent stale transitions and duplicate offer orders. Local transitions do not prove escrow-chain settlement. |
| KYC draft/submit/evidence | PASS development / E2E BLOCKED | AES-256-GCM demo encryption, private S3 quarantine, PostgreSQL metadata, uploader/admin access checks, and live round-trip pass. Production requires KMS, malware scanning, and retention enforcement. |
| KYC meeting | PASS provider / E2E BLOCKED | OAuth refresh, `events.list`, no-attendee Meet creation, duplicate lookup, rescheduling, cancellation cleanup pass. API now permits pending users to schedule only their own meeting and does not grant trading approval. |
| KYC review | PASS implementation / E2E BLOCKED | Reviewer/admin approve/reject route uses expected revision and persists reviewer/reason. Requires an isolated authenticated reviewer and KYC fixture for live E2E. |
| Admin | PASS locally / MFA CONFIG BLOCKED | Fee proposal/decision, partner suspension and user status routes are repository-backed, audited and now TOTP step-up protected. The server requires `ADMIN_MFA_SECRET`; current environment does not provide a configured MFA secret, so sensitive admin calls fail closed. |
| Escrow lock/payment/release/refund | PARTIAL / CHAIN BLOCKED | Persistent order transitions and read-only chain event reconciliation are implemented. Signer references are empty and chain broadcast remains disabled, so lock/payment/release/refund cannot be live-verified. |
| Disputes/support | PASS source / CHAIN BLOCKED | Upstream Solidity now confirms the exact EIP-712 domain and dispute struct. Backend derives the canonical digest, validates two distinct recovered wallets, binds nonce/order/case/evidence and prepares exact `resolveDispute` calldata. Chain execution remains blocked by missing on-chain roles and disabled broadcast. |
| Kafka/outbox/DLQ | PASS infrastructure / PARTIAL workflow | Live Kafka acceptance passes; outbox claim uses `FOR UPDATE SKIP LOCKED`; workers have inbox/DLQ wiring and order-expiry processing. End-to-end domain event assertions require authenticated API fixtures. |
| Redis/cache | PASS connectivity / disposable cache | Live PING/SET/GET/TTL passes. Listing reads now use a short-TTL Redis cache; PostgreSQL remains authoritative and cache failures fall back safely. |
| Blockchain indexer | PASS read-only / ledger PARTIAL | Dual-RPC deployment verification and persistent finalized scan pass; reorg marking, duplicate-event protection and canonical escrow-event-to-order state reconciliation are implemented. DisputeResolved lacks enough ABI event amount/asset fields for a complete settlement ledger journal, so ledger reconciliation remains partial. |
| Sepolia signer adapter | PASS implementation / verification BLOCKED | Encrypted JSON keystore loading, separate Admission/Relayer roles, password separation, Sepolia-only/private-key guards, Safe-owner exclusion, read-only simulation, signed-hash persistence and explicit broadcast boundary are implemented. Current configured Admission address lacks `ADMISSION_ROLE`; no execution was attempted. |
| Transaction-intent recovery | PARTIAL | Exact ABI payload validation, lease/fence handling and read-only pending/receipt recovery are implemented. A complete live receipt/reorg execution proof is blocked while trading/broadcast remain disabled. |
| Production KMS/malware scanning | BLOCKED | Only development AES-256-GCM and synthetic marker scanning exist; production provider SDK/contracts and fail-closed deployment credentials are not present. |

## Security findings

1. Valid Privy test-user and reviewer tokens are required for authenticated E2E; invalid-token rejection is the only live auth test and is not a success substitute.
2. Durable idempotency claims/results are now wired at the API mutation boundary. A failed mutation leaves no replay result and may be retried; successful responses replay only for the same actor, operation, key and body hash.
3. Local `RELEASED` state must not be presented as blockchain settlement while broadcast is disabled; chain intent/reconciliation is required for production escrow completion.
5. Development KYC encryption must never be enabled in production; KMS-backed encryption and scanning are required.
6. `ADMIN_MFA_SECRET` is required for sensitive admin calls; the implementation fails closed until a server-only base32 TOTP secret is configured.
7. The development evidence guard rejects the EICAR test signature and retention cleanup is wired, but this is not a substitute for a production malware-scanning service.

## Required external evidence

- Isolated Buyer and Seller Privy access tokens with registered PostgreSQL users.
- Isolated Reviewer/Admin token and a disposable KYC case fixture.
- Admission and Relayer secret-manager references plus explicit approval before any signer-backed test.
- Server-only `ADMIN_MFA_SECRET` and an approved authenticator enrollment process for real admin step-up.
- Production KMS and malware-scanning provider configuration before real document handling.

No success is inferred for these blocked flows.
