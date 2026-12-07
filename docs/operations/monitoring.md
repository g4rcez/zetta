# Watching the server

The **Server** page (`/server`) shows how the machine, the Zetta server process, its database and its bots are doing, with charts, so you can look at a self-hosted install without a shell on the computer. Only whoever runs the server (the person who set it up, the root of the install) sees it: the link is in **All pages > Tools** and in the command palette for that person alone, and the server refuses everybody else.

Everything on the page is read only. It shows numbers and the shape of the work, never what is inside a workspace: no message, bot name or file.

## What each tab shows

The figures at the top are the last hour: CPU, memory, disk, how long the server has been up, requests a minute and server errors (5xx), the delay of the event loop, bot turns running, and the size of the database. A figure turns red past 90% (CPU, memory, disk), when the event loop runs 200 ms late and when the server answers with a 5xx; on the Database tab, also when connections near the limit.

| Tab            | What it shows                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**   | CPU, load average, memory, swap, network, disk space per file system, and the memory and event-loop delay of the Zetta process.                                                                                        |
| **Traffic**    | Requests a minute split into answered, 4xx and 5xx; median, 95th and 99th percentile of the time to answer; the answers by time taken; and the routes with the most requests, with their errors, over the last hour.   |
| **Bots**       | Bot turns (done, failed, stopped) and tokens used over time, the message queue by state, the background work the server runs (when it last ran, how long it took, how often it failed) and the server processes.       |
| **Database**   | Postgres version, size, connections against the limit, how many reads came from memory, transactions and rollbacks, deadlocks, the ten biggest tables, and the connections Zetta itself holds (in use, idle, waiting). |
| **Containers** | The containers this install started (bot runs, browsers, playgrounds, virtual machines and the Firecrawl stack) with their state, CPU, memory and age, from Docker or Podman on the computer.                          |
| **Logs**       | The newest entries of the server's log (the last 2,000), newest first. Filter by level and search the request line; **Pause** stops the list from moving, **Load older** reads further back.                           |

The range at the top right (1 hour, 24 hours, 7 days) applies to Overview, Traffic and Bots. Every choice on the page is in the address (`?tab=traffic&range=24h&level=error&q=/api`), so a link shows the same view.

## Where the numbers come from

- **The machine** is read every 5 seconds from the operating system: CPU time, load average, memory, swap, disk space and, on Linux, network bytes (`/proc`). On a Mac, memory is what Activity Monitor calls used (apps, wired and compressed), read with `vm_stat`, and the network chart says that the system does not report it.
- **Traffic** is counted by the server process for every request it answers, by the route it matched (`/api/bots/:id`, never the address with the id), so the table cannot grow with the ids people open. Health checks, the page's own requests and the connections that stay open on purpose (the event channel and chat streams) are left out.
- **The log** is kept in the process's memory as plain fields: the time, the level, the request line without its query string, the status, how long it took and a short error message. No header or body is kept.
- **The database** is read with the same restricted database role the app uses for everything else, from Postgres's statistics for the database (`pg_stat_database`, the size, the app's tables) and from the counters of Zetta's own connection pool. The page never uses a stronger database role. A restricted role cannot see another session's state or query, so the page does not list sessions or running queries.
- **The bots** are counted over every workspace from the audit trail (closed values such as `ok` and `failed`, and token counts) and the message queue.

## How long it keeps the history

The last hour of readings is kept in the server's memory (one every 5 seconds). Once a minute the server also saves one averaged row to the database (`server_metric_sample`), and keeps those for 7 days. The 24-hour and 7-day charts are drawn from the rows, and the 1-hour chart lays the readings in memory over the rows saved before, so a chart is not empty after a restart or an update. A moment with no reading (the server was off) is a gap in the line, not a zero.

## Several server processes

With more than one process ([scaling.md](scaling.md)) each one reads its own machine and counts its own requests. The panels about the machine, the Zetta process, the traffic, the log and the containers are those of **the process that answers**, and the heading of the page names it; behind a load balancer that can change from one refresh to the next. The history charts follow one process: when more than one is running, **History of** above the charts chooses it. The database, the bots and the table of server processes are the same whichever answers.

## Limits

- The traffic counters, the routes table and the log are in memory: they start again when the process restarts. The history charts do not, because they come from the saved minutes.
- The routes table covers the last hour, whatever range is chosen.
- Network counters and per-file-system disk space need the platform to report them; a chart or row says so when it cannot.
- The container list needs Docker or Podman on the computer, reachable by the server process. Without one the tab says so. Zetta's own containers are found by their name (`zetta-run-…`, `zetta-browser-…`, `zetta-playground-…`, `zetta-firecrawl-…`, `zetta-vm-…`), so containers of anything else are not listed.
- The page runs with the permissions of the Zetta process and of the app's database role, and asks for no more: the machine is read as the user the server runs as, and the container list uses the Docker or Podman the server already uses.
