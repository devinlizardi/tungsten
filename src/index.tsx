#!/usr/bin/env bun
import { createCliRenderer } from "@opentui/core"
import { createRoot } from "@opentui/react"
import { existsSync } from "node:fs"
import { parseArgs } from "node:util"
import { App, type Actions } from "./app"
import { checkoutPr, needsPrompt, openWorktree } from "./checkout"
import { findClones, type Clone } from "./clones"
import { configFile, readRepoConfig } from "./config"
import { DEMO_HEAD, DEMO_LOGIN, demoBuckets, demoLayers, type PR } from "./data"
import { BUCKETS, bucketIndexes, fetchBuckets, matches, parseSearch } from "./github"
import { currentBranch, type Head } from "./head"
import type { Watch } from "./inbox"
import { watchRepos } from "./poll"
import { cloneRepos, detectRepo, ghHosts, parseRepo, repoKey, repoLabel, type Repo } from "./repo"
import { rerunFailed } from "./rerun"
import { run, type Run } from "./run"
import { stackBuckets } from "./stacks"

const USAGE = `Usage: tungsten [flags]

Flags:
  -R, --repo [HOST/]OWNER/REPO   Select another repository using the [HOST/]OWNER/REPO format;
                                 repeat it or separate repos with commas to list them together
      --demo                     Show sample data instead of fetching from GitHub
      --demo-multiple            Like --demo, with PRs from several repos
      --show-git-prompt          Let c and w show git's prompts (ssh passphrase, credentials);
                                 the app is hidden while they run
      --no-watch                 Don't poll GitHub for changes; r still refreshes
  -h, --help                     Show help

Without -R, lists the repos in ~/.config/tungsten/repos (one [HOST/]OWNER/REPO per line, optionally
followed by its clone's path), or the current clone's repo.`

let repos: Repo[]
let demo: boolean
let showGitPrompt: boolean
let noWatch: boolean
let clones = new Map<string, Clone>()
try {
  const { values } = parseArgs({
    options: {
      repo: { type: "string", short: "R", multiple: true },
      demo: { type: "boolean" },
      "demo-multiple": { type: "boolean" },
      "show-git-prompt": { type: "boolean" },
      "no-watch": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (values.help) {
    console.log(USAGE)
    process.exit(0)
  }
  const demoMultiple = values["demo-multiple"] ?? false
  demo = (values.demo ?? false) || demoMultiple
  showGitPrompt = values["show-git-prompt"] ?? false
  noWatch = values["no-watch"] ?? false
  // Like gh: OWNER/REPO uses gh's default host, and no flag means the repos file, else the current folder's git remotes.
  // --demo shouldn't need a clone, so it falls back to sample repos.
  const hosts = ghHosts()
  const file = configFile()
  const configured = demo ? [] : readRepoConfig(file, hosts.defaultHost)
  const named = (values.repo ?? []).flatMap(v => v.split(",")).map(v => v.trim()).filter(Boolean)
  const listed = named.length ? named.map(r => parseRepo(r, hosts.defaultHost)) : configured.map(e => e.repo)
  repos =
    listed.length ? listed.filter((r, i, all) => all.findIndex(o => repoKey(o) === repoKey(r)) === i) :
    demoMultiple ? ["withgraphite/monologue", "withgraphite/graphite-cli", "withgraphite/retype"].map(r => parseRepo(r)) :
    demo ? [parseRepo("withgraphite/monologue")] :
    [detectRepo(process.cwd(), hosts)]
  // One GraphQL request serves every repo, and it goes to a single host.
  if (new Set(repos.map(r => r.host)).size > 1) throw new Error("all repos must be on the same GitHub host")
  if (!demo) {
    let here: Repo | undefined
    if (!listed.length) here = repos[0]
    else try { here = detectRepo(process.cwd(), hosts) } catch {}
    clones = findClones(repos, configured, here && { repo: here, dir: process.cwd() }, file, { exists: existsSync, remotes: cloneRepos })
  }
} catch (e) {
  console.error(`${(e as Error).message}\n\n${USAGE}`)
  process.exit(1)
}

const load = async (search?: string) => {
  const s = search ? parseSearch(search) : undefined
  if (!demo) return fetchBuckets(repos, s)
  const shown = new Set(bucketIndexes(!!s).map(i => BUCKETS[i]!.name))
  const buckets = demoBuckets(...repos).filter(b => shown.has(b.name))
  return s ? buckets.map(b => ({ name: b.name, prs: b.prs.filter(pr => matches(pr, s)) })) : [...stackBuckets(buckets, demoLayers(...repos), DEMO_LOGIN, repos.length > 1), ...buckets]
}

// Demo data never changes.
const watch: Watch | undefined = demo || noWatch ? undefined : (on, onScreen) => watchRepos(repos, on, onScreen)

const renderer = await createCliRenderer({ exitOnCtrlC: true })

// Commands that may prompt fail instead, so the app stays on screen;
// --show-git-prompt hands them the real terminal, hiding the app while they run.
const runGit: Run = async (cmd, args, opts) => {
  const cwd = opts?.cwd
  if (!opts?.interactive) return run(cmd, args, { cwd })
  if (!showGitPrompt) return run(cmd, args, { cwd, noPrompts: true })
  renderer.suspend()
  try {
    return await run(cmd, args, { cwd, terminal: true })
  } finally {
    renderer.resume()
  }
}

const inDir = (dir: string): Run => (cmd, args, opts) => runGit(cmd, args, { ...opts, cwd: dir })

const withHint = (p: Promise<string>) => p.catch((e: Error) => {
  throw showGitPrompt || !needsPrompt(e.message) ? e : new Error(`${e.message} (run with --show-git-prompt to answer git's prompts)`)
})

const local = (pr: PR, fn: (run: Run) => Promise<string>) => {
  if (demo) return Promise.reject(new Error("not available with --demo"))
  const clone = clones.get(repoKey(pr.repo)) ?? { error: `run tungsten from a clone of ${repoLabel(pr.repo)} to check out its PRs` }
  return "error" in clone ? Promise.reject(new Error(clone.error)) : withHint(fn(inDir(clone.dir)))
}

const actions: Actions = {
  checkout: pr => local(pr, run => checkoutPr(pr, pr.repo, run)),
  worktree: pr => local(pr, run => openWorktree(pr, pr.repo, { run, tmux: !!process.env.TMUX })),
  rerunFailed: pr => demo ? Promise.reject(new Error("not available with --demo")) : rerunFailed(pr, runGit),
}

const readHeads = async (): Promise<Head[]> => {
  if (demo) return [{ repo: repos[0]!, branch: DEMO_HEAD }]
  const found = await Promise.all(repos.map(async repo => {
    const clone = clones.get(repoKey(repo))
    const branch = clone && "dir" in clone ? await currentBranch(inDir(clone.dir)) : undefined
    return branch ? [{ repo, branch }] : []
  }))
  return found.flat()
}

createRoot(renderer).render(<App repos={repos} load={load} watch={watch} actions={actions} readHeads={readHeads} />)
