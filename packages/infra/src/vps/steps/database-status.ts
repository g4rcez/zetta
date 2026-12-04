// A report on the database, read on the server itself: Postgres has no port to ask from anywhere else.
import { APP_USER, DATABASE, DATABASE_URL, PATHS } from "../layout";
import { quote, step } from "../../core/shell";

/** The exit status of a report that worked and found something to fix. */
export const DATABASE_PROBLEMS = 3;

/** What the report calls a problem. */
export const LIMITS = {
  /** Percent of `max_connections` in use. */
  connections: 85,
  /** Percent of the data disk in use. */
  disk: 90,
  /** Seconds a transaction may stay open: an old one keeps vacuum from cleaning up after it. */
  transactionSeconds: 900,
  /** Hours since the newest backup; the timer makes one a night. */
  backupHours: 30,
  /** Transaction ids used since the last freeze. Postgres stops taking writes near 2 billion. */
  transactionAge: 1_500_000_000,
};

/** Runs as root. Reads only. */
export const databaseStatusStep = () =>
  step(
    "database-status",
    "Database",
    `
CHANGED=1
PROBLEMS=0
problem() { PROBLEMS=$((PROBLEMS + 1)); printf '    PROBLEM: %s\\n' "$*"; }
row() { printf '    %-22s %s\\n' "$1" "$2"; }
cd /
row service "$(systemctl is-active postgresql || true)"
if ! runuser -u postgres -- pg_isready -q -h /run/postgresql; then
  journalctl -u postgresql -n 20 --no-pager >&2 || true
  fail "Postgres does not accept connections. Its log is above; the service: systemctl status postgresql"
fi
sql() { runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -tAq -d ${DATABASE} "$@"; }
row version "$(sql -c 'SHOW server_version')"
row "running since" "$(sql -c "SELECT to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC'")"
row extensions "$(sql -c "SELECT coalesce(string_agg(extname || ' ' || extversion, ', ' ORDER BY extname), 'none') FROM pg_extension WHERE extname <> 'plpgsql'")"
row size "$(sql -c "SELECT pg_size_pretty(pg_database_size('${DATABASE}'))")"

disk=$(df -P ${PATHS.pgData} | awk 'NR == 2 { sub("%", "", $5); print $5 }')
row disk "$(df -Ph ${PATHS.pgData} | awk 'NR == 2 { print $4 " free of " $2 }') ($disk% used)"
[ "$disk" -lt ${LIMITS.disk} ] || problem "the disk of the database is $disk% full"

read -r used max active idle stuck waiting <<<"$(sql -F ' ' -c "
  SELECT count(*), current_setting('max_connections'),
    count(*) FILTER (WHERE state = 'active'), count(*) FILTER (WHERE state = 'idle'),
    count(*) FILTER (WHERE state LIKE 'idle in transaction%'), count(*) FILTER (WHERE wait_event_type = 'Lock')
  FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()")"
row connections "$used of $max ($active active, $idle idle, $stuck idle in a transaction, $waiting waiting for a lock)"
[ "$((used * 100))" -lt "$((max * ${LIMITS.connections}))" ] || problem "$used of $max connections are in use"
oldest=$(sql -c "SELECT coalesce(max(extract(epoch FROM now() - xact_start))::int, 0) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()")
row "oldest transaction" "$oldest s"
[ "$oldest" -lt ${LIMITS.transactionSeconds} ] || problem "a transaction has been open for $oldest s; find it: SELECT pid, state, query FROM pg_stat_activity ORDER BY xact_start"

if [ "$(sql -c "SELECT rolsuper FROM pg_roles WHERE rolname = '${APP_USER}'")" = t ]; then
  problem "the role ${APP_USER} is a superuser; unless a migration is running right now, run bootstrap to take that back"
fi
if [ -e ${PATHS.current} ]; then
  pending=$(cd / && runuser -u ${APP_USER} -- env HOME=${PATHS.home} DATABASE_URL=${quote(DATABASE_URL)} ${PATHS.server} migrate --pending 2>/dev/null || echo unknown)
  row "migrations waiting" "$pending"
  case "$pending" in 0) ;; unknown) problem "the running release could not say which migrations are waiting" ;; *) problem "$pending migrations are waiting: run the migrate command" ;; esac
else
  row "migrations waiting" "nothing is deployed yet"
fi

read -r hit deadlocks temp checksums <<<"$(sql -F ' ' -c "
  SELECT coalesce(round(100.0 * blks_hit / nullif(blks_hit + blks_read, 0), 1)::text, '-'), deadlocks, temp_files, coalesce(checksum_failures, 0)
  FROM pg_stat_database WHERE datname = '${DATABASE}'")"
row "read from memory" "$hit% of the blocks"
row "deadlocks" "$deadlocks since the counters were reset"
row "queries using disk" "$temp temporary files (raise work_mem when this grows fast)"
[ "$checksums" = 0 ] || problem "$checksums pages failed their checksum: the disk is damaging data. Restore a backup on healthy storage"
invalid=$(sql -c "SELECT count(*) FROM pg_index WHERE NOT indisvalid")
[ "$invalid" = 0 ] || problem "$invalid indexes are not valid (a build was cut off); rebuild them with REINDEX"
age=$(sql -c "SELECT max(age(datfrozenxid)) FROM pg_database")
[ "$age" -lt ${LIMITS.transactionAge} ] || problem "transaction ids are running out ($age used); run VACUUM FREEZE soon"

note "largest tables:"
sql -c "
  SELECT format('  %-34s %10s %12s rows %10s dead   vacuumed %s', relname, pg_size_pretty(pg_total_relation_size(relid)), n_live_tup, n_dead_tup,
    coalesce(to_char(greatest(last_autovacuum, last_vacuum), 'YYYY-MM-DD'), 'never'))
  FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 8" | while IFS= read -r line; do note "$line"; done

# With no backup folder yet, find fails: that is "no backup", not a broken report.
newest=$( (find ${PATHS.backups} -mindepth 2 -maxdepth 2 -type d -name '2*' -printf '%f %p\\n' 2>/dev/null || true) | sort | tail -n 1 | cut -d' ' -f2-)
if [ -z "$newest" ]; then
  problem "there is no backup yet: run the backup command"
else
  hours=$(( ($(date +%s) - $(stat -c %Y "$newest")) / 3600 ))
  row "newest backup" "$newest ($(du -sh "$newest" | cut -f1), $hours h ago)"
  [ "$hours" -lt ${LIMITS.backupHours} ] || problem "the newest backup is $hours h old"
fi
systemctl is-active --quiet zetta-backup.timer || problem "the nightly backup timer is not running"
result=$(systemctl show zetta-backup.service -p Result --value)
[ "$result" = success ] || problem "the last nightly backup ended with: $result (journalctl -u zetta-backup)"

if [ "$PROBLEMS" = 0 ]; then note "no problems found"; else exit ${DATABASE_PROBLEMS}; fi
`,
  );
