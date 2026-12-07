CREATE TABLE "zetta"."server_metric_sample" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"instance_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"cpu" real,
	"load1" real,
	"mem_used" bigint NOT NULL,
	"mem_total" bigint NOT NULL,
	"swap_used" bigint NOT NULL,
	"disk_used" bigint,
	"disk_total" bigint,
	"net_rx" real,
	"net_tx" real,
	"rss" bigint NOT NULL,
	"heap" bigint NOT NULL,
	"loop_lag_ms" real NOT NULL,
	"requests" integer NOT NULL,
	"errors_4xx" integer NOT NULL,
	"errors_5xx" integer NOT NULL,
	"p50_ms" real,
	"p95_ms" real,
	"p99_ms" real
);
--> statement-breakpoint
CREATE INDEX "server_metric_sample_instance_at_idx" ON "zetta"."server_metric_sample" ("instance_id","at");