# nlb-web-v2 documentation

Docs own the **why** and the **where**. Behaviour lives in code: each page links to the file that owns it. When a doc and the code disagree, the code wins. Fix the doc.

| Read this | When you need to |
|---|---|
| [getting-started.md](./getting-started.md) | Set up a local environment, run tests, understand the branch-to-environment flow |
| [system-architecture.md](./system-architecture.md) | Understand the runtime, Cloudflare bindings, auth, payments and the reasons behind them |
| [codebase-summary.md](./codebase-summary.md) | Find the module that owns a feature |
| [code-standards.md](./code-standards.md) | Write code that fits D1, the Worker runtime, i18n and the public API contract |
| [design-guidelines.md](./design-guidelines.md) | Work on UI: Constellation tokens, themes, motion, i18n copy |
| [blog-and-agent-management.md](./blog-and-agent-management.md) | Manage blog posts over REST, the `nlb` CLI or MCP |
| [toolkits/](./toolkits/README.md) | Use or change the `nlb` CLI, the MCP server, the shared contracts and the `nlb-submit` skill |
| [builder-league-adr.md](./builder-league-adr.md) | Understand Builder League scoring: the ledger, rulesets, caps, time windows, privacy and the rollout flag |
| [builder-league-runbook.md](./builder-league-runbook.md) | Operate the Builder League: moderation, appeals, replays, finalization, renders, privacy requests, pilot, flag, backups, costs |
| [live-runbook.md](./live-runbook.md) | Launch and operate NLB Live: Zoom secrets, first operators, rounds and events, OpenAPI publishing, retiring the old MCP Worker |
| [affiliate-program-adr.md](./affiliate-program-adr.md) | Understand the affiliate program: levels and incentive budget, attribution, the commission ledger, payouts, flags and launch gates |
| [affiliate-sharing.md](./affiliate-sharing.md) | Operate shared commissions, revenue tiers, FX, notifications and partial withdrawals |
| [courses.md](./courses.md) | Set up or operate paid course videos (Polar + Cloudflare Stream) |
| [sepay-payments.md](./sepay-payments.md) | Operate VietQR bank-transfer checkout through SePay: flow, prepaid memberships, prices, secrets, rollout |
| [membership-onboarding.md](./membership-onboarding.md) | Operate post-checkout onboarding: tier rules, Discord/Telegram access, jobs and cron, secrets, backfill, rollback |
| [website-chat.md](./website-chat.md) | Operate the Dewee website chat: agent setup, page actions, leads, identity, secrets |
| [deployment-guide.md](./deployment-guide.md) | Deploy, provision Cloudflare resources and secrets, apply D1 migrations |
| [data-migration-neon-to-d1.md](./data-migration-neon-to-d1.md) | Understand the one-way Neon → D1 data copy and its risks |
| [cutover-runbook.md](./cutover-runbook.md) | Move `nextlevelbuilder.io` from the Digitop account to hi@ |
| [project-roadmap.md](./project-roadmap.md) | See what is done, blocked and next |

Other authority surfaces:
- Root [`README.md`](../README.md): product overview, stack and public toolkit links.
- [`scripts/migrate/README.md`](../scripts/migrate/README.md): migration commands.
- [`/openapi.json`](https://nextlevelbuilder.io/openapi.json) lists all HTTP API routes, including site integrations and feature-gated operations. See [Polar exports](toolkits/mcp.md#polar-exports) for the administrator workflow.
- `/api/openapi.json` (built by [`lib/openapi.ts`](../lib/openapi.ts)): the REST contract, rendered at `/api-docs`.
- `plans/`: plans and reports. They are dated records, not current authority.
