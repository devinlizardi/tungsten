import type { PR } from "./data"
import { repoKey, type Repo } from "./repo"
import type { Run } from "./run"

export interface Head {
  repo: Repo
  branch: string
}

// -q keeps symbolic-ref silent on a detached HEAD, where it just exits 1.
export async function currentBranch(run: Run): Promise<string | undefined> {
  const r = await run("git", ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => undefined)
  return (r?.code === 0 && r.stdout.trim()) || undefined
}

export const isCheckedOut = (pr: PR, heads: readonly Head[] = []) =>
  heads.some(h => h.branch === pr.branch && repoKey(h.repo) === repoKey(pr.repo))
