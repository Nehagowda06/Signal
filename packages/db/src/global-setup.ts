// Vitest globalSetup: if TEST_DATABASE_ADMIN_URL unset, start ONE throwaway Postgres container (Testcontainers).
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  if (process.env.TEST_DATABASE_ADMIN_URL) return undefined;
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  process.env.TEST_DATABASE_ADMIN_URL = container.getConnectionUri();
  process.env.TEST_DATABASE_EXTRA_HOSTS = container.getHost();
  return async () => {
    await container.stop();
  };
}
