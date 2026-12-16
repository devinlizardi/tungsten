import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { parseRepo, repoKey, type Repo } from "./repo"

export interface RepoEntry {
  repo: Repo
  path?: string
}

export const configFile = (env = process.env, home = homedir()) =>
  join(env.XDG_CONFIG_HOME || join(home, ".config"), "tungsten", "repos")

export const tilde = (path: string, home = homedir()) =>
  path === home || path.startsWith(home + "/") ? "~" + path.slice(home.length) : path

export function parseRepoConfig(text: string, defaultHost: string, home = homedir()): RepoEntry[] {
  const entries: RepoEntry[] = []
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith("#")) return
    const at = (message: string) => new Error(`line ${i + 1}: ${message}`)
    const [, spec = "", rest = ""] = line.match(/^(\S+)\s*(.*)$/) ?? []
    let repo: Repo
    try {
      repo = parseRepo(spec, defaultHost)
    } catch (e) {
      throw at((e as Error).message)
    }
    const path = rest === "~" ? home : rest.startsWith("~/") ? join(home, rest.slice(2)) : rest || undefined
    if (path !== undefined && !isAbsolute(path)) throw at(`the clone path must be absolute or start with ~/, got "${rest}"`)
    if (!entries.some(e => repoKey(e.repo) === repoKey(repo))) entries.push({ repo, path })
  })
  return entries
}

export function readRepoConfig(file: string, defaultHost: string, home = homedir()): RepoEntry[] {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
    throw e
  }
  try {
    return parseRepoConfig(text, defaultHost, home)
  } catch (e) {
    throw new Error(`${tilde(file, home)}: ${(e as Error).message}`)
  }
}
