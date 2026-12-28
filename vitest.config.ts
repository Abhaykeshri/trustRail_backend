import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@trustrail/config': resolve(__dirname, 'packages/config/src/index.ts'),
      '@trustrail/db': resolve(__dirname, 'packages/db/src/index.ts'),
      '@trustrail/events': resolve(__dirname, 'packages/events/src/index.ts'),
      '@trustrail/chain': resolve(__dirname, 'packages/chain/src/index.ts'),
    },
  },
  test: { include: ['tests/**/*.test.ts'], coverage: { provider: 'v8', reporter: ['text', 'json-summary'], include: [
  'packages/identity/src/identity.ts', 'packages/identity/src/kyc.ts', 'packages/identity/src/calendar.ts',
  'packages/marketplace/src/economics.ts', 'packages/marketplace/src/order-lifecycle.ts', 'packages/marketplace/src/quote.ts',
  'packages/chain/src/indexer.ts', 'packages/events/src/idempotency.ts', 'packages/events/src/outbox.ts',
  'packages/messaging/src/messaging.ts', 'packages/operations/src/operations.ts', 'packages/infrastructure/src/adapters.ts',
  'packages/chain/src/transaction-intent-worker.ts', 'packages/chain/src/persistent-indexer.ts', 'packages/chain/src/keystore-signer.ts',
  'packages/db/src/repositories.ts', 'apps/api/app/api/v1/[...resource]/route.ts'
  ], exclude: ['**/*.d.ts'] } },
});
