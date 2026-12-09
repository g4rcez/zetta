import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..", "..");

type Service = {
  image?: string;
  restart?: string;
  command?: string[];
  environment?: Record<string, string>;
  depends_on?: Record<string, { condition?: string }>;
};
type Compose = { services: Record<string, Service> };

const readCompose = (): Compose =>
  Bun.YAML.parse(readFileSync(join(root, "docker-compose.yml"), "utf8")) as Compose;

/** What keeps a new database and an update from starting the server on a schema that is behind the code. */
function assertMigrateWiring(compose: Compose) {
  const { server, migrate } = compose.services;
  expect(migrate).toBeDefined();
  expect(migrate!.command?.at(-1)).toBe("packages/db/scripts/migrate.ts");
  expect(migrate!.restart).toBe("no");
  expect(server!.image).toBeTruthy();
  expect(migrate!.image).toBe(server!.image);
  expect(server!.depends_on?.migrate?.condition).toBe("service_completed_successfully");
  expect(migrate!.depends_on?.postgres?.condition).toBe("service_healthy");
  expect(migrate!.environment?.DATABASE_URL).toBeTruthy();
  expect(migrate!.environment?.DATABASE_URL).toBe(server!.environment?.DATABASE_URL);
}

describe("docker-compose.yml migrate step", () => {
  test("a one-shot migrate service runs first and the server waits for it to finish", () => {
    assertMigrateWiring(readCompose());
  });

  test("the check catches a server that only waits for the step to start", () => {
    const broken = structuredClone(readCompose());
    broken.services.server!.depends_on!.migrate!.condition = "service_started";
    expect(() => assertMigrateWiring(broken)).toThrow();
  });

  test("the check catches a migrate step pointed at another database", () => {
    const broken = structuredClone(readCompose());
    broken.services.migrate!.environment!.DATABASE_URL =
      "postgresql://postgres:x@elsewhere:5432/zetta";
    expect(() => assertMigrateWiring(broken)).toThrow();
  });

  test("the script is in the server image: the Dockerfile copies the whole builder tree", () => {
    expect(existsSync(join(root, "packages/db/scripts/migrate.ts"))).toBe(true);
    const dockerfile = readFileSync(join(root, "apps/server/Dockerfile"), "utf8");
    expect(dockerfile).toContain("COPY --from=builder /app /app");
  });
});
