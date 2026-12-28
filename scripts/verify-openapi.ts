import { readFileSync } from 'node:fs';

const contract = JSON.parse(readFileSync('docs/api/openapi.json', 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const expected = [
  '/health/live', '/health/ready', '/v1/me', '/v1/kyc', '/v1/kyc/draft', '/v1/kyc/submit', '/v1/kyc/evidence', '/v1/kyc/evidence/{id}', '/v1/kyc/meeting', '/v1/kyc/review',
  '/v1/listings', '/v1/listings/{id}', '/v1/negotiations', '/v1/negotiations/{id}/offers', '/v1/negotiations/{id}/accept', '/v1/orders', '/v1/orders/{id}', '/v1/orders/{id}/{action}', '/v1/admission/permits', '/v1/tx-intents/{id}', '/v1/tx-intents/{id}/hash',
  '/v1/notifications', '/v1/notifications/{id}/read', '/v1/events', '/v1/wallet/balances', '/v1/wallet/activity', '/v1/wallet/deposit/intent', '/v1/wallet/withdraw/intent', '/v1/messages', '/v1/cases', '/v1/cases/{id}', '/v1/cases/{id}/review', '/v1/cases/{id}/approve', '/v1/cases/{id}/evidence', '/v1/cases/{id}/evidence/{evidenceId}', '/v1/cases/{id}/timeline', '/v1/admin/kyc/{id}/documents', '/v1/admin/kyc/{id}/documents/{evidenceId}', '/v1/admin/kyc/{id}/meeting', '/v1/admin/kyc/{id}/missing-documents', '/v1/admin/kyc/{id}/history', '/v1/sessions', '/v1/session/revoke',
  '/v1/admin/fees/proposals', '/v1/admin/fees/proposals/{id}/decide', '/v1/admin/partners/{id}/suspend', '/v1/admin/users', '/v1/admin/users/{id}/status'
];
const missing = expected.filter((path) => !contract.paths[path]);
const extra = Object.keys(contract.paths).filter((path) => !expected.includes(path));
if (missing.length || extra.length) throw new Error(`OpenAPI route drift: missing=${missing.join(',')} extra=${extra.join(',')}`);
for (const [path, methods] of Object.entries(contract.paths)) for (const method of Object.keys(methods)) {
  if (!['get', 'post', 'patch', 'delete', 'parameters'].includes(method)) throw new Error(`Invalid OpenAPI method ${method} on ${path}`);
}
console.log(JSON.stringify({ openapi: 'PASS', routes: expected.length, checkedMethods: Object.values(contract.paths).reduce((count, methods) => count + Object.keys(methods).filter((method) => method !== 'parameters').length, 0) }));
