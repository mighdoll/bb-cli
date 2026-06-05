# rpr

Run `package.json` scripts from **any** directory in a git repo, without `cd`-ing to
the right place first.

```sh
# instead of:  cd ../..  &&  pnpm fix:all
rpr fix:all
```

`rpr` finds the git repo root, then runs the script using whichever package manager the
repo uses (pnpm / npm / yarn / bun, autodetected). It's handy in monorepos, where the
script you want often lives in the root `package.json` (or another subpackage's) but
you're sitting in a different subpackage.

It's also a good fit for coding agents, which sometimes lose track of their current
directory or run with a different `PATH` than your shell. `rpr fix:all` resolves the
repo root and package manager itself, so an agent doesn't have to reason about where
it is.

## Install

`rpr` is a single TypeScript file with a `bin` entry, run directly (no build step) by
modern Node's type stripping and by Bun. Any package manager can install it globally
and put `rpr` on your `PATH`:

```sh
pnpm add -g repo-runner
# or
npm i -g repo-runner
# or
bun add -g repo-runner
```

For local development of `rpr` itself, link it from a clone:

```sh
cd repo-runner
pnpm link --global        # or: ln -s "$PWD/rpr.ts" ~/bin/rpr  (with ~/bin on PATH)
```

Requires **Node 22.18+ (23+ recommended)**, where TypeScript type stripping runs
without a flag, or **Bun**. There's no build step and no `--experimental-strip-types`:
the published `rpr.ts` is executed directly.

Bun users: `bun add -g repo-runner` symlinks `rpr` straight to `rpr.ts`, so invoking `rpr`
follows its `#!/usr/bin/env node` shebang and runs via whatever `node` is on your
`PATH`. If you run Bun with no Node installed, that shebang fails; run it through Bun
explicitly instead — `bun ~/.bun/bin/rpr` (or alias `rpr` to that). A machine running a
JS monorepo almost always has a recent Node anyway, so this is rarely an issue.

## Usage

```sh
rpr                  # or `rpr --help` — list available scripts, grouped by source
rpr <script> [args]  # run a script
```

Script names are resolved from three sources, in priority order (on a name
collision, a higher source wins):

1. **Local** — scripts in the *current* subpackage's `package.json` (if you're in a
   subdirectory), run from there.
2. **Executables** — files in any configured `scriptDirs` (see below), run directly.
3. **Root** — scripts in the repo root `package.json`, run from the repo root.

Anything `rpr` doesn't recognize is passed straight through to the detected package
manager, so `rpr install`, `rpr add foo`, `rpr dlx ...` all work too.

Arguments after the script name are forwarded to the script (with `--` inserted
automatically for npm, which requires it).

## Package manager detection

`rpr` picks the package manager in this order:

1. The `packageManager` field in the root `package.json` (e.g. `"pnpm@11.5.0"`).
2. A lockfile at the repo root: `pnpm-lock.yaml` → pnpm, `bun.lockb`/`bun.lock` → bun,
   `yarn.lock` → yarn, `package-lock.json` → npm.
3. Fallback: `npm`.

Lockfiles are committed by convention, so any repo you clone is detected without
configuration. The `npm` fallback only applies to a brand-new repo that has neither a
`packageManager` field nor a lockfile yet.

## Configuration (optional)

`rpr` works with zero config. A committed `rpr.config.mjs` is also a good way to share
repo-specific scripts: point `scriptDirs` at a directory of executables in the repo,
and everyone who clones it can run those tools as `rpr <name>` (and see them in
`rpr --help`) without each dev adding the directory to their own `PATH`. To customize
a repo, add an `rpr.config.mjs` at the repo root (`.mjs` avoids a Node warning in repos
that aren't `"type": "module"`; a plain `rpr.config.js` also works):

```js
// rpr.config.mjs
export default {
  // Directories of executables to expose as rpr scripts (by file name).
  // Default: [] (no magic directory).
  scriptDirs: [".rpr/bin"],

  // Override repo-root detection if your package.json isn't beside .git.
  root: ".",
};
```

For a purely static alternative, put the same object under an `"rpr"` key in the root
`package.json` instead. (`rpr.config.mjs` / `rpr.config.js` take precedence over the
package.json key.)

### Personal (global) config

For settings you want in **every** repo, add a global config (same field shape),
checked in this order (first found wins):

1. `$XDG_CONFIG_HOME/repo-runner/config.mjs`
2. `~/.config/repo-runner/config.mjs`
3. `~/.repo-runner.config.mjs`

(`.js` fallbacks are also accepted at each location.) The global config's `scriptDirs`
are **concatenated** with the repo's: your global dirs (resolved relative to your home
directory) come first, then the repo's dirs (relative to the repo root). So personal
tools show up in every repo, and a repo can still add its own. If a repo script and a
personal script share a name, the repo one wins.

Example `~/.config/repo-runner/config.mjs`:

```js
export default {
  scriptDirs: ["bin", "dev/bin"], // personal tools, relative to your home dir
};
```

## License

MIT
