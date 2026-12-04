# Firecrawl plugin

Web pages as clean markdown for your bots.

- **Sign-in:** an API key for the cloud; nothing for Local; your server's key, if it asks for one, for your own server.
- **Tools:** `scrape`, `search`, `map`, `crawl`, `crawl_status`, `credits`.
- **Code:** `apps/server/src/modules/integrations/plugins/firecrawl.ts` and `apps/server/src/modules/firecrawl/`.

## Where it runs

Each person picks one in the plugin's settings.

| Choice        | Calls go to                    | Needs                                                                        |
| ------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| Cloud         | `https://api.firecrawl.dev`    | your key from firecrawl.dev                                                  |
| Local         | the Firecrawl this server runs | the administrator installs it once                                           |
| My own server | the address you type           | `https`, or a private address when the administrator allows private networks |

A cloud key (`fc-...`) is never sent anywhere but the cloud.

## Local

The administrator of the server installs it from **Plugins > Firecrawl**. A member sees an "Ask the administrator" button there, which puts a card in the administrator's Catch up; the member is told when Firecrawl is running.

Zetta runs five containers with Podman or Docker (`ZETTA_DOCKER_BIN` names the binary), from images pinned by digest: Redis, RabbitMQ, Postgres, a browser and the Firecrawl API. Their names start with `zetta-firecrawl-`.

- **Memory:** the container engine needs at least 3.5 GB; the stack uses about 2 GB at rest.
- **Disk:** about 4 GB of images.
- **Network:** only the API is published, on `127.0.0.1` and one port. Nothing is reachable from outside the server.
- **Restart:** the containers restart with the engine, and Zetta starts stopped ones when it boots.
- **Remove:** the same page. Containers and their data go; images stay, so installing again is quick.

The address is the server setting `firecrawlUrl` (Studio > Server settings). The administrator can put the address of a Firecrawl they run elsewhere there instead of installing one, and everyone's Local uses it.

Local needs a server that can run containers. A Zetta that itself runs inside a container without access to the host's engine cannot install it; use Cloud or your own server.

## Limits

- A bot can only ask for public `http(s)` pages, whatever the choice.
- `scrape` returns up to about 6,000 characters. A longer page is saved whole under `outputs/firecrawl/` in your code folder.
- `crawl` reads at most 100 pages and counts as a write, because it spends credits in the cloud. `crawl_status` saves each page as a file.
- `credits` works with the cloud only.
