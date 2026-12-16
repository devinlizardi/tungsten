import { tilde, type RepoEntry } from "./config"
import { repoKey, repoLabel, type Repo } from "./repo"

export type Clone = { dir: string } | { error: string }

export interface CloneProbe {
  exists: (dir: string) => boolean
  remotes: (dir: string) => Repo[]
}

export function findClones(repos: Repo[], entries: RepoEntry[], here: { repo: Repo; dir: string } | undefined, file: string, probe: CloneProbe, home?: string): Map<string, Clone> {
  const clones = new Map<string, Clone>()
  for (const repo of repos) {
    const key = repoKey(repo)
    const label = repoLabel(repo)
    const path = entries.find(e => repoKey(e.repo) === key)?.path
    clones.set(key,
      here && repoKey(here.repo) === key ? { dir: here.dir } :
      path === undefined ? { error: `run tungsten from a clone of ${label}, or add its clone path to ${tilde(file, home)}` } :
      !probe.exists(path) ? { error: `${tilde(path, home)} doesn't exist; fix ${label}'s clone path in ${tilde(file, home)}` } :
      !probe.remotes(path).some(r => repoKey(r) === key) ? { error: `${tilde(path, home)} isn't a clone of ${label}` } :
      { dir: path })
  }
  return clones
}
