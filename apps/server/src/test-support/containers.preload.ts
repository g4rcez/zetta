// `ZETTA_TEST_DB=containers bun test` runs the database-backed suites against a throwaway Postgres in a container (Testcontainers): the
// same image and database name as CI's Linux job, migrated with the repository's migrations, removed when the run ends. Needs a container
// engine (Docker, or Podman through `scripts/test-full.sh`, which sets DOCKER_HOST). Unlike `ZETTA_TEST_DB=embedded`, the database is
// called `zetta_test`, so the suites that insist on a dedicated test database (connections, machines, credentials) run too.
// Without the variable this file does nothing and `testcontainers` is not even loaded.
import { afterAll } from "bun:test";

if (process.env.ZETTA_TEST_DB === "containers") {
  const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
  const { migrateExternal } = await import("@zetta/db/embedded/migrate");
  const { checkoutMigrations } = await import("@zetta/db/embedded/paths");

  // The migrations create the pgvector extension, which the plain postgres image does not ship (same image as docker-compose.yml).
  const container = await new PostgreSqlContainer(
    process.env.ZETTA_TEST_POSTGRES_IMAGE || "pgvector/pgvector:pg18-trixie",
  )
    .withDatabase("zetta_test")
    // Every test file keeps pools of its own, in one process: more than the 100 connections Postgres allows by default.
    .withCommand(["postgres", "-c", "max_connections=400"])
    .start();
  try {
    await migrateExternal({ url: container.getConnectionUri(), folder: checkoutMigrations() });
  } catch (error) {
    await container.stop();
    throw error;
  }
  const url = container.getConnectionUri();
  console.log(
    `[db] container Postgres ${container.getId().slice(0, 12)} on port ${container.getPort()}`,
  );
  // Not ZETTA_TEST_DATABASE_URL: the identity proofs have their own target check and job (see TECH.md), as with the embedded mode.
  for (const name of [
    "ZETTA_CHAT_TEST_DATABASE_URL",
    "ZETTA_INSTANCE_TEST_DATABASE_URL",
    "ZETTA_SIGNALS_TEST_URL",
  ])
    process.env[name] ||= url;
  // A preload `afterAll` runs once, after the last test file. `bun test` fires no process exit event.
  afterAll(async () => {
    await container.stop();
  });
}
