import contract from '../../../../../docs/api/openapi.json';

export const runtime = 'nodejs';

export async function GET() {
  return Response.json(contract);
}
