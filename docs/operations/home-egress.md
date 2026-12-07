# Requests through a person's computer

Sites often refuse a server's data-centre address ("Sign in to confirm you're not a bot", a 403, a 429). Zetta can send that one request out through the computer of the person a bot works for, using the Zetta desktop app, so the site sees their connection. The person decides, site by site.

The design and the wire format are in [the desktop app decision](../decisions/desktop-app.md).

## What uses it

| Where                                              | How                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| YouTube downloader and video transcription plugins | The plugin's **Network** field: automatic (try the server first, then the computer after a bot check, a 403 or a 429), always this server, always your computer. See [YouTube downloader](youtube-downloader.md).                                                                        |
| A bot's shell                                      | `ZETTA_HOME_PROXY` is set in the run's environment when a computer is ready. The bot is told to use it only for a blocked request (`curl --proxy "$ZETTA_HOME_PROXY"`). It is never `HTTPS_PROXY`, so the engine's own traffic stays on the server. Empty when no computer is ready.     |
| A bot's browser                                    | `{"action":"open","via":"computer"}` starts that bot's browser behind a proxy of its own that goes out the same way. It needs the server to run browsers in containers (`ZETTA_BROWSER_RUNTIME=docker`); on a server that runs browsers on the host it answers that it is not supported. |
| The administrator's proxy                          | When no computer is shared with the bot, the address in **Studio > Settings > Proxy for sites that block this server** is used instead (an `http(s)://host:port` address, no user name or password).                                                                                     |

## Turning it on and off

The administrator's **Let blocked requests go out through a person's computer** setting (`homeEgress`, Studio > Settings) is **on** by default. Off, no request leaves through a computer or a proxy, nobody is asked, a lease that is already open carries nothing more (each connection checks the switch, within five seconds), and plugins and bots behave as they did before. Use it as the switch to pull if something goes wrong.

## What a person does

1. Open the Zetta desktop app, add the server and choose **Connect** (sign in once).
2. Choose **Share this computer** for that server.
3. In Studio > Computers > Your computers, share the computer with the bots that may use it.

The first time a bot needs a site, the app asks: _Operator on Cloud wants to reach this site through your connection: youtube.com_ with **Allow once** (five minutes), **Always allow youtube.com**, or **Deny**. A site's own names count as one question (`youtube.com`, `googlevideo.com`, `ytimg.com`, `youtu.be`). **Pause** in the app, or **Stop sharing**, ends everything at once.

## Limits

- Ports 80 and 443 only, and only public addresses. The server checks, and the app checks again: it resolves the name itself, refuses unless every address is public, and connects to the address it checked.
- The app asks before it looks a name up. At most three questions per server are open at once, and a site the person refused is not asked about again for two minutes. A question nobody answers in two minutes is a refusal.
- 2 GB per server per day through one computer (the app's own setting); at the cap new connections are refused and running ones are cut.
- A connection that carries nothing for five minutes is closed. A lease lasts at most 30 minutes, holds at most 64 connections at once, and ends with the run.
- Shared hosting names (`github.io`, `vercel.app`, `s3.amazonaws.com` and similar) count as one site per tenant, not one site for the whole host.
- The administrator's proxy takes no user name or password.
- On Linux the proxy also listens on the container network's gateway address (a private address, never every interface) so a bot's container can reach it. On a Mac or Windows engine a container reaches it through the engine's host name (`host.containers.internal`, `host.docker.internal`).
- A bot's browser through a computer needs containers, and a Linux server (an engine running in a Mac's virtual machine cannot reach the unix socket a host process creates, for any isolated browser).
- The URL a bot is given for its shell (and the one the plugin gives yt-dlp) holds a secret that lasts as long as the lease. It is not written to logs, audit rows or stored step output (displayed commands and output mask it). On a server host, the plugin's yt-dlp process line shows it to other users of that host for the length of the run.

## Checking a deployment

- The computer is listed as **Online** in Studio > Computers > Your computers, with the line saying it can send a bot's web requests out from that computer.
- After a request went through it, an audit row `device:egress` exists for the person, the bot and the computer (never the address or content).
- In the desktop app, **Sharing this computer** shows the pending question, and the server's row shows **Signed in.**

## Troubleshooting

| What a bot sees                                                   | Why and what to do                                                                                                                              |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| "Share this computer" in an error, or an empty `ZETTA_HOME_PROXY` | No computer is ready: open the desktop app, turn on **Share this computer** for this server, and share the computer with this bot.              |
| `COMPUTER_REFUSED`                                                | The person said no (or did not answer) for that site, or it was refused in the last two minutes. Ask them to allow the site.                    |
| The bot check text, even in automatic mode                        | The computer could not carry the retry. The plugin says why (nobody shared, the person refused, over the daily cap).                            |
| 403 from the proxy                                                | The computer is no longer shared with that bot, the switch is off, or the person refused the site.                                              |
| 502 from the proxy                                                | The site could not be reached, the lease already holds its 64 connections, or the person's app has three questions open. Try again in a moment. |
