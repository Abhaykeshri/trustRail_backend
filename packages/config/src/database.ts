/** Remove libpq SSL query options when an explicit Node TLS object is supplied. */
export function withoutSslQueryOptions(connectionString: string) {
  const url = new URL(connectionString);
  url.searchParams.delete('sslmode');
  url.searchParams.delete('uselibpqcompat');
  url.searchParams.delete('sslcert');
  url.searchParams.delete('sslkey');
  return url.toString();
}

export function postgresSsl(ca: string) {
  if (!ca.includes('BEGIN CERTIFICATE') || !ca.includes('END CERTIFICATE')) throw new Error('DATABASE_SSL_CA must contain a complete PEM certificate');
  return { rejectUnauthorized: true, ca } as const;
}
