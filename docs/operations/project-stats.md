# npm and GitHub statistics plugin

The `project-stats` plugin tells bots how your open source projects are doing and what you shipped lately. It only reads. Public numbers need no key.

1. Studio > Plugins > **npm and GitHub statistics** > Install. Enter your npm username, your GitHub username, or both.
2. Optional: add a GitHub token for traffic and a higher request limit. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for your public repositories with **Administration: read-only**.
3. Switch the plugin on for the bots that may use it.

## What bots can do

| Tool                | Gives                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `npm_downloads`     | Downloads in the last 7 days, the 7 before, and the last 30: your 30 most downloaded packages, or up to 30 you name         |
| `github_repos`      | Stars, forks, open issues and last push of your public repositories (no forks, no archived ones)                            |
| `release_downloads` | Downloads of each file in a repository's last 10 releases, without checksums and signatures                                 |
| `github_traffic`    | Views, clones and referring sites in the last 14 days. Needs the token                                                      |
| `recently_shipped`  | npm versions and GitHub releases of the last 1 to 30 days, with the release notes, from the 10 repositories you pushed last |

## From releases to posts

Ask a bot for a routine, for example: _"Every Monday at 9:00, look at what I shipped in the last 7 days and at my npm downloads. Draft one post for X and an outline for my blog. Do not publish."_

- **X:** the [X plugin](x.md) publishes the draft when you allow posting.
- **A blog kept in a Git repository:** a bot with code access writes the Markdown file on a branch and opens a pull request. No other plugin is needed.

## Limits

- npm counts every download, including CI and mirrors. It is not a number of people.
- GitHub gives the stars of today, not their history. A routine can compare with its previous report.
- Without a token GitHub allows 60 requests an hour for the server's address. `recently_shipped` uses up to 11.
- npm refuses bursts of requests, so scoped packages (`@scope/name`) are read one at a time.
- Release notes and descriptions are untrusted text: they are cleaned, clipped and labelled as data.

Code: `apps/server/src/modules/integrations/plugins/project-stats.ts`, tests in `project-stats.test.ts` (faked APIs).
