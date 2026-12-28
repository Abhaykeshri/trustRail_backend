import { requestId } from '@trustrail/observability';
export const runtime = 'nodejs';
export async function GET(req: Request) { const id = requestId(req.headers); if (req.headers.has('x-user-id')) return Response.json({ code: 'FORBIDDEN', message: 'Caller identity is established by trusted authentication only', requestId: id }, { status: 403 }); return Response.json({ code: 'UNAUTHENTICATED', message: 'Privy access token required', requestId: id }, { status: 401 }); }
