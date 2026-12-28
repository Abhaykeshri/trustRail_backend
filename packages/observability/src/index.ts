export function log(level: 'debug'|'info'|'warn'|'error', message: string, fields: Record<string, unknown> = {}) { process.stdout.write(JSON.stringify({ level, message, ...fields, timestamp: new Date().toISOString() }) + '\n'); }
export function requestId(headers: Headers) { return headers.get('x-request-id') || crypto.randomUUID(); }
