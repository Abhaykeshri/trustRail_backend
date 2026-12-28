# Live integration boundary

The domain services are credential-independent and are tested with deterministic in-memory doubles. `MemoryRedis`, `MemoryCalendarProvider`, `MemoryObjectStore`, and disabled escrow writers are test-only substitutes; they must not be wired into a hosted environment.

Live execution remains gated by:

- Privy server verification and linked-wallet lookup.
- PostgreSQL/Drizzle migrations on an isolated Railway schema.
- Authenticated Google Calendar access with Meet conference reconciliation.
- Quarantined object storage, malware scanning and external KMS.
- Kafka metadata plus acknowledged produce/consume, Redis PING and database `SELECT 1`.
- Read-only Sepolia preflight with a configured start block and independent RPC comparison.
- Explicit approval before setting either chain write flag true.
