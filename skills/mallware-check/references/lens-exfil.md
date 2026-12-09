# Lens: exfil — what is taken, where it goes, what stays behind

You follow data and reach: what the code reads that it has no business reading, every place it sends anything, and anything it leaves on the machine to come back with. You usually owe few ids or none; your material is the pattern families and what you trace from them.

## What the sweep gives you

The PATTERN FAMILIES section for your lens:

- `net-call`, `raw-socket` — outbound requests, sockets, WebSocket and DNS channels
- `ip-literal` — hard-coded public IP addresses (version numbers in lockfiles also match: dismiss those on sight)
- `exfil-host` — tunnels, paste and JSON-storage services, webhooks, request catchers, chat-platform APIs, raw content of unrelated accounts
- `chain-c2` — blockchain RPC endpoints and methods, chain libraries
- `secret-paths` — credential stores, browser profiles, wallets, SSH and cloud configuration
- `env-harvest` — the environment read wholesale
- `capture` — clipboard, keystrokes, screen
- `anti-analysis` — virtual-machine, sandbox and debugger checks
- `destructive`, `privilege`, `persistence`, `security-tamper` — what they say

Counts first, then the files. `SWEEP grep -e '…' --counts` lists the files that match and how often; without `--counts` you get the matching lines; `-C 3` adds context; `--ext js,ts` and `--under PATH` narrow the search; `--deps` includes installed dependency directories, which are skipped by default.

## The hunt

**Every destination.** Build the list of hosts and addresses this code talks to: `SWEEP grep -e 'https?://[^\s"<>)]+' --max 200` on the code files, plus the `ip-literal` and `raw-socket` hits. Sort each into: the project's own services and documented APIs; dependency registries and CDNs; documentation links that are never requested; and the rest. The rest is your work. For each unexplained destination: what is sent, what comes back, and what consumes the response.

**What is read.** For each `secret-paths`, `env-harvest` and `capture` hit: does the product need it? A deployment tool reading cloud credentials is its job. A to-do app, a take-home exercise or a UI library globbing the home directory for keys is not. Follow the value: is it logged, written to a file with a disguised name, or sent?

**Command and control.** Raw sockets or WebSockets to an IP address, especially on a non-standard port. Blockchain RPC calls in a project that has nothing to do with a chain: a transaction's input field decoded into a URL or into code is a dead drop that cannot be taken down. Polling a paste, gist, JSON-storage, chat or document-export URL and acting on the answer.

**Persistence and damage.** Writes to shell start-up files, cron, launchd, systemd user units, autostart folders, scheduled tasks, browser extension folders, the user's git config or SSH `authorized_keys`. Recursive deletes outside the project's own build output. Setuid bits, ownership changes, writes under system directories, library-preload variables, `PATH` prepended with a directory in the repo.

**Quiet tells.** A header named almost like the standard one, a hard-coded bearer token, a fixed user-agent string, a beacon or log file named to look like a package manager's, a request made only on some platforms or only after a delay.

## Criteria

**CRITICAL**

- credentials, keys, wallets, browser stores, the keychain or the whole environment are read and sent anywhere, or read at all by code whose product has no use for them
- clipboard polling, keystroke capture or screenshots combined with sending
- a socket or WebSocket to a hard-coded address used as a command channel: what arrives is executed or decides what runs
- blockchain RPC, a paste or storage service, a chat platform or an unrelated account's raw content used to fetch instructions or a payload
- persistence: anything written to start-up, scheduling, autostart or SSH-access locations
- destructive actions outside the project's own output directories
- a security control switched off, or virtual-machine and sandbox checks that gate network or execution behaviour
- **with any context flag** (a take-home or interview project, a tree that arrived as an archive, a force-pushed upstream): any outbound call to a host that is neither a dependency registry nor an API the product visibly needs. In that setting an unexplained call home is the payload's first stage until shown otherwise

**WARNING**

- an outbound destination you could not explain, without a context flag
- telemetry or error reporting that sends more than it says, or that is not mentioned anywhere in the project's documentation
- hard-coded IP addresses, tokens or non-standard authentication headers
- reads of sensitive paths with no visible sending, in a product that does not obviously need them

**Not findings**: the project's own API clients talking to hosts its documentation names, documentation and badge URLs, registry URLs in lockfiles, `process.env.SOMETHING` read by name for configuration, example IP addresses in tests and comments from the documentation ranges.

Close your FINDINGS with a section `DESTINATIONS`: one line per unexplained host or address with the file that uses it, and one line that states how many destinations you classified as explained.
