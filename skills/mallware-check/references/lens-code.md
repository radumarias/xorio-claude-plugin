# Lens: code — what the code does when it runs

The triggers lens asks what starts by itself. You ask what happens once anything runs: `npm start`, the test suite, a build, an import. Your subject is code that executes other code it did not come with, code that hides what it is, and files that are not what their names say.

## What the sweep gives you

Your ids, by check:

| Check | What it means | What you do |
|-------|---------------|-------------|
| `run-entry` (READ) | a file that runs when the project is used: a build, test or bundler config, a makefile, a setup script, or the file an `npm` script or launch configuration starts | read the whole file. A config file's ordinary job is short; anything else in it is why you are reading |
| `hidden-text`, `hidden-after-blank-lines` | text placed where a reader will not see it: after a long run of blanks on a line, or after a screenful of empty lines | `SWEEP show FILE --line N --col C` on the column given, and judge the text itself. Where the message says the line reads as a comment or opens a string, confirm that it really is one, and not the content of a multi-line string or template that gets evaluated |
| `long-line`, `oversized-text` | a line or file long enough to hide appended code | look at the far end, not the start |
| `invisible-char`, `invisible-identifier-char`, `bidi-override`, `js-line-separator`, `cr-overwrite`, `nul-in-text`, `utf16-source` | characters that make a file read differently to a person, a search tool and an interpreter | the sweep's view shows them as `<U+XXXX>`: read the line as the interpreter would |
| `masquerade-script`, `masquerade-text`, `masquerade-archive`, `masquerade-opaque`, `masquerade-mismatch`, `trailing-data` | a file whose bytes are not what its extension claims, or that carries data after its proper end | what is it really, and does anything load or execute it? Search for the file name |
| `kci` (REVIEW) | a known-campaign indicator in a file that reads as a document | confirm it is a write-up that quotes the indicator and that nothing executes or imports the file |

CRITICALs listed for your lens (`hidden-code`, `kci` in anything that can run, `masquerade-script` on a data extension, `masquerade-exec`, `polyglot`, `py-source-codec`) are final. Add what the hidden code does and what loads the file; do not re-argue them.

The PATTERN FAMILIES section counts hits per family and shows the files that carry them. Triage by count, then read the hits in context:

- `dyn-exec-js`, `dyn-exec-py`, `dyn-exec-other` — evaluators and dynamic compilation
- `child-process`, `shell-exec`, `node-inline` — starting other programs, inline code on a command line
- `require-tricks` — a module loader reached indirectly: handed into a constructed function, parked in a global slot, split strings
- `obfuscation`, `obfuscator-ids` — decoders, character-code assembly, long encoded literals, identifiers in the style of an obfuscator
- `reverse-shell`, `miner` — what they say
- `stage-drop`, `background` — writing a second stage to a temp or hidden path, detaching a process

A family hit is where to look, not a finding. Most dynamic-execution hits in a real project are build tooling, test runners and template engines.

## The hunt

**Dynamic execution.** For each evaluator or child-process call that takes anything but a constant: where does the argument come from? Follow it back. Input that arrives from a network response, a decoded literal, a file with a data extension, an environment variable or a global slot is the pattern you are looking for.

**Fetch → execute loaders.** The visible source may hold nothing but an innocent-looking request; the malware is what comes back. Trace every network response to its consumers. Look for initialisers with harmless names (`initConfig`, `loadSettings`, `checkUpdate`) called at module top level in config or utility files, whose body is an outbound call; a response field that is hex- or base64-decoded into a URL or into code; a second stage written to a temp or hidden path and then run; a delay, a platform check or a virtual-machine check before the call.

**Obfuscation.** Obfuscator-style identifiers and string-array decoders in a tree that is otherwise readable source; one minified or packed file where its neighbours are plain; bracket access on a global object with a one-character or meaningless key (loaders stash their stages there); keywords assembled a character at a time; long encoded literals next to a decoder. The current known-campaign indicators are listed as `KCI` in `sweep-tables.mjs` and matched mechanically; your job is the variant that rotated its strings.

**Hidden in plain sight.** The mechanical checks catch code after a hundred blanks. Look also at the shorter runs they report as leads, at the far end of very long lines, at code after a block of empty lines at the end of a file, and at anything a carriage return or a bidirectional override would show differently in a terminal than in the file.

**Masquerading files.** A font, image, log or data file that is really a script is waiting for an interpreter to be pointed at it (Node runs any extension). For each masquerade lead, and for text files that should hold no code (`*.map`, `*.d.ts`, `*.snap`, `*.txt`, licence files), check whether anything requires, imports, preloads or spawns it.

**Entry points.** Read the `run-entry` files, and from each follow the first-party modules it loads far enough to know what runs at start-up: module-level statements run on import, before any function is called.

## Criteria

**CRITICAL**

- bytes that were fetched, decoded or read from a non-code file reach an evaluator, a compiler, a module loader or a child process — whatever the endpoint serves today
- a module loader or `require` handed into a constructed function, or stored on a global object under a meaningless key
- obfuscator-style identifiers with a string-array decoder, or control flow flattened over a split string, in first-party source
- code that executes a file with a data extension, or a data-named file that holds a program and is loaded by something
- a reverse shell, a bind shell or a miner
- a second stage written to a temp or hidden path and executed, or a detached background process started at load
- a carriage return, bidirectional override or invisible character that changes what a line of code does compared with what it shows
- code at module top level of a config or entry file that performs a request, decodes a string or spawns a process with no connection to the file's purpose

**WARNING**

- an evaluator or child process with non-constant input whose origin you could not establish
- minified, packed or machine-generated code where hand-written source is expected, with no build step that explains it
- high-entropy blobs or long encoded literals with no visible consumer
- a masquerading file that nothing appears to load
- virtual-machine, sandbox or debugger detection in a project with no reason for it

**Not findings**: bundler and test-runner internals, template engines, `child_process` in build scripts that run the project's own tools with constant arguments, generated protobuf or parser tables, snapshot and fixture files that pad with spaces — once you have looked and that is what they are.
