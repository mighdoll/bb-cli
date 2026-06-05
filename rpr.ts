#!/usr/bin/env node

// rpr - run package.json scripts from any directory in a git repo.
//
// Discovers scripts from the repo root package.json ("tools"), the current
// directory's package.json ("local", overrides tools), and any configured
// script directories ("dir", executables run directly). Unknown commands pass
// through to the detected package manager. Runs each script from the right cwd
// so you never have to cd to the repo root first.
//
// Config is layered: an optional personal/global config (under ~/.config or
// home) is merged under an optional per-repo config (repo wins per key, but
// scriptDirs from both are concatenated). See loadGlobalConfig / loadRepoConfig
// / mergeConfig.
//
// This file is plain TypeScript and runs directly under Node's type stripping
// (Node 22.18+/23+, on by default) and under Bun. It uses only erasable TS
// syntax (no enum/namespace/parameter properties), so no build step is needed.

import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** Where a discovered script came from; determines how it's run. */
type ScriptSource = "tools" | "local" | "dir";

/** A discovered runnable: a package.json script ("command") or an executable ("path"). */
interface ScriptInfo {
  name: string;
  source: ScriptSource;
  command?: string;
  path?: string;
}

/** Raw config as authored in rpr.config.mjs or the package.json "rpr" key. */
interface RawConfig {
  scriptDirs?: string[];
  root?: string;
}

/** A scriptDir paired with the base it should be resolved against. */
interface ScriptDir {
  base: string;
  dir: string;
}

/** Effective config after merging global + repo (see mergeConfig). */
interface MergedConfig {
  scriptDirs: ScriptDir[];
  root?: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const currentDir = process.cwd();
  const repoRoot = findRepoRoot(currentDir);

  if (!repoRoot) {
    console.error("Error: Could not find a git repository (.git) above the current directory.");
    console.error("rpr must be run inside a git repo (or worktree).");
    process.exit(1);
  }

  const globalConfig = await loadGlobalConfig();
  const repoConfig = await loadRepoConfig(repoRoot);
  const config = mergeConfig(globalConfig, repoConfig, repoRoot);
  const root = repoConfig.root ? resolve(repoRoot, repoConfig.root) : repoRoot;
  const pm = detectPackageManager(root);

  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    showHelp(discoverScripts(root, currentDir, config), pm);
    process.exit(0);
  }

  const [scriptName, ...scriptArgs] = args;
  const scripts = discoverScripts(root, currentDir, config);

  try {
    execute(scriptName, scriptArgs, scripts, root, currentDir, pm);
  } catch {
    process.exit(1);
  }
}

/** Find the repo root containing .git, or null if not found. */
function findRepoRoot(startDir: string): string | null {
  let dir = resolve(startDir);

  while (dir !== "/") {
    if (existsSync(join(dir, ".git"))) return dir;
    const parentDir = dirname(dir);
    if (parentDir === dir) break;
    dir = parentDir;
  }
  return null;
}

const KNOWN_PMS: PackageManager[] = ["npm", "pnpm", "yarn", "bun"];

/** Narrow an arbitrary string to a known package manager. */
function isKnownPm(value: string): value is PackageManager {
  return (KNOWN_PMS as string[]).includes(value);
}

/**
 * Import an ESM config file by default export. `.mjs` is preferred over `.js`
 * because a `.js` in a dir without "type": "module" prints a
 * MODULE_TYPELESS_PACKAGE_JSON warning when imported. Defensive: returns null
 * on any failure.
 */
async function importConfigModule(
  dir: string,
  basenames: string[],
): Promise<RawConfig | null> {
  for (const file of basenames) {
    const configPath = join(dir, file);
    if (!existsSync(configPath)) continue;
    try {
      const mod = await import(pathToFileURL(configPath).href);
      const config = mod.default ?? mod;
      if (config && typeof config === "object") return config;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * Load the per-repo config: `rpr.config.mjs`/`rpr.config.js` at the repo root,
 * else an "rpr" key in the root package.json, else {}.
 */
async function loadRepoConfig(repoRoot: string): Promise<RawConfig> {
  const fromFile = await importConfigModule(repoRoot, [
    "rpr.config.mjs",
    "rpr.config.js",
  ]);
  if (fromFile) return fromFile;

  try {
    const pkgPath = join(repoRoot, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (pkg.rpr && typeof pkg.rpr === "object") return pkg.rpr;
    }
  } catch {
    // ignore
  }

  return {};
}

/**
 * Load the personal/global config, checked (first found wins) at
 * `$XDG_CONFIG_HOME/repo-runner/config.mjs`, `~/.config/repo-runner/config.mjs`, then
 * `~/.repo-runner.config.mjs` (with `.js` fallbacks). Applies to every repo.
 */
async function loadGlobalConfig(): Promise<RawConfig> {
  const home = homedir();
  const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config");
  const candidates: [string, string[]][] = [
    [join(xdg, "repo-runner"), ["config.mjs", "config.js"]],
    [home, [".repo-runner.config.mjs", ".repo-runner.config.js"]],
  ];
  for (const [dir, basenames] of candidates) {
    const config = await importConfigModule(dir, basenames);
    if (config) return config;
  }
  return {};
}

/**
 * Merge global and repo config into one effective config. Shallow merge with
 * the repo winning per key, except `scriptDirs`, which is concatenated:
 * global dirs (resolved relative to home) first, then repo dirs (relative to
 * the repo root). Returns scriptDirs as a list of { base, dir } so each can be
 * resolved against the right root later.
 */
function mergeConfig(
  globalConfig: RawConfig,
  repoConfig: RawConfig,
  repoRoot: string,
): MergedConfig {
  const home = homedir();
  const toDirs = (config: RawConfig, base: string): ScriptDir[] =>
    (Array.isArray(config.scriptDirs) ? config.scriptDirs : []).map(dir => ({
      base,
      dir,
    }));

  return {
    ...globalConfig,
    ...repoConfig,
    scriptDirs: [
      ...toDirs(globalConfig, home),
      ...toDirs(repoConfig, repoRoot),
    ],
  };
}

/**
 * Detect the package manager. Precedence: the `packageManager` field in the
 * root package.json, then a lockfile sniff, then `npm`. Lockfiles are committed
 * by convention, so a cloned repo is detected without any config; the npm
 * fallback only applies to a brand-new repo with neither signal yet.
 */
function detectPackageManager(repoRoot: string): PackageManager {
  try {
    const pkgPath = join(repoRoot, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      // e.g. "pnpm@11.5.0" -> "pnpm"
      const field = (pkg.packageManager || "").split("@")[0];
      if (isKnownPm(field)) return field;
    }
  } catch {
    // ignore
  }

  const lockfiles: [string, PackageManager][] = [
    ["pnpm-lock.yaml", "pnpm"],
    ["bun.lockb", "bun"],
    ["bun.lock", "bun"],
    ["yarn.lock", "yarn"],
    ["package-lock.json", "npm"],
  ];
  for (const [file, pm] of lockfiles) {
    if (existsSync(join(repoRoot, file))) return pm;
  }

  return "npm";
}

/** Read the scripts object from a package.json, or {} if missing/unreadable. */
function loadScripts(packagePath: string): Record<string, string> {
  if (!existsSync(packagePath)) return {};

  try {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
    return pkg.scripts || {};
  } catch {
    return {};
  }
}

/** List the names of executable files in a directory. */
function findExecutables(dir: string): string[] {
  if (!existsSync(dir)) return [];

  try {
    return readdirSync(dir).filter(file => {
      try {
        const stat = statSync(join(dir, file));
        return stat.isFile() && (stat.mode & 0o111) !== 0;
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

/**
 * Merge scripts from tools (root package.json), configured script dirs, and
 * local (current directory) package.json. Later sources override earlier ones,
 * so local wins over tools.
 */
function discoverScripts(
  repoRoot: string,
  currentDir: string,
  config: MergedConfig,
): Map<string, ScriptInfo> {
  const rootPackagePath = join(repoRoot, "package.json");

  const toolsScripts = loadPackageScripts(rootPackagePath, "tools");
  const dirScripts = loadScriptDirs(config);

  const localPackagePath = join(currentDir, "package.json");
  let localScripts: ScriptInfo[] = [];
  if (existsSync(localPackagePath) && localPackagePath !== rootPackagePath) {
    localScripts = loadPackageScripts(localPackagePath, "local");
  }

  const allScripts = [...toolsScripts, ...dirScripts, ...localScripts];
  return new Map(allScripts.map(s => [s.name, s]));
}

/** Build ScriptInfo[] for the scripts in a package.json. */
function loadPackageScripts(
  packagePath: string,
  source: ScriptSource,
): ScriptInfo[] {
  if (!existsSync(packagePath)) return [];

  const packageScripts = loadScripts(packagePath);
  return Object.entries(packageScripts).map(([name, command]) => ({
    name,
    source,
    command,
  }));
}

/**
 * Load executables from each configured script directory. `config.scriptDirs`
 * is a list of { base, dir } (from mergeConfig); each dir is resolved against
 * its base (home for global dirs, repo root for repo dirs). Each executable is
 * exposed as a script of its file name.
 */
function loadScriptDirs(config: MergedConfig): ScriptInfo[] {
  const dirs = Array.isArray(config.scriptDirs) ? config.scriptDirs : [];

  return dirs.flatMap(({ base, dir }) => {
    const absDir = resolve(base, dir);
    return findExecutables(absDir).map(name => ({
      name,
      source: "dir" as const,
      path: join(absDir, name),
    }));
  });
}

/** Execute a discovered script, or pass an unknown command through to the PM. */
function execute(
  scriptName: string,
  scriptArgs: string[],
  scripts: Map<string, ScriptInfo>,
  repoRoot: string,
  currentDir: string,
  pm: PackageManager,
): void {
  const scriptInfo = scripts.get(scriptName);

  if (scriptInfo) {
    runScript(scriptInfo, scriptArgs, repoRoot, currentDir, pm);
  } else {
    const cmd = `${pm} ${scriptName} ${quoteArgs(scriptArgs)}`.trim();
    execSync(cmd, { stdio: "inherit", cwd: currentDir });
  }
}

/** Run a script using the method appropriate for its source. */
function runScript(
  scriptInfo: ScriptInfo,
  args: string[],
  repoRoot: string,
  currentDir: string,
  pm: PackageManager,
): void {
  const { source, name, path } = scriptInfo;

  if (source === "dir" && path) {
    const cmd = `${path} ${quoteArgs(args)}`.trim();
    execSync(cmd, { stdio: "inherit", cwd: currentDir });
  } else if (source === "local") {
    runPmScript(pm, name, args, currentDir);
  } else if (source === "tools") {
    runPmScript(pm, name, args, repoRoot);
  }
}

/** Run a package.json script via the detected package manager. */
function runPmScript(
  pm: PackageManager,
  scriptName: string,
  args: string[],
  cwd: string,
): void {
  // npm requires `--` to forward args to the script; pnpm/yarn/bun don't need
  // it but tolerate it, so only npm gets the separator.
  const sep = pm === "npm" && args.length > 0 ? "-- " : "";
  const cmd = `${pm} run ${scriptName} ${sep}${quoteArgs(args)}`.trim();
  execSync(cmd, { stdio: "inherit", cwd });
}

/** Shell-quote arguments that contain whitespace or shell metacharacters. */
function quoteArgs(args: string[]): string {
  return args
    .map(arg =>
      /[\s"'`$|&;<>()\\]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg,
    )
    .join(" ");
}

/** Print usage and the available scripts grouped by source. */
function showHelp(scripts: Map<string, ScriptInfo>, pm: PackageManager): void {
  console.log("Usage: rpr <script> [args...]");
  console.log("\nAvailable scripts:");

  printGroup(filterBySource(scripts, "local"), "Local (current directory)");
  printGroup(filterBySource(scripts, "tools"), "Root (from package.json)");
  printGroup(filterBySource(scripts, "dir"), "Executables (from scriptDirs)");

  console.log(`\nAny other command is passed through to ${pm}.`);
}

/** Print a group of scripts under a title, skipping empty groups. */
function printGroup(scripts: ScriptInfo[], title: string): void {
  if (scripts.length === 0) return;
  console.log(`\n  ${title}:`);
  for (const script of scripts) console.log(`    ${script.name}`);
}

/** Filter discovered scripts to those from the given source. */
function filterBySource(
  scripts: Map<string, ScriptInfo>,
  source: ScriptSource,
): ScriptInfo[] {
  return Array.from(scripts.values()).filter(s => s.source === source);
}

await main();
