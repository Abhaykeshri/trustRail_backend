# TrustRail backend architecture

The private Next.js Node API owns authentication, validation, authorization and domain workflows. PostgreSQL is durable application truth; confirmed chain events are custody truth. The indexer scans the proxy only after a configured start block, stores canonical events and checkpoints, and never broadcasts. Workers publish the transactional outbox, consume Kafka idempotently, expire orders only after reading current chain state, and maintain notifications. Redis is disposable cache/rate-limit/presence state and never a funds authority.

Sensitive KYC data is encrypted before persistence; object storage keys are scoped and evidence remains quarantined until scanning. Signer references are deployment references only: raw private keys are prohibited.
