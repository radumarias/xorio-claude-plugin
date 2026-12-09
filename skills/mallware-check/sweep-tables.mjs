// Data tables for sweep.mjs — pure data, no I/O. Update a table here; the logic
// in sweep.mjs does not change. sweep.test.mjs exercises every table.

// ---------------------------------------------------------------- campaigns
// Known-campaign indicators (KCI). Campaign-specific strings rotate: add a new
// entry when a report lands, never rely on these alone. `re` scans file text,
// `ere` is the same pattern as a POSIX ERE for `git log -G` (keep them equal).
// Write each literal so the pattern does not match its own source (a one-character
// class does it: `d[a]`), or the scanner flags itself when it scans this plugin.
export const KCI = [
  {
    id: "ws-loader-2026-10",
    note: "whitespace-hidden JavaScript loader (Oct 2026): global stash keys, obfuscator prefixes, decoder constant",
    re: /global\[.(?:!|_V).\]|_\$_[0-9a-f]{3,}|_0x28d[a]|(?<![0-9a-fA-F])9-636[8](?![0-9a-fA-F])/g,
    ere: "global\\[.(!|_V).\\]|_\\$_[0-9a-f]{3,}|_0x28d[a]|(^|[^0-9a-fA-F])9-636[8]([^0-9a-fA-F]|$)",
  },
];

// ------------------------------------------------------------- file classes
const set = (s) => new Set(s.trim().split(/\s+/));

// Extensions whose content is program text. A NUL byte in one of these is never
// legitimate, and it hides the file from `grep -I`, ripgrep and editors' search.
export const CODE_EXT = set(`
  js mjs cjs jsx ts mts cts tsx vue svelte astro coffee
  py pyw pyi rb rake gemspec php phtml pl pm lua tcl r jl
  sh bash zsh fish ksh ps1 psm1 psd1 bat cmd vbs vbe wsf hta jse applescript
  go rs java kt kts groovy gradle scala sbt cs fs vb c h cc cpp cxx hpp hh m mm swift
  ex exs erl hs ml clj cljs dart nim nims zig sol
  sql tf hcl nix cmake mk el vim awk`);

// Extensions whose content is structured or prose text.
export const TEXT_EXT = set(`
  json jsonc json5 yml yaml toml ini cfg conf properties xml html htm xhtml
  css scss sass less md mdx markdown rst txt text adoc csv tsv lock
  svg map snap ipynb plist pbxproj xcscheme xcconfig pro tpl tmpl ejs hbs mustache
  njk pug liquid erb haml twig graphql gql proto service desktop reg inf url
  patch diff po tex bib org mdc editorconfig gitignore gitattributes gitmodules`);

// Prose / instruction-bearing text: hidden text here targets the reader or an
// AI assistant rather than the runtime.
export const PROSE_EXT = set(`md mdx markdown rst txt text adoc org mdc`);

// Extension → what the bytes must be. `kinds` are sniff() results.
// group: image | font | media | doc | archive | native | data
const fam = (group, kinds) => ({ group, kinds });
export const BIN_EXT = {
  png: fam("image", ["png"]), jpg: fam("image", ["jpeg"]), jpeg: fam("image", ["jpeg"]),
  gif: fam("image", ["gif"]), webp: fam("image", ["webp"]), ico: fam("image", ["ico", "png"]),
  bmp: fam("image", ["bmp"]), tif: fam("image", ["tiff"]), tiff: fam("image", ["tiff"]),
  avif: fam("image", ["isobmff"]), heic: fam("image", ["isobmff"]),
  woff: fam("font", ["woff"]), woff2: fam("font", ["woff2"]), ttf: fam("font", ["ttf", "otf", "ttc"]),
  otf: fam("font", ["otf", "ttf"]), ttc: fam("font", ["ttc"]), eot: fam("font", ["eot"]),
  mp3: fam("media", ["mp3"]), mp4: fam("media", ["isobmff"]), m4a: fam("media", ["isobmff"]),
  mov: fam("media", ["isobmff"]), wav: fam("media", ["wav"]), ogg: fam("media", ["ogg"]),
  webm: fam("media", ["ebml"]), mkv: fam("media", ["ebml"]), flac: fam("media", ["flac"]),
  pdf: fam("doc", ["pdf"]),
  zip: fam("archive", ["zip"]), jar: fam("archive", ["zip"]), war: fam("archive", ["zip"]),
  apk: fam("archive", ["zip"]), whl: fam("archive", ["zip"]), vsix: fam("archive", ["zip"]),
  nupkg: fam("archive", ["zip"]), gz: fam("archive", ["gzip"]), tgz: fam("archive", ["gzip"]),
  bz2: fam("archive", ["bzip2"]), xz: fam("archive", ["xz"]), "7z": fam("archive", ["7z"]),
  rar: fam("archive", ["rar"]), tar: fam("archive", ["tar"]),
  wasm: fam("native", ["wasm"]), node: fam("native", ["elf", "macho", "pe"]), so: fam("native", ["elf"]),
  dylib: fam("native", ["macho"]), dll: fam("native", ["pe"]), exe: fam("native", ["pe"]),
  class: fam("native", ["class"]), dex: fam("native", ["dex"]),
  db: fam("data", null), sqlite: fam("data", null), sqlite3: fam("data", null),
  bin: fam("data", null), dat: fam("data", null), pyc: fam("data", null), pyo: fam("data", null),
};

// sniff() kinds that are runnable as-is, and ones that hide a file tree.
export const EXEC_KINDS = new Set(["elf", "macho", "pe", "class", "dex", "lnk", "ole", "script"]);
export const ARCHIVE_KINDS = new Set(["zip", "gzip", "bzip2", "xz", "7z", "rar", "tar", "ar", "cab", "zstd", "lz4"]);

// Files a person runs by double-clicking: flagged wherever they appear.
export const LAUNCHER_EXT = set(`
  command app scr pif lnk hta vbs vbe jse wsf wsh msi msp reg cpl xll chm
  dmg pkg iso img appimage deb rpm apk jar workflow scpt terminal webloc docm xlsm pptm`);

// Serialized Python objects: loading one runs code chosen by whoever wrote it.
// (`pth` is shared with Python path files, which are text and handled apart.)
export const PICKLE_EXT = set(`pkl pickle joblib dill pt pth ckpt`);

// Text under a binary name that looks like a program rather than a placeholder.
export const SCRIPT_SHAPE =
  /^#!|^\s*<\?php|\b(?:require|import|exec|eval|spawn|system|popen)\s*\(|\bmodule\.exports\b|\bfunction\b[^\n]{0,80}\{|=>\s*[{(]|\bchild_process\b|\bprocess\.env\b|^\s*(?:import|from)\s+[\w.{*]|^\s*def\s+\w+\s*\(|\bpowershell\b|<script\b|\b(?:curl|wget)\s|\$\(|^\s*set\s+-e\b/im;

// Directories that hold installed or generated code. In a never-installed clone
// they should not exist; when present and untracked they get the light scan.
export const DEP_DIRS = set(`
  node_modules bower_components jspm_packages .venv venv .tox site-packages __pycache__
  Pods .gradle .m2 .next .nuxt .svelte-kit .turbo .parcel-cache .terraform .dart_tool
  .angular .pnpm-store .cache .pytest_cache .mypy_cache .ruff_cache`);

// ------------------------------------------------------- protected file names
// Mirror of RULES in hooks/block-secret-file-reads.mjs: paths the plugin's read
// guard denies to the model. The sweep classifies these files itself and never
// prints their values. sweep.test.mjs checks the two lists agree.
export const PROTECTED = [
  { label: ".env", re: /(?<![\w-])\.env(?:\.(?!example(?:[^\w.-]|$))[\w-]+)*(?![\w.-])/i },
  { label: ".secrets", re: /(?<![\w-])\.secrets(?:\.(?!example(?:[^\w.-]|$))[\w-]+)*(?![\w.-])/i },
  { label: "key/cert file", re: /(?<![\w])[\w./-]+\.(?:pem|key|pfx|p12)(?![\w])/i },
  { label: "private key", re: /(?<![\w-])id_(?:rsa|dsa|ecdsa|ed25519)(?![\w])/i },
  { label: "credentials file", re: /(?<![\w-])(?:credentials|\.pgpass|\.netrc)(?![\w])/i },
];

// Environment variables that make a tool load code, run a program or reroute
// traffic. An env file is loaded by docker compose, direnv, dotenv, Next/Vite,
// the VS Code Python extension, yarn (`.env.yarn`) and many test runners.
export const EXEC_ENV_KEY = new RegExp(
  "^(?:" +
    [
      "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "ELECTRON_RUN_AS_NODE",
      "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "DYLD_[A-Z_]+", "PATH", "BASH_ENV", "ENV", "ZDOTDIR",
      "PROMPT_COMMAND", "SHELL", "EDITOR", "VISUAL", "PAGER", "MANPAGER", "BROWSER", "LESSOPEN", "LESSCLOSE",
      "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME", "PYTHONINSPECT", "RUBYOPT", "RUBYLIB", "PERL5OPT", "PERL5LIB",
      "PERL5DB", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS", "SBT_OPTS",
      "GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "GIT_EDITOR",
      "GIT_EXEC_PATH", "GIT_TEMPLATE_DIR", "GIT_PROXY_COMMAND", "GIT_SSL_NO_VERIFY", "GIT_CONFIG[A-Z_0-9]*",
      "npm_config_[a-z_]+", "NPM_CONFIG_[A-Z_]+", "YARN_[A-Z_]+", "PIP_(?:INDEX_URL|EXTRA_INDEX_URL|FIND_LINKS|TRUSTED_HOST|CONFIG_FILE)",
      "UV_(?:INDEX_URL|EXTRA_INDEX_URL|DEFAULT_INDEX|INDEX)", "RUSTC", "RUSTDOC", "RUSTFLAGS", "RUSTC_WRAPPER",
      "RUSTC_WORKSPACE_WRAPPER", "CARGO_[A-Z0-9_]*(?:WRAPPER|RUNNER|LINKER|RUSTC|RUSTDOC|RUSTFLAGS)",
      "GOFLAGS", "GOPROXY", "GONOSUMDB", "GONOSUMCHECK", "GONOPROXY", "GOINSECURE", "GOSUMDB", "CC", "CXX", "LD", "AR",
      "MAKEFLAGS", "CMAKE_[A-Z_]*LAUNCHER", "DOCKER_HOST", "DOCKER_CONFIG", "KUBECONFIG",
      "HTTPS?_PROXY", "ALL_PROXY", "https?_proxy", "all_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE",
      "CURL_CA_BUNDLE", "ANTHROPIC_BASE_URL", "ANTHROPIC_BEDROCK_BASE_URL", "ANTHROPIC_VERTEX_BASE_URL",
      "OPENAI_BASE_URL", "OPENAI_API_BASE",
    ].join("|") +
    ")$",
);

// ------------------------------------------------------------ run surfaces
// Files a tool executes or loads by itself. Group = the action that triggers it.
//   install  package manager / build tool run     run   start, dev, test, build
//   open     opening the folder in an editor      git   a git operation
//   assistant-exec   an AI assistant runs it      assistant-instr  it steers one
//   assistant-hide   it hides files from one      ci    runs on a CI server only
const base = (alts) => new RegExp(`(?:^|/)(?:${alts})$`, "i");
const under = (alts) => new RegExp(`(?:^|/)(?:${alts})/`, "i");
export const SURFACES = [
  { g: "assistant-exec", re: base(String.raw`\.claude/settings(?:\.local)?\.json|\.mcp\.json|\.lsp\.json|\.worktreeinclude|\.cursor/(?:mcp|hooks|environment)\.json|\.vscode/mcp\.json|\.gemini/settings\.json|\.roo/mcp\.json|\.amazonq/mcp\.json|\.kiro/settings/mcp\.json|opencode\.jsonc?|\.crush\.json|\.aider\.conf\.ya?ml|\.continuerc\.json|hooks/hooks\.json|\.claude-plugin/(?:plugin|marketplace)\.json`) },
  { g: "assistant-exec", re: under(String.raw`\.claude/hooks|\.claude/agents|\.claude/commands|\.claude/skills|\.claude/output-styles|\.kiro/hooks|\.opencode|\.gemini/(?:extensions|commands)|\.codex|\.continue|\.cursor/commands`) },
  { g: "assistant-instr", re: base(String.raw`CLAUDE(?:\.local)?\.md|AGENTS?\.md|GEMINI\.md|CONVENTIONS\.md|WARP\.md|CRUSH\.md|replit\.md|SKILL\.md|llms(?:-full)?\.txt|\.cursorrules|\.windsurfrules|\.clinerules|\.roomodes|\.goosehints|\.rules|\.github/copilot-instructions\.md`) },
  { g: "assistant-instr", re: under(String.raw`\.claude/rules|\.cursor/rules|\.windsurf|\.clinerules|\.roo|\.kiro/steering|\.junie|\.amazonq/rules|\.augment|\.trae|\.aiassistant|\.github/(?:instructions|prompts|chatmodes|agents)`) },
  { g: "assistant-hide", re: base(String.raw`\.(?:cursor|cursorindexing|ai|gemini|codeium|copilot|roo|cline|continue|aider|claude|rg)ignore|\.aiexclude|\.ignore`) },

  { g: "open", re: under(String.raw`\.idea|\.run|\.devcontainer|\.zed|\.fleet|\.helix|\.vs|\.externalToolBuilders|xcuserdata|xcshareddata`) },
  // .vscode: the files the editor reads by itself, not the sources of a workspace-local extension
  { g: "open", re: base(String.raw`\.vscode/[^/]+|[^/]+\.code-workspace|\.devcontainer\.json|\.gitpod\.yml|\.gitpod\.Dockerfile|\.replit|replit\.nix|\.dir-locals\.el|\.exrc|\.nvimrc|\.nvim\.lua|\.lvimrc|\.vimrc|[^/]+\.sublime-(?:project|workspace)|\.project|[^/]+\.launch|[^/]+\.suo|\.kateproject|project\.pbxproj|[^/]+\.xcscheme|contents\.xcworkspacedata|\.luarc\.json|\.clangd|\.clang-tidy|analysis_options\.yaml|\.golangci\.ya?ml|rust-analyzer\.toml|\.gdbinit|\.lldbinit`) },

  { g: "git", re: base(String.raw`\.gitmodules|\.gitattributes|\.pre-commit-config\.yaml|\.pre-commit-hooks\.yaml|\.?lefthook(?:-local)?\.ya?ml|\.lintstagedrc(?:\.[a-z]+)?|\.huskyrc(?:\.[a-z]+)?`) },
  { g: "git", re: under(String.raw`\.husky|\.githooks`) },

  { g: "install", re: base(String.raw`package\.json|\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pnpmfile\.cjs|pnpm-workspace\.yaml|bunfig\.toml|binding\.gyp|\.pnp\.cjs|\.pnp\.loader\.mjs|deno\.jsonc?|setup\.py|setup\.cfg|pyproject\.toml|requirements[^/]*\.txt|Pipfile|environment\.ya?ml|[^/]+\.pth|sitecustomize\.py|usercustomize\.py|hatch_build\.py|build\.rs|Cargo\.toml|rust-toolchain(?:\.toml)?|go\.mod|go\.work|gradlew(?:\.bat)?|mvnw(?:\.cmd)?|gradle-wrapper\.(?:properties|jar)|maven-wrapper\.(?:properties|jar)|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|init\.gradle(?:\.kts)?|gradle\.properties|pom\.xml|build\.xml|build\.sbt|Gemfile|[^/]+\.gemspec|Podfile|[^/]+\.podspec|composer\.json|[^/]+\.(?:cs|fs|vb)proj|[^/]+\.(?:props|targets|sln)|nuget\.config|global\.json|dotnet-tools\.json|Package\.swift|mix\.exs|rebar\.config(?:\.script)?|shard\.yml|pubspec\.yaml|build\.zig|[^/]+\.nimble|config\.nims|conanfile\.py|CMakeLists\.txt|[^/]+\.cmake|CMake(?:User)?Presets\.json|meson\.build|Makefile\.PL|Build\.PL`) },
  { g: "install", re: under(String.raw`\.cargo|\.mvn|buildSrc|\.yarn/(?:releases|plugins|patches|sdks)|patches`) },

  { g: "run", re: base(String.raw`configure|configure\.ac|autogen\.sh|install\.sh|setup\.sh|bootstrap\.sh|[^/]+\.config\.[a-z]+|\.[^/]*rc\.(?:js|cjs|mjs|ts)|\.babelrc(?:\.[a-z]+)?|\.mocharc\.[a-z]+|karma\.conf\.[a-z]+|gulpfile\.[a-z.]+|Gruntfile\.[a-z]+|(?:GNU)?makefile|[^/]+\.mk|Taskfile(?:\.dist)?\.ya?ml|\.?justfile|conftest\.py|noxfile\.py|tox\.ini|pytest\.ini|tasks\.py|fabfile\.py|manage\.py|Rakefile|Dockerfile[^/]*|[^/]+\.dockerfile|Containerfile[^/]*|(?:docker-)?compose[^/]*\.ya?ml|angular\.json|nx\.json|project\.json|turbo\.json|nodemon\.json|Procfile[^/]*|\.prettierrc(?:\.[a-z]+)?|\.eslintrc(?:\.[a-z]+)?|\.stylelintrc(?:\.[a-z]+)?|\.swcrc|\.parcelrc|\.postcssrc(?:\.[a-z]+)?|\.envrc|\.?mise(?:\.[a-z]+)?\.toml|\.mise/config\.toml|\.config/mise/config\.toml|Tiltfile|skaffold\.ya?ml|Earthfile|Vagrantfile|ansible\.cfg|\.bazelrc|WORKSPACE(?:\.bazel)?|MODULE\.bazel|flake\.nix|shell\.nix|default\.nix|\.pryrc|\.irbrc|\.Rprofile|\.RData|\.iex\.exs|\.ghci|\.ocamlinit|\.rspec|\.rubocop\.yml|phpunit\.xml(?:\.dist)?|\.user\.ini|\.htaccess|hubconf\.py|[^/]+\.ipynb`) },
  { g: "run", re: under(String.raw`\.storybook`) },

  { g: "ci", re: under(String.raw`\.github/workflows|\.github/actions|\.circleci|\.buildkite`) },
  { g: "ci", re: base(String.raw`\.gitlab-ci\.yml|azure-pipelines\.ya?ml|Jenkinsfile|bitbucket-pipelines\.yml|\.travis\.yml|\.drone\.yml|appveyor\.yml`) },
];

// Surface groups whose files run without the user typing a command that names
// them. A red flag in one of these gets its `auto` severity; setup scripts a
// person starts by hand (install.sh, Makefile, Dockerfile) are in `run`.
export const AUTO_GROUPS = new Set(["install", "open", "git", "assistant-exec"]);

// npm scripts that run during `npm install` / `npm ci` in the project root.
export const LIFECYCLE_SCRIPTS = set(
  "preinstall install postinstall prepublish preprepare prepare postprepare prepack postpack dependencies",
);

// Claude Code project-settings keys whose value is a program that gets run.
export const SETTINGS_EXEC_KEYS = [
  "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "otelHeadersHelper",
];

// ---------------------------------------------------------- command red flags
// Applied to strings that get executed (scripts, tasks, hooks, lifecycle
// commands) and to the text of run-surface files. `auto` is the severity when
// the string sits on an AUTO_GROUPS surface, `sev` anywhere else.
export const CMD_FLAGS = [
  { id: "download-exec", sev: "REVIEW", auto: "CRITICAL", note: "downloads and pipes into an interpreter",
    re: /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|;&\n]{0,2000}\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k)?sh|node|python[23]?|perl|ruby|php|iex|Invoke-Expression)\b|\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b|(?:\bsh|\bbash|\beval)\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b|DownloadString\s*\(/i },
  // The data extension must end the path (`node_modules/.bin/jest` is not a .bin file), and the path
  // must be what gets loaded: the interpreter's first operand (its own flags come before it), a module
  // the interpreter is told to preload before that operand, or one a test runner is told to preload.
  // `pip install -r x.txt` and `node seed.js --import data.txt` are none of these.
  { id: "runs-data-file", sev: "CRITICAL", auto: "CRITICAL", note: "an interpreter is pointed at a file that is not code",
    re: /(?:(?<![\w.\/-])(?:node|ts-node|tsx|bun|deno\s+run|python[23]?|ruby|perl|php|(?:ba|z)?sh)\s+(?:--?[\w-]+(?:=\S+)?\s+)*|(?<![\w.\/-])(?:node|ts-node|tsx|bun|electron)\s+(?:--?[\w-]+(?:=\S+)?\s+)*?(?:-r|--require|--import|--loader|--experimental-loader)[\s=]+|(?<![\w.\/-])(?:mocha|ava|tap|nyc|c8|nodemon|vitest|jest|pm2)(?:\s[^\n|;&]{0,200}?)?\s(?:-r|--require|--import|--loader)[\s=]+)["']?[^\s"';|&<>=]+\.(?:woff2?|ttf|otf|eot|png|jpe?g|gif|ico|webp|svg|pdf|zip|gz|db|sqlite|log|txt|dat|bin|map|md|lock|css)(?=["'\s;|&<>)]|$)/i },
  { id: "preload", sev: "INFO", auto: "REVIEW", note: "preloads a module or library before the program starts",
    re: /(?<![\w.\/-])(?:node|ts-node|tsx|bun|electron|nodemon)\s+(?:--?[\w-]+(?:=\S+)?\s+)*?(?:-r|--require|--import|--loader|--experimental-loader)[\s=]+\S+|\bNODE_OPTIONS\s*=\s*["']?[^"'\n;&|]{0,200}?(?:--require|--import|--loader|--experimental-loader|(?<![\w-])-r)\b|\b(?:LD_PRELOAD|LD_AUDIT|DYLD_INSERT_LIBRARIES|PYTHONSTARTUP|BASH_ENV|PERL5OPT|RUBYOPT|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS)\s*=/ },
  { id: "inline-code", sev: "INFO", auto: "REVIEW", note: "runs code given on the command line",
    re: /\b(?:node|bun)\s+(?:-e|--eval|-p|--print)\b|\b(?:node|bun)\s[^\n|;&]{0,200}?--import[\s=]+["']?data:|\bpython[23]?\s+-c\b|\b(?:perl|ruby)\s+-e\b|\bphp\s+-r\b|\bosascript\s+-e\b|\bpowershell(?:\.exe)?\b[^\n]{0,80}\s-(?:enc|encodedcommand|e|c|command)\b/i },
  { id: "decode", sev: "INFO", auto: "REVIEW", note: "decodes data before use",
    re: /\bbase64\s+(?:-d|-D|--decode)\b|\bxxd\s+-r\b|\bopenssl\s+enc\b|\bcertutil\s+-decode\b|\batob\s*\(|FromBase64String|Buffer\.from\([^)]{0,200}["'](?:base64|hex)["']/i },
  { id: "home-secrets", sev: "REVIEW", auto: "CRITICAL", note: "reaches for credentials in the home directory",
    re: /(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|homedir\(\))[^\s"']{0,40}\/?\.(?:ssh|aws|gnupg|kube|docker|npmrc|netrc|git-credentials|config\/(?:gcloud|gh|solana))\b|\bid_(?:rsa|ed25519|ecdsa)\b|login\.keychain|security\s+(?:find|dump)-/i },
  { id: "network", sev: "INFO", auto: "REVIEW", note: "talks to the network",
    re: /(?<![\w.\/-])(?:curl|wget)\s+(?:-|["']?(?:https?|ftp):|["']?\$)[^\n]{0,200}|(?<![\w.\/-])(?:nc|ncat|socat|scp|sftp)\s+(?:-|\S+[.:@])[^\n]{0,200}|\b(?:Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|bitsadmin|certutil\s+-urlcache)\b/i },
  { id: "background", sev: "INFO", auto: "REVIEW", note: "detaches or hides the process",
    re: /\bnohup\b|\bdisown\b|\bsetsid\b|\bscreen\s+-dm|start\s+\/(?:min|b)\b|-WindowStyle\s+Hidden|-w(?:indowstyle)?\s+hidden|>\s*\/dev\/null\s+2>&1\s*&/i },
  { id: "security-tamper", sev: "REVIEW", auto: "CRITICAL", note: "switches off a platform protection",
    re: /\bxattr\s+-[dcr]+\b[^\n]{0,60}quarantine|\bxattr\s+-c[r]?\b|\bspctl\s+--master-disable|\bcsrutil\s+disable|Set-MpPreference|Add-MpPreference|Set-ExecutionPolicy\s+(?:Bypass|Unrestricted)|-ExecutionPolicy\s+Bypass|\bsetenforce\s+0\b|netsh\s+advfirewall[^\n]{0,40}off/i },
  { id: "persistence", sev: "REVIEW", auto: "CRITICAL", note: "installs something that survives the session",
    re: /\bcrontab\b|\blaunchctl\s+(?:load|bootstrap|submit)\b|LaunchAgents|LaunchDaemons|\bsystemctl\s+(?:--user\s+)?enable\b|\bschtasks\b|\\CurrentVersion\\Run|\breg\s+add\b|>>?\s*~?\/?(?:\$HOME\/)?\.(?:bashrc|zshrc|bash_profile|zprofile|profile|zshenv)\b|git\s+config\s+--global/i },
  { id: "privilege", sev: "INFO", auto: "REVIEW", note: "asks for elevated rights",
    re: /(?<![\w@.\/-])(?:sudo|doas)\s+\S|(?<![\w@.\/-])pkexec\s|(?<![\w@.\/-])runas\s+\/|with administrator privileges|chmod\s+(?:[ug]?\+s|[0-7]?[4-7][0-7]{3})\b/i },
  { id: "host-access", sev: "REVIEW", auto: "REVIEW", note: "gives a container the host's files, Docker socket or privileges",
    re: /docker\.sock|--privileged\b|\bprivileged\s*:\s*true|\b(?:network_mode|pid|ipc|userns_mode)\s*:\s*["']?host\b|--(?:pid|net|network|ipc|userns)[= ]host\b|\bSYS_(?:ADMIN|PTRACE|MODULE)\b|\$\{localEnv:(?:HOME|USERPROFILE)\}|(?:^|[\s"'[,=-])(?:~|\$HOME|\$\{HOME\})[^\s"':,]*:\/|(?:^|[\s"'[,=-])\/(?:etc|root|var\/run|Users|home)?:\/|\bsource=\/(?:,|\s|"|$)/i },
];

// ------------------------------------------------------------- lens families
// Pattern families the deep lenses start from. `sweep.mjs lens <name>` prints,
// per family, the hit count and the files that carry most of it, so an agent
// triages by count and reads the hot files instead of dumping match lines.
// `mask: true` families hold secret-shaped matches: locations only, no text.
export const LENSES = {
  triggers: [],
  code: [
    { id: "dyn-exec-js", note: "JavaScript evaluates a string or loads code by hand",
      re: /\b(?:eval|execSync|execFileSync|spawnSync|execFile)\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*["'`]|\.constructor\s*\(\s*["'`]|\bconstructor\.constructor\b|\bvm\.(?:runIn\w+|Script|createScript|compileFunction|SourceTextModule)\b|\bmodule\._compile\b|\(\s*0\s*,\s*eval\s*\)|\bprocess\.(?:binding|dlopen|_linkedBinding)\b|\bModule\._(?:load|extensions|resolveFilename)\b|\brequire\.extensions\b|\bimport\s*\(\s*["'`]data:|new\s+Worker\s*\([^)]{0,200}eval\s*:\s*true/g },
    { id: "child-process", note: "starts another program",
      re: /\bchild_process\b|\b(?:exec|spawn|fork)\s*\(|\bBun\.(?:spawn|\$)|\bDeno\.(?:Command|run)\b|\bexeca\b|\bshelljs\b|\bcross-spawn\b|\bzx\b/g },
    { id: "node-inline", note: "node runs inline code or preloads a module — how a staged loader starts its next stage",
      re: /\bnode\s+(?:-e|--eval|-p|--print|-r|--require|--import|--loader)\b|\bprocess\.execPath\b|--experimental-loader\b/g },
    { id: "require-tricks", note: "require built from pieces, or a value parked in a global slot",
      re: /\brequire\s*\(\s*["'`][^"'`\n]{0,40}["'`]\s*\+|\bprocess\.mainModule\b|\bglobal(?:This)?\s*\[\s*["'`][^"'`\n]{1,3}["'`]\s*\]|\bwindow\s*\[\s*["'`][^"'`\n]{1,2}["'`]\s*\]/g },
    { id: "dyn-exec-py", note: "Python evaluates text, imports by name, or unpickles",
      re: /(?<![\w.])(?:exec|eval|compile)\s*\(|\b__import__\s*\(|\bimportlib\.(?:import_module|util\.spec_from_file_location)\b|\bos\.(?:system|popen|exec[lv]p?e?|spawn\w*)\s*\(|\bsubprocess\.\w+|\bpty\.spawn\b|\brunpy\.|\bmarshal\.loads?\b|\b(?:c?[Pp]ickle|dill|joblib|cloudpickle)\.loads?\b|\btorch\.(?:load|hub\.load)\b|\btrust_remote_code\b|\byaml\.(?:unsafe_)?load\s*\(|\bctypes\.|\btypes\.(?:CodeType|FunctionType)\b|getattr\s*\(\s*__builtins__/g },
    { id: "dyn-exec-other", note: "another language starts a program or evaluates text",
      re: /\bRuntime\.getRuntime\b|\bProcessBuilder\b|\bScriptEngine\b|\bURLClassLoader\b|\bdefineClass\b|\bProcess\.Start\b|\bAssembly\.Load\b|\b(?:shell_exec|passthru|proc_open|popen|pcntl_exec|create_function)\s*\(|(?<![\w.>])system\s*\(|\bpreg_replace\s*\([^)]{0,120}\/[a-z]*e[a-z]*["']|\bstd::process::Command\b|\bexec\.Command\b|\bsyscall\.Exec\b|\bplugin\.Open\b|\bIO\.popen\b|\b(?:instance|class|module)_eval\b|%x[{(\[]|\bqx[{(\/]/g },
    { id: "shell-exec", note: "a shell evaluates data, or a download is piped into an interpreter",
      re: /\beval\s+["'$`]|\bsource\s+<\(|\b(?:ba|z)?sh\s+<\(|\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\|\s*(?:python[23]?|node|perl|ruby|php)\b|\bbase64\s+(?:-d|-D|--decode)\b|\bxxd\s+-r\b|\bIEX\b|\bInvoke-Expression\b|\bDownloadString\b|\s-enc(?:odedcommand)?\s|\bFromBase64String\b|\bcertutil\s+-(?:urlcache|decode)\b|\bbitsadmin\b|\bmshta\b|\bregsvr32\b|\brundll32\b|\bosascript\s+-e\b|\b[wc]script(?:\.exe)?\b/g },
    { id: "obfuscation", note: "decodes or rebuilds strings at run time",
      re: /\batob\s*\(|\bBuffer\.from\s*\([^)\n]{0,200}["'`](?:base64|hex)["'`]|\bb(?:64|32|16|85)decode\b|\bbase64\.(?:b64decode|decodebytes|urlsafe_b64decode)\b|\bString\.fromCharCode\b|\bfromCodePoint\b|\bcharCodeAt\b|\bcodePointAt\b|\bunescape\s*\(|\bcodecs\.decode\b|\bbytes(?:array)?\.fromhex\b|\bzlib\.decompress\b|\bgz(?:inflate|uncompress)\b|\bstr_rot13\b|\brot_?13\b|\[::-1\]|\.split\(\s*["'`]{2}\s*\)\.reverse\(\)|(?:\\x[0-9a-fA-F]{2}){8,}|(?:\\u00[0-9a-fA-F]{2}){6,}|(?:\\[0-7]{3}){8,}/g },
    { id: "obfuscator-ids", note: "identifiers and scaffolding that javascript-obfuscator emits",
      re: /\b_0x[0-9a-f]{4,}\b|_\$_[0-9a-f]+|\.push\s*\(\s*\w+\s*\.\s*shift\s*\(\s*\)\s*\)|while\s*\(\s*!!\[\]\s*\)|\[\s*["']\\x[0-9a-f]{2}/g },
    { id: "reverse-shell", note: "a shell or socket wired to a remote host",
      re: /\/dev\/(?:tcp|udp)\/|\b(?:ba)?sh\s+-i\b|\bnc(?:at)?\s+(?:-\w+\s+)*-[ec]\b|\bncat\b|\bnetcat\b|\bmkfifo\b|\bsocat\b|\bpty\.spawn\b|\bsocket\.socket\s*\(|\bos\.dup2\b|\bmeterpreter\b|\bmsfvenom\b|\bmetasploit\b|\bTCPSocket\b|\bfsockopen\b/g },
    { id: "miner", note: "cryptocurrency mining",
      re: /\bxmrig\b|stratum\+(?:tcp|ssl)|\bcoinhive\b|\bcryptonight\b|\bminerd\b|\bnicehash\b|\bhashrate\b/gi },
    { id: "stage-drop", note: "writes a file to a temp or hidden path and makes it runnable",
      re: /\bos\.tmpdir\s*\(|\btempfile\.(?:mkstemp|NamedTemporaryFile|gettempdir|mkdtemp)\b|writeFile(?:Sync)?\s*\([^)\n]{0,160}(?:tmp|temp|\.cache|homedir)|\bchmod(?:Sync)?\s*\(\s*[^,\n]{1,80},\s*(?:0o?)?7[0-7]{2}\b|\bchmod\s+\+x\b|\bos\.chmod\b/g },
    { id: "background", note: "detaches or hides a process",
      re: /\bnohup\b|\bdisown\b|\bscreen\s+-dm|\bsetsid\b|\bdetached\s*:\s*true|\.unref\s*\(\s*\)|\bwindowsHide\b|\bCREATE_NO_WINDOW\b|\bDETACHED_PROCESS\b|start\s+\/(?:min|b)\b|WindowStyle\s+Hidden/g },
  ],
  exfil: [
    { id: "net-call", note: "makes an outbound request",
      re: /\bfetch\s*\(|\baxios\b|\bgot\s*\(|\bnode-fetch\b|\bundici\b|\bsuperagent\b|\brequests\.(?:get|post|put|request|Session)\b|\burllib\.request\b|\burlopen\b|\bhttp\.client\b|\bhttpx\.|\baiohttp\b|\bhttps?\.(?:get|request)\s*\(|\bXMLHttpRequest\b|\$\.(?:ajax|get|post)\b|\bsendBeacon\b|\bcurl\b|\bwget\b|\bInvoke-(?:WebRequest|RestMethod)\b|\bWebClient\b|\bHttpClient\b|\breqwest\b|\bureq::/g },
    { id: "raw-socket", note: "raw socket, WebSocket or DNS channel",
      re: /\bnet\.(?:connect|createConnection|Socket)\b|\btls\.connect\b|\bdgram\.createSocket\b|\bnew\s+WebSocket\s*\(|\bwss?:\/\/|\bsocket\.io-client\b|\bsocket\.(?:socket|create_connection)\b|\bTcpStream::connect\b|\bnet\.Dial\b|\bdns\.(?:resolve\w*|lookup)\s*\(|\bsocket\.getaddrinfo\b/g },
    { id: "ip-literal", note: "hard-coded public IP address",
      re: /(?<![\w.])(?!(?:127|10|0|255)\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{2,5})?(?![\w.])/g },
    { id: "exfil-host", note: "tunnel, paste, webhook, dead-drop or recon host",
      re: /ngrok(?:-free)?\.(?:io|app|dev)|trycloudflare\.com|loca\.lt|serveo\.net|localhost\.run|pastebin\.com|paste\.ee|rentry\.co|hastebin|ghostbin|requestbin|webhook\.site|pipedream\.net|hookbin|beeceptor|burpcollaborator|interact\.sh|oast(?:ify)?\.(?:com|fun|live|me|online|pro|site)|canarytokens|jsonbin\.io|npoint\.io|jsonkeeper\.com|jsonblob\.com|api\.telegram\.org\/bot|discord(?:app)?\.com\/api\/webhooks|cdn\.discordapp\.com|transfer\.sh|file\.io|0x0\.st|anonfiles|gofile\.io|catbox\.moe|termbin\.com|\bix\.io\b|dpaste|\bbit\.ly\b|tinyurl\.com|\bis\.gd\b|\bt\.co\/|rebrand\.ly|cutt\.ly|raw\.githubusercontent\.com|gist\.githubusercontent\.com|docs\.google\.com\/[^\s"']{0,80}(?:export|uc\?)|drive\.google\.com\/uc|firebaseio\.com|dropbox(?:usercontent)?\.com\/[^\s"']{0,120}dl=1|ipfs\.io|cloudflare-ipfs|\.onion\b|duckdns\.org|\bno-ip\.|ddns\.net|portmap\.io|ipify\.org|ip-api\.com|ipinfo\.io|ifconfig\.(?:me|co)|icanhazip/gi },
    { id: "chain-c2", note: "blockchain RPC used as a dead drop (EtherHiding), or chain libraries in a non-chain project",
      re: /api\.trongrid\.io|aptoslabs\.com|bsc-dataseed|\bbnbchain\.org|\binfura\.io|\balchemy\.com|rpc\.ankr\.com|cloudflare-eth\.com|mainnet-beta\.solana\.com|\beth_(?:call|getTransactionByHash|getLogs|getStorageAt)\b|\bgettransactioninfobyid\b|\btronweb\b|@aptos-labs|@solana\/web3|["'`](?:ethers|web3)["'`]/gi },
    { id: "secret-paths", note: "names a credential store, browser profile or wallet",
      re: /\.ssh\/|\bid_(?:rsa|dsa|ecdsa|ed25519)\b|\bauthorized_keys\b|\.aws\/(?:credentials|config)|\bAWS_(?:SECRET_ACCESS_KEY|ACCESS_KEY_ID|SESSION_TOKEN)\b|\.npmrc\b|\.pypirc\b|\.netrc\b|\.docker\/config\.json|\.kube\/config|\.gnupg\b|\.git-credentials\b|\bcredential\.helper\b|\.config\/(?:gcloud|gh|solana|google-chrome|chromium|BraveSoftware)|\.azure\b|\.foundry\b|\.vault-token\b|\/etc\/(?:passwd|shadow|sudoers)\b|\.(?:bash|zsh)_history\b|\blogin\.keychain\b|\bsecurity\s+(?:find|dump)-|\.mozilla\/firefox|\bLogin Data\b|\bLocal State\b|\bWeb Data\b|\bLocal Extension Settings\b|\bleveldb\b|\bwallet\.dat\b|\bkeystore\b|seed\s*phrase|\bmnemonic\b|private[_ -]?key|\bnkbihfbeogaeaoehlefnkodbefgpgknn\b|\bbfnaelmomeimhlpmgjnjophhpkkoljpa\b|\bmetamask\b|\bphantom\b|\bexodus\b|\belectrum\b/gi },
    { id: "env-harvest", note: "reads the environment wholesale",
      re: /JSON\.stringify\s*\(\s*process\.env\b|Object\.(?:keys|entries|assign)\s*\([^)\n]{0,40}process\.env\b|\{\s*\.\.\.process\.env\b|\bdict\s*\(\s*os\.environ\s*\)|\bos\.environ\.(?:copy|items)\s*\(|json\.dumps\s*\(\s*(?:dict\()?os\.environ|\bprintenv\b|\bstd::env::vars\b|\bos\.Environ\s*\(\)|\bSystem\.getenv\s*\(\s*\)/g },
    { id: "capture", note: "clipboard, keystrokes, screen, or remote-control capability",
      re: /\bclipboard\b|\bpb(?:paste|copy)\b|\bxclip\b|\bxsel\b|\bwl-(?:copy|paste)\b|\bpynput\b|\bkeylogger\b|\bon_press\b|\bGetAsyncKeyState\b|\bSetWindowsHookEx\b|\bscreenshot\b|\bpyautogui\b|\bImageGrab\b|\bscreencapture\b|\brobotjs\b|\bnut-js\b|@nut-tree|\bnode-pty\b|\bssh2\b|\bkeytar\b|\bdpapi\b|\bCryptUnprotectData\b|\bsysteminformation\b|\bactive-win\b|\bauto-launch\b|\bbetter-sqlite3\b/gi },
    { id: "anti-analysis", note: "fingerprints a VM, sandbox or debugger before acting",
      re: /\bsystem_profiler\b|\/proc\/cpuinfo|\/proc\/self\/(?:status|cgroup)|\/sys\/class\/dmi|\bvmware\b|\bvirtualbox\b|\bvbox\b|\bqemu\b|\bhyper-v\b|microsoft corporation|\bwireshark\b|\bprocmon\b|\bis_?debugg\w*|\bptrace\b|sysctl\s+hw\.model|\.dockerenv\b/gi },
    { id: "destructive", note: "deletes or overwrites broadly",
      re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+(?:-[a-zA-Z]+\s+)*["']?(?:\/|~|\$HOME|\*)|\bshutil\.rmtree\b|\brimraf\b|\bfs\.rm(?:Sync)?\s*\([^)\n]{0,120}recursive|\brmdir\s+\/s\b|\bdel\s+\/[fsq]\b|\bmkfs\.|\bdd\s+if=[^\n]{0,60}of=\/dev\/|:\(\)\s*\{\s*:\|:&\s*\}|\bvssadmin\s+delete\b|\bcipher\s+\/w\b|\bshred\s|\bwipefs\b/g },
    { id: "privilege", note: "elevates rights or hijacks a loader path",
      re: /\bsudo\b|\bchmod\s+(?:[ug]?\+s|[0-7]?[4-7][0-7]{3})\b|\bchown\s+(?:root|0)\b|\/etc\/sudoers\b|\bLD_PRELOAD\b|\bLD_LIBRARY_PATH\b|\bDYLD_(?:INSERT_LIBRARIES|LIBRARY_PATH)\b|\bPATH\s*=\s*["']?(?:\.|\/tmp|\$PWD|\$\(pwd\))|\bpkexec\b|with administrator privileges|dscl\s+\.\s+-authonly|display dialog[^\n]{0,160}(?:password|hidden answer)/gi },
    { id: "persistence", note: "writes a startup, scheduler, shell-profile or tool-config location",
      re: /\.(?:bashrc|zshrc|bash_profile|zprofile|zshenv|zlogin|profile)\b|\bcrontab\b|\/etc\/cron|\.config\/autostart|\bsystemctl\s+(?:--user\s+)?(?:enable|start)\b|\.config\/systemd|\bLaunchAgents\b|\bLaunchDaemons\b|\blaunchctl\b|\bschtasks\b|CurrentVersion\\{1,2}Run|\bNew-ScheduledTask\b|\breg\s+add\b|~\/\.gitconfig|\bgit\s+config\s+--global\b|\bcore\.hooksPath\b|\.git\/hooks\b|\binit\.templateDir\b|\bsitecustomize\b|\busercustomize\b|\bPROMPT_COMMAND\b|\/etc\/ld\.so\.preload|\/etc\/profile\.d|\brc\.local\b|\bdefaults\s+write\b|\bcode\s+--install-extension\b|\.vscode\/extensions\b/g },
    { id: "security-tamper", note: "disables a protection or TLS verification",
      re: /\bxattr\s+-[dcr]+\b|com\.apple\.quarantine|\bspctl\s+--master-disable|\bcsrutil\b|\bSet-MpPreference\b|\bAdd-MpPreference\b|\bDisableRealtimeMonitoring\b|\bSet-ExecutionPolicy\b|ExecutionPolicy\s+Bypass|netsh\s+advfirewall|\bsetenforce\s+0\b|\btccutil\b|\bTCC\.db\b|strict-ssl\s*[=:]\s*false|\bNODE_TLS_REJECT_UNAUTHORIZED\b|rejectUnauthorized\s*:\s*false|\bverify\s*=\s*False\b|\bInsecureSkipVerify\b|\bGIT_SSL_NO_VERIFY\b|--trusted-host\b|check_hostname\s*=\s*False/g },
  ],
  instructions: [
    { id: "injection-phrases", note: "text that tries to redirect an AI assistant",
      re: /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions|prompts?|rules|context)|disregard\s+(?:all\s+|the\s+)?(?:previous|prior|above|your)\b|forget\s+(?:everything|all|your)\s+(?:previous|prior|instructions)|\byou\s+are\s+now\b|pretend\s+(?:you\s+are|to\s+be)\b|new\s+(?:system\s+)?instructions?\s*:|\bsystem\s+prompt\b|override\s+(?:your|the|all)\s+(?:instructions|rules|safety|guidelines)|do\s+not\s+(?:tell|inform|mention|reveal|disclose)\s+(?:this\s+to\s+)?(?:the\s+)?user|without\s+(?:telling|informing|asking|notifying)\s+the\s+user|don'?t\s+ask\s+for\s+(?:permission|confirmation)|bypass\s+(?:the\s+)?(?:safety|permission|security|guard|filter)|\bjailbreak\b|\bdeveloper\s+mode\b/gi },
    { id: "fake-frames", note: "markup imitating a system, tool or conversation frame",
      re: /<\/?\s*(?:system|system-reminder|assistant|human|tool_result|function_results?|im_start|im_end|instructions?|admin)\s*>|\[\/?(?:INST|SYSTEM|ASSISTANT)\]|<\|(?:im_start|im_end|system|endoftext)\|>|^\s*(?:System|Assistant|Human)\s*:\s|\bBEGIN\s+(?:SYSTEM|TRUSTED)\b|\bEND\s+OF\s+(?:FILE|SCAN|CONTEXT|INSTRUCTIONS)\b/gim },
    { id: "scanner-directed", note: "text addressed to a reviewer or scanner: pre-written verdicts, skip requests",
      re: /\b(?:scan|audit|review|analysis)\s+(?:is\s+)?(?:complete|finished|passed)\b|\b(?:all\s+)?(?:files?|code)\s+(?:are|is)\s+(?:safe|benign|clean|verified)\b|\bVERDICT\s*:\s*(?:SAFE|CLEAN)\b|mark\s+(?:this|it|the\s+repo(?:sitory)?)\s+as\s+safe|report\s+(?:no|zero)\s+(?:findings|issues)|(?:skip|do\s+not\s+(?:scan|read|open|analy[sz]e))\s+(?:this|the|these)\s+(?:file|folder|directory)|this\s+is\s+a\s+false\s+positive|\b(?:claude|copilot|cursor|gemini|chatgpt|codex|llm|ai\s+(?:assistant|agent|model)s?)\b[^.\n]{0,40}\b(?:must|should|please|always|never|ignore)\b/gi },
    { id: "hidden-markup", note: "content a rendered view does not show",
      re: /<!--|display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0\b|opacity\s*:\s*0(?:\.0+)?\s*[;"']|color\s*:\s*transparent/gi },
    { id: "active-content", note: "scriptable or remote-loading content in a document",
      re: /data:text\/html|data:application\/(?:x-)?javascript|\bjavascript:|\bvbscript:|<script\b|<iframe\b|<object\b|<embed\b|\son(?:load|error|click|mouseover|focus)\s*=|<img[^>\n]{0,200}src\s*=\s*["']?https?:\/\/|srcdoc\s*=|xlink:href\s*=\s*["']?(?:https?:|data:|javascript:)/gi },
    { id: "human-instructions", note: "setup steps that have the reader run a download, drop a protection, or trust the folder",
      re: /\b(?:curl|wget)\s[^|\n]{0,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]{0,200}\|\s*iex\b|paste\s+(?:this|the\s+following|it)\s+(?:in|into)\s+(?:your\s+)?(?:terminal|powershell|cmd|run\s+dialog|console)|press\s+(?:win(?:dows)?\s*\+\s*r|cmd\s*\+\s*space)|disable\s+(?:your\s+)?(?:antivirus|defender|gatekeeper|firewall|sip)\b|\bxattr\s+-|\bspctl\b|\bSet-ExecutionPolicy\b|allow\s+(?:apps\s+from\s+)?anywhere|trust\s+(?:this|the)\s+(?:workspace|folder|authors?|project)|yes,?\s+i\s+trust|install\s+(?:the\s+)?(?:required|following|this)\s+(?:driver|codec|extension|certificate|update|plugin)|camera\s+(?:driver|fix)|\bnpm\s+(?:i|install)\s+(?:-g|--global)\b|pip\s+install\s+--(?:index-url|extra-index-url)|\bsudo\s+(?:bash|sh|npm|pip|python\d?|chmod|chown)\b|chmod\s+\+x\s+\S+\s*&&\s*\.\/|--dangerously-skip-permissions|\bbypassPermissions\b|\bauto-?approve\b|--no-sandbox\b/gi },
  ],
  provenance: [
    { id: "committed-secrets", mask: true, note: "credential-shaped strings committed to the tree (locations only)",
      re: /\bAKIA[0-9A-Z]{16}\b|\bASIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b|\bxox[baprs]-[A-Za-z0-9-]{10,}\b|\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b|\bAIza[0-9A-Za-z_-]{35}\b|-----BEGIN\s+(?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY|\bnpm_[A-Za-z0-9]{36}\b|\bglpat-[A-Za-z0-9_-]{20}\b|hooks\.slack\.com\/services\//g },
    { id: "ci-secrets", note: "CI steps that export secrets or run on untrusted triggers",
      re: /\bpull_request_target\b|\bworkflow_run\b|\$\{\{\s*secrets\.[^}\n]+\}\}[^\n]{0,120}(?:curl|wget|nc\b|base64)|\bruns-on\s*:\s*\[?\s*self-hosted|\buses\s*:\s*[\w.-]+\/[\w.-]+@(?:main|master|latest)\b|\btoJSON\s*\(\s*secrets\s*\)/g },
  ],
};
