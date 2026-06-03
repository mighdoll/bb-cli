# bb

Run `package.json` scripts from **any** directory in a git repo, without `cd`-ing to
the right place first.

```sh
# instead of:  cd ../..  &&  pnpm fix:all
bb fix:all
```

`bb` finds the git repo root, then runs the script using whichever package manager the
repo uses (pnpm / npm / yarn / bun, autodetected). It's handy in monorepos, where the
script you want often lives in the root `package.json` (or another subpackage's) but
you're sitting in a different subpackage.

It's also a good fit for coding agents, which sometimes lose track of their current
directory or run with a different `PATH` than your shell. `bb fix:all` resolves the
repo root and package manager itself, so an agent doesn't have to reason about where
it is.

## Install

`bb` is a single TypeScript file with a `bin` entry, run directly (no build step) by
modern Node's type stripping and by Bun. Any package manager can install it globally
and put `bb` on your `PATH`:

```sh
pnpm add -g bb-cli
# or
npm i -g bb-cli
# or
bun add -g bb-cli
```

For local development of `bb` itself, link it from a clone:

```sh
cd bb-cli
pnpm link --global        # or: ln -s "$PWD/bb.ts" ~/bin/bb  (with ~/bin on PATH)
```

Requires **Node 22.18+ (23+ recommended)**, where TypeScript type stripping runs
without a flag, or **Bun**. There's no build step and no `--experimental-strip-types`:
the published `bb.ts` is executed directly.

Bun users: `bun add -g bb-cli` symlinks `bb` straight to `bb.ts`, so invoking `bb`
follows its `#!/usr/bin/env node` shebang and runs via whatever `node` is on your
`PATH`. If you run Bun with no Node installed, that shebang fails; run it through Bun
explicitly instead — `bun ~/.bun/bin/bb` (or alias `bb` to that). A machine running a
JS monorepo almost always has a recent Node anyway, so this is rarely an issue.

## Usage

```sh
bb                  # or `bb --help` — list available scripts, grouped by source
bb <script> [args]  # run a script
```

Script names are resolved from three sources, in priority order (on a name
collision, a higher source wins):

1. **Local** — scripts in the *current* subpackage's `package.json` (if you're in a
   subdirectory), run from there.
2. **Executables** — files in any configured `scriptDirs` (see below), run directly.
3. **Root** — scripts in the repo root `package.json`, run from the repo root.

Anything `bb` doesn't recognize is passed straight through to the detected package
manager, so `bb install`, `bb add foo`, `bb dlx ...` all work too.

Arguments after the script name are forwarded to the script (with `--` inserted
automatically for npm, which requires it).

## Package manager detection

`bb` picks the package manager in this order:

1. The `packageManager` field in the root `package.json` (e.g. `"pnpm@11.5.0"`).
2. A lockfile at the repo root: `pnpm-lock.yaml` → pnpm, `bun.lockb`/`bun.lock` → bun,
   `yarn.lock` → yarn, `package-lock.json` → npm.
3. Fallback: `npm`.

Lockfiles are committed by convention, so any repo you clone is detected without
configuration. The `npm` fallback only applies to a brand-new repo that has neither a
`packageManager` field nor a lockfile yet.

## Configuration (optional)

`bb` works with zero config. A committed `bb.config.mjs` is also a good way to share
repo-specific scripts: point `scriptDirs` at a directory of executables in the repo,
and everyone who clones it can run those tools as `bb <name>` (and see them in
`bb --help`) without each dev adding the directory to their own `PATH`. To customize
a repo, add a `bb.config.mjs` at the repo root (`.mjs` avoids a Node warning in repos
that aren't `"type": "module"`; a plain `bb.config.js` also works):

```js
// bb.config.mjs
export default {
  // Directories of executables to expose as bb scripts (by file name).
  // Default: [] (no magic directory).
  scriptDirs: [".bb/bin"],

  // Override repo-root detection if your package.json isn't beside .git.
  root: ".",
};
```

For a purely static alternative, put the same object under a `"bb"` key in the root
`package.json` instead. (`bb.config.mjs` / `bb.config.js` take precedence over the
package.json key.)

### Personal (global) config

For settings you want in **every** repo, add a global config (same field shape),
checked in this order (first found wins):

1. `$XDG_CONFIG_HOME/bb-cli/config.mjs`
2. `~/.config/bb-cli/config.mjs`
3. `~/.bb-cli.config.mjs`

(`.js` fallbacks are also accepted at each location.) The global config's `scriptDirs`
are **concatenated** with the repo's: your global dirs (resolved relative to your home
directory) come first, then the repo's dirs (relative to the repo root). So personal
tools show up in every repo, and a repo can still add its own. If a repo script and a
personal script share a name, the repo one wins.

Example `~/.config/bb-cli/config.mjs`:

```js
export default {
  scriptDirs: ["bin", "dev/bin"], // personal tools, relative to your home dir
};
```

## License

MIT
