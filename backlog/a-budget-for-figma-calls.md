# A budget for Figma calls

[**#3**](backlog.md#a-budget-for-figma-calls) · Ready · 2026-11-24

Figma limits how often its REST API and its MCP server may be called. It does not say how much of the limit is left: a successful response carries no count. gooder-figma-loop and the agents working with Figma can therefore hit a limit without noticing until Figma refuses. The design below counts the calls, keeps each kind under a budget below Figma's limit, and shows where the user stands.

## What Figma limits

Figma's own pages hold the numbers: [REST API rate limits](https://developers.figma.com/docs/rest-api/rate-limits/) and [MCP server rate limits and access](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/).

- **REST API.** Each endpoint belongs to a tier. Tier 1 covers files, nodes and image rendering; tier 2 comments and variables; tier 3 components, styles and metadata. Each tier has a limit per minute, which depends on the plan and the seat. A personal access token counts against its user, per plan, so every project that uses the same person's token shares one budget.
- **MCP server.** With a Full or Dev seat on a Professional plan: 200 calls a day and 10 a minute. The documentation does not say whether calls to the local Dev Mode MCP server count against them.
- **Refusal.** Figma answers HTTP 429 and sends, as response headers, how long to wait (`Retry-After`, in seconds), which plan tier applies and whether the seat counts as low or high.

## The design

### 1. A ledger of every REST call

The client appends one line to a ledger for every request: time, method, path, the endpoint's tier and the answer's status.

- **Where:** in the user's home folder (`~/.gooder-figma-loop/usage.jsonl`), not in a project, because the limit belongs to the user and plan.
- **Before each request:** the client counts the same tier's calls in the last minute. Near the budget it waits briefly; at the budget it stops with a message: how many calls were made, the budget, and when it can continue.
- **The budget:** about 80% of each limit, for a Full seat on a Professional plan. The REST figures are a best reading of Figma's table and must be checked against it when this is built.

  | Tier | Covers                       | Figma's limit (to check) | Budget      |
  | ---- | ---------------------------- | ------------------------ | ----------- |
  | 1    | file, nodes, images          | 15 a minute              | 12 a minute |
  | 2    | comments, variables          | 50 a minute              | 40 a minute |
  | 3    | components, styles, metadata | 100 a minute             | 80 a minute |
  | MCP  | remote MCP server            | 200 a day, 10 a minute   | 160 a day   |

  A setting in `.env` can change each budget.

### 2. Counting MCP calls with a Claude Code hook

An agent calls the Figma MCP server directly, outside gooder-figma-loop, so the package cannot count those calls. A Claude Code `PostToolUse` hook on the Figma MCP tools appends a line to the same ledger after each call: time, tool name, and whether it went to the remote or the local server. The local server's calls are counted separately, because it is not known whether they count against the 200.

The hook belongs in the settings of each project that uses Figma through an agent; the package ships it and documents how to add it.

### 3. A `usage` command

`gooder-figma-loop usage` reads the ledger and shows:

- REST calls per tier in the last minute and today, against the budget;
- MCP calls today, against the 200, remote and local apart;
- every refusal (429) with its wait time.

Check it before a larger job, such as rebuilding a board.

### 4. Read `Retry-After` from the header

`parseRetryAfter` in [errors.ts](../src/errors.ts) looks for the wait time in the response body. Figma sends it as the `Retry-After` header, so after a 429 the client waits its own back-off instead of the time Figma asks for. `FigmaApiError` needs to keep the response headers, and `withRetry` needs to read `Retry-After` from them. The body pattern can stay as a fallback.

## Routing calls to spare the limits

- **Comments** go over REST: one request lists every comment of a file.
- **Reading a board** goes to the local Dev Mode MCP server when Figma Desktop is running, and to the remote MCP server or REST otherwise.
- **Editing a board** goes through the remote MCP server's `use_figma`. Figma announced on 24 March 2026 that this will become a usage-based paid feature; it is free during the beta.
