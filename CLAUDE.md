# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

A Claude Code plugin (`xorio`) providing development workflows: test generation, code cleanup, polishing, review, security auditing, and commit message creation. Supports Rust, TypeScript, and Python projects, with framework-specific standards for egui, React, Vue.js, Three.js, SparkJS, Docker, and AWS.

## Plugin Architecture

```
.claude-plugin/plugin.json       ← plugin manifest (name, version, metadata)
.claude-plugin/marketplace.json  ← marketplace manifest: xorio (source ./) + the mods under mods/ (repo self-installs via /plugin marketplace add)
agents/                          ← autonomous subagents (launched via Task tool)
commands/                        ← slash commands (/xorio:tests, /xorio:polish, etc.)
hooks/                           ← hooks.json (SessionStart context injection + two PreToolUse guards) + block-secret-file-reads.mjs + confine-malware-scanner.mjs
mods/                            ← separate plugins built on the function-hooks API (mods), each its own marketplace entry
rules/                           ← injected context: design principles (planning.md), tool usage guide (tools.md)
skills/                          ← skill workflows (SKILL.md + references/ for standards)
```

The repo doubles as a marketplace: `marketplace.json` lets users `/plugin marketplace add radumarias/xorio-claude-plugin` then `/plugin install xorio@xorio`, and optionally `/plugin install doc-preview@xorio`. For local development use `--plugin-dir` instead (see [Installation for Development](#installation-for-development)).

### Component Relationships

The `/xorio:tests` command is the primary workflow entry point. It orchestrates:
1. Language/framework detection from file extensions and dependency files
2. Loading matching standards from `skills/tests/references/test-standards-{lang}.md`
3. Launching `test-analyzer` agent (analysis only, no writes)
4. Optionally launching `test-docs-advisor` agent in parallel (read-only)
5. User selects which gaps to fill
6. Launching `test-generator` agent(s) (one per language, writes tests)

The `/xorio:polish` command chains (`skills/polish/SKILL.md`): `pr-review-toolkit:code-simplifier` → `cleanup-code` skill → `pr-review-toolkit:code-reviewer` → `xorio:security-auditor` → `superpowers:code-reviewer` (standards validation) → language validation → `claude-md-management:revise-claude-md`. Can run autonomously via `--auto` flag (uses `ralph-wiggum:ralph-loop`, default 3 iterations).

The `/xorio:review` command chains (`skills/review/SKILL.md`): `superpowers:code-reviewer` (standards validation) → `pr-review-toolkit:review-pr` → built-in `/code-review max` (Claude Code's built-in command, run at max effort on the local diff) → `pr-review-toolkit:code-simplifier` → `claude-md-management:revise-claude-md`. The `review-pr` step STOPs to let the user choose which findings to fix before any are applied, so this pipeline cannot be automated with ralph-wiggum.

Use `/xorio:guide` for an interactive walkthrough of available workflows with context-aware recommendations.

Use `/xorio:check-deps` to verify all required external plugins and MCP servers are installed.

Standalone commands (not part of larger pipelines):
- `/xorio:commit-message` — generates a git commit message from staged + unstaged changes
- `/xorio:root-cause` — evidence-grounded 5 Whys root cause analysis (grounds each causal link in git/grep/repro evidence; `--deep` adds a multi-agent causal-tree investigation via the Workflow tool)
- `/xorio:review-pr` — ultracode multi-agent PR review (multi-lens findings, adversarial validation, verified fixes, looped to convergence); the opt-in `--fable` flag runs the best-model (STRONG-tier) agents on Fable at max effort — the surgical middle ground between the default (mixed tiers) and `review-pr-mythos` (all-Fable)
- `/xorio:review-pr-mythos` — all-Fable variant of `review-pr` (every agent on Fable with max thinking)
- `/xorio:preview` — Markdown/Mermaid preview pane; answered by the `doc-preview` mod (see [Mods](#mods-mods)), the command file itself only tells the user how to install the mod

Standalone skills (directly invocable, not orchestrated by a command):
- `brainstorm` / `brainstorm-mythos` — multi-agent ideation fan-out via the Workflow tool; the orchestration script is `workflow.js` next to each SKILL.md, launched via `scriptPath: "${CLAUDE_PLUGIN_ROOT}/skills/{name}/workflow.js"`. `brainstorm` mixes model tiers (the opt-in `--fable` flag pins the STRONG tier to Fable at max effort — the best-model agents only, cheaper than all-Fable); `brainstorm-mythos` runs every agent on Fable with max thinking. Both `--fable` flags (here and on `review-pr`) mirror the `team-forming` `--fable` logic: upgrade only the strongest-tier agents to Fable, leaving cheaper tiers untouched.
- `review-loop` — multi-round audit loop (simplify → parallel finders → adversarial verify → fix → repeat until dry), also Workflow-driven with its own `workflow.js`
- `generate-tests-coverage` / `generate-tests-module` — test generation entry points that reuse the `test-analyzer`/`test-generator`/`test-docs-advisor` agents and load standards from `skills/tests/references/`
- `team-forming` — composes and spawns an agent team for one task-group. A MAX-tier architect/planner (latest Opus + ultrathink today) runs first to design the work and recommend the team composition, then stays on as a standing advisor that teammates consult (its design doc is also persisted to `~/.claude/teams-state/` so clarification survives the architect); an optional Phase −1 recon (default-on, `--no-explore` to skip, auto-skipped when there is no architect or `feature-dev` is absent) first runs feature-dev's `code-explorer` as a one-shot to hand the architect a distilled codebase map so its MAX budget goes to design not discovery; an independent MAX-tier reviewer then gates the plan (a default-on Adversarial Plan-Review Gate) before the team forms; a default-on Human Plan-Approval Checkpoint then lets the user Approve/Revise/Abort the accepted plan (skip with `--no-confirm-plan`; auto-skipped when there is no architect) before wave 1; the cascade then derives any remaining roles, builds disposition-based prompts, and spawns via `TeamCreate`/`Agent`. The verification roles — a `code-reviewer` (static) and a `qa-tester` (behavioural, included when the deliverable is runnable), split so each lens gets full attention — are likewise pinned to MAX. For task-groups that build or reshape visual UI, the architect composes a `frontend-developer` role (a developer specialisation) that invokes the `frontend-design` skill for aesthetic direction *before* writing components — HIGH tier when the UI is design-heavy; pure frontend logic/plumbing uses a generic developer instead. The top tier is defined once in the skill's **Model tiers** table and resolves to the most capable model available (`opus` today), so no edit is needed when a stronger model ships; MAX roles spawn at `effort="max"`, and the opt-in `--fable` flag resolves the top tier to `fable` (instead of `opus`) for the best-model roles (architect, plan-reviewer, code-reviewer, qa-tester). State lives under `~/.claude/teams-state/` (independent of plugin location). Trigger phrases: "form team", "create team", "compose team".
- `mallware-check` — staged, critical-first malware scan of an untrusted folder before it is installed, opened or run (`/xorio:mallware-check [path] [--full] [--fable] [question]`; a wrong path fails instead of falling back to cwd). Three stages, each reported live: (1) `sweep.mjs`, a deterministic stdlib-only Node script next to SKILL.md (pattern tables in `sweep-tables.mjs`, tests in `sweep.test.mjs`) that in seconds finds code hidden off-screen, known-campaign indicators, masquerading files, and every command that runs by itself together with the files it starts and the local modules those files load; (2) the `triggers` lens (what executes on install, folder open, git operations, AI-assistant loads); (3) the `code`, `exfil`, `instructions` and `provenance` lenses in parallel. Each lens is one `malware-scanner` agent on the top tier at max effort (`opus` today; the opt-in `--fable` flag resolves it to `fable`, mirroring the `team-forming` logic); its only tool is Bash and it reads the target solely through the sweep's subcommands (`lens`, `ledger`, `show`, `grep`, `history`), which the skill's `allowed-tools` pre-approves for the agents too and to which the `confine-malware-scanner` hook holds them (see [Hook Design](#hook-design)); its working brief is `references/lens-{name}.md`, fetched with `sweep.mjs brief <lens>`. Sweep findings are `CRITICAL` (mechanical and final), `REVIEW` (a lead a lens confirms or dismisses), `READ` (a file no pattern can vouch for, so a lens reads it whole) or `INFO`; every REVIEW/READ item has a stable id, and the orchestrator checks each lens's answers with `sweep.mjs ledger <lens> --answered …`, so the verdict (SAFE / SUSPICIOUS / DANGEROUS / INCOMPLETE) is computed from the sweep, the ledgers and the enumerated findings, never from a lens saying it is done or from text in the target. The first confirmed CRITICAL sends a notification and asks once whether to stop or continue; `--full` runs all five lenses with no stop point. Strictly read-only, nothing in the target is executed; scan an untrusted clone from a *parent* directory so the clone's `.claude/` config and `CLAUDE.md` are not loaded as the session's own.

### Agent Design Conventions

- Agents use YAML frontmatter: `name`, `description`, `color`, `model`, `tools`. Auto-discoverable agents include `<example>` tags in their description; internal pipeline agents use a "Do NOT invoke directly" description instead.
- Analysis agents (test-analyzer, test-docs-advisor, security-auditor, malware-scanner) are read-only — they never write files. `malware-scanner` is narrower still: its only tool is Bash, and both its brief and the `confine-malware-scanner` hook hold it to the scanner's own `sweep.mjs` command
- Generator agents (test-generator) can read, write, edit, and run validation commands
- Agent `model` choices: `opus` for security auditing (security-auditor), `sonnet` for analysis/generation (test-analyzer, test-generator), `haiku` for lighter tasks (test-docs-advisor); `inherit` plus `effort: max` for malware-scanner (the skill passes the top tier explicitly at launch)

### Skill Design Conventions (per Anthropic's Complete Guide to Building Skills)

Skills follow the progressive disclosure pattern (3 levels):
1. **First level (frontmatter):** Always in Claude's system prompt. Description must include WHAT + WHEN (trigger phrases) + KEY CAPABILITIES. Under 1024 chars, no XML tags.
2. **Second level (SKILL.md body):** Loaded when Claude thinks the skill is relevant. Core workflow instructions.
3. **Third level (references/):** Supporting files loaded only as needed. Standards, templates, detailed docs.

Conventions:
- Every skill is automatically user-invocable as `/xorio:{name}` (commands and skills are unified in Claude Code; no command file is needed to expose a skill). `argument-hint` drives the autocomplete hint. `disable-model-invocation: true` makes a skill slash-only (Claude won't auto-trigger it); on a command/skill name collision the skill takes precedence.
- Each skill lives in `skills/{name}/SKILL.md` with a `references/` subdirectory for supporting docs
- Skills use YAML frontmatter: `name` (kebab-case, must match folder name), `description`, `argument-hint`, `metadata`
- Description formula: `[What it does] + [When to use it with trigger phrases] + [Key capabilities]`
- Language-specific standards go in `references/` (e.g., `skills/tests/references/test-standards-rust.md`)
- Skills detect languages from file extensions and dependency files, then load only matching standards
- Include a `## Troubleshooting` section for common failure modes

### Command Design Conventions

- Commands use YAML frontmatter: `description`, `argument-hint`, `allowed-tools`
- Commands parse `$ARGUMENTS` for flags and paths
- Commands delegate to skills/agents — they are thin orchestration layers
- `${CLAUDE_PLUGIN_ROOT}` references the plugin root directory in file paths

### Hook Design

`hooks.json` registers three hooks:

- `SessionStart` — injects `rules/planning.md` and `rules/tools.md` into every session, establishing design principles (SOLID, KISS, DRY, YAGNI, CoC, LoD) and tool usage guidance.
- `PreToolUse(Bash|Read|Grep)` — runs `hooks/block-secret-file-reads.mjs` (invoked as `node ${CLAUDE_PLUGIN_ROOT}/hooks/...`), a deny-only guard for reading secret / private-data files (`.env`, `.secrets`, key/cert files, `id_rsa*`, `credentials`, `.pgpass`, `.netrc`). It covers **all three** content-reading vectors with one script: the *shell* vector (Bash — inspects `tool_input.command`, with quoted segments stripped so a mere mention isn't tripped), the *tool* vector (Read — inspects `tool_input.file_path`), and the *search* vector (Grep — whose `output_mode:"content"` returns file lines, so it inspects the path-like `tool_input.path` / `tool_input.glob`, never the search `pattern`). It emits a `deny` decision only on a bare protected-file reference; `*.example` templates stay allowed. Stdlib-only Node, no config, never reads file contents.

  On a personal machine the Read vector is normally handled by a declarative `permissions.deny` in `~/.claude/settings.json`, but **a plugin cannot ship permission rules** — a plugin's `settings.json` only honors `agent` / `subagentStatusLine`, and a `permissions` key is silently ignored. Hence the hook covers Read directly so plugin consumers inherit the protection. This script is a (superset) copy of the maintainer's personal `~/.claude/hooks/` guard; both fire harmlessly if a user already runs their own. Caveat: matching is by filename, so a source file named like a secret (e.g. `credentials.ts`) is also denied — consistent with the Bash behavior; narrow `RULES` if needed.

- `PreToolUse(Bash)` — runs `hooks/confine-malware-scanner.mjs`, a deny-only guard that holds the `malware-scanner` agent to the scanner's own sweep. The hook event names the calling agent (`agent_type`, absent in the main session); for `xorio:malware-scanner` a Bash call is denied unless it is `node <this plugin>/skills/mallware-check/sweep.mjs …` written as one plain command. "Plain" is a deliberately small grammar rather than shell parsing: bare words of `[A-Za-z0-9_@%+=:,./-]`, `'…'`, and `"…"` without `$`, backtick, backslash or `!`; anything else outside quotes (pipes, lists, redirection, substitution, variables, globs, a leading `VAR=`) is refused, the script must be named by an absolute path (so the word after `node` can be neither a node option nor a subcommand such as `inspect`, whatever file names a scanned tree holds), and it is compared by real path so a look-alike `skills/mallware-check/sweep.mjs` inside a scanned tree does not pass. Every other agent and the main session pass untouched. The agents have read attacker-written text, so "run nothing from the target" is enforced here and not left to the agent's brief; widen the grammar only with a test for the new shape in `hooks/confine-malware-scanner.test.mjs`. One limit to know: the guard pins the program, not its arguments. `--root` may name any directory, so a lens that text in the target has talked round can still read files outside the scanned tree through the sweep (never protected-name files: the sweep refuses to print those wherever they are). It has no way to write, execute or send what it reads.

### Mods (`mods/`)

Each folder under `mods/` is a separate plugin with its own `.claude-plugin/plugin.json` and its own `marketplace.json` entry (`"source": "./mods/<name>"`). They are written as **mods**: `hooks/hooks.json` names one TypeScript hooks module (`{ "modules": ["./register.tsx"] }`) that exports `register(on)` and runs on Claude Code's function-hooks API (early access, no DOM or Node; everything goes through `$`). The xorio plugin never loads them: it only reads its own root folders.

- `doc-preview` — `/xorio:preview [path]` (file picker without a path), a pane that renders Markdown and Mermaid, and a band above the prompt offering the `.md`/`.mmd` files Claude writes (Write/Edit `tool.call` hooks) and the ```` ```mermaid ```` blocks in its replies (`session.append` hook). Diagrams are drawn by pele (vendored in `hooks/vendor/pele.js`; no WebAssembly in the mod engine, so PNGs for kitty/Ghostty go through the `resvg` or `rsvg-convert` CLI, `mmdc` as fallback) as SVG on desktop/VS Code (light/dark via `prefers-color-scheme`), PNG on kitty/Ghostty (in the scheme of Claude Code's `theme` setting, redrawn on a `config.set`), `mermaid-ascii` text elsewhere in the terminal; "open in browser" writes a self-contained page to `~/.cache/claude-doc-preview/`. See `mods/doc-preview/README.md`.

A mod's slash command can't carry the `xorio:` namespace: `$.command.register` names have no colon and run as `/<name>`. So `/xorio:preview` is a command file in xorio (`commands/preview.md`), and the mod hooks `command.run` for `xorio:preview` and answers without `next`, so the file's text never reaches the model. The text only runs when the mod is absent, and tells the user how to install it. Without xorio's command, the mod registers a plain `/preview` fallback at session start.

Conventions:
- A function that receives `$` must be declared at the top of the hooks module (a function declaration or a const bound to one); the engine refuses to load a module that passes `$` to a closure defined inside `register`.
- `$.state` values are declared in the mod's `types/index.d.ts` and named in `plugin.json` as `"types"`; pure helpers live apart from the hooks module (`hooks/docs.ts`) so tests reach them without `$`.
- Hooks that wrap `next(e)` on `tool.call` / `session.append` get `.catch(($, e, next) => next(e))`: in a catch handler `next` is replay-safe, so a failing mod never blocks or re-runs a tool.
- Tests are `tests/*.test.tsx`, run by `claude plugin test mods/<name>`. Use `.tsx` even without JSX: the repo's bare `node --test` (the hook guard's suite) also runs `*.test.ts` files and would fail on them.
- `.claude-plugin/types/` inside a mod is written by Claude Code on every load (API declarations + the `tsconfig.json` the mod's own extends) and ignores itself; don't commit or edit it.

## Development Workflow

To test changes, edit files directly and restart your Claude Code session. No build step required.

### Adding a New Test Standard

1. Create `skills/tests/references/test-standards-{name}.md`
2. Add detection logic in `skills/tests/SKILL.md` (Step 1) and `commands/tests.md` (Step 1)

### Adding a New Cleanup Standard

1. Create `skills/cleanup-code/references/standards-{name}.md`
2. Add detection logic in `skills/cleanup-code/SKILL.md` (Step 1)

### Maintaining the Malware Scanner

1. Known-campaign indicators rotate: add new ones to `KCI` in `skills/mallware-check/sweep-tables.mjs`. Docs, briefs and tests never quote an indicator literally (the scanner would flag its own files); the tests build them from parts
2. A new auto-run surface or command red flag goes in the tables of `sweep-tables.mjs`; every pattern there needs a sample in the tests (one test fails if a pattern has none)
3. Mechanical `CRITICAL` is reserved for what needs no judgment (precisely extracted auto-run commands, unambiguous content signatures). An exemption may lower a finding to `REVIEW` only when the file cannot supply the exempting context itself; nothing attacker-shaped goes to `INFO` or disappears
4. Run `node --test skills/mallware-check/sweep.test.mjs` (the repo's bare `node --test` runs it with the hook guard's suite), then scan this repo itself: `node skills/mallware-check/sweep.mjs scan` must report 0 CRITICAL
5. Live reports depend on two mechanics found by running the skill, so keep both when editing `SKILL.md`: text the orchestrator writes between tool calls is not reliably shown, so every report is the reply that ends a turn (fast steps first, lenses launched in the background); and the first report is printed by the sweep itself (`renderLive1`) and copied as it stands, because a report that had to be composed was shortened to a status line in two runs out of three
6. `INCOMPLETE` is for work the scan did not do (sweep cut short, a lens that did not return, an unanswered id). A lens's stated limits are copied into the report and never counted: counting them made every real repository `INCOMPLETE`

### Installation for Development

Load the plugin live from the working tree — nothing is copied into `~/.claude`:

```bash
claude --plugin-dir /path/to/xorio-claude-plugin
```

`--plugin-dir` accepts a single plugin directory (or `.zip`) and may be repeated for multiple plugins. Edits are picked up as follows:

| Component | Reload to apply edits |
|-----------|-----------------------|
| Skills (`SKILL.md`) | immediate (hot-reloaded) |
| Commands, agents | `/reload-plugins` |
| Hooks (`hooks.json`), MCP/LSP config | `/reload-plugins` or session restart |
| A mod's hooks module (`mods/<name>/hooks/*`) | automatic on save (the folder is watched) |

Load a mod alongside with a second flag, `--plugin-dir /path/to/xorio-claude-plugin/mods/doc-preview`, and check it with `claude plugin validate mods/doc-preview` and `claude plugin test mods/doc-preview`. Once it has loaded, `tsc -p mods/doc-preview` type-checks it.

Do **not** use `/plugin marketplace add <local-path>` for development — installing from a local marketplace caches the plugin under `~/.claude/plugins/`, so source edits are not reflected. That path is for testing distribution only.

## External Dependencies

This plugin depends on other plugins and MCP servers. Run `/xorio:check-deps` to verify.

**Required plugins:** `pr-review-toolkit`, `ralph-wiggum`, `security-guidance`
**Required MCP servers:** `context7`, `ast-grep`, `serena`
**Recommended plugins:** `feature-dev`, `frontend-design`, `superpowers`, `commit-commands`, `claude-md-management`
**Recommended MCP servers:** `memory`, `claude-in-chrome`
**For Rust projects:** `rust-analyzer-lsp` plugin (provides compile-time diagnostics)

For code analysis, prefer `ast-grep` for structural pattern matching first, then `serena` for symbol-level navigation and relationship mapping.

## Validation Commands by Language

These are the standard validation commands used across all workflows (polish, cleanup, test generation):

- **Rust:** `cargo fmt --all && cargo clippy --all-targets --all-features && cargo test`
- **TypeScript:** `npx biome check --write . && npx tsc --noEmit && npm test`
- **Python:** `ruff check --fix . && ruff format . && mypy . && pytest`
