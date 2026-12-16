import type { PR } from "./data"
import { repoArg, type Repo } from "./repo"
import type { Run, RunResult } from "./run"

// CANCELLED is usually deliberate and STARTUP_FAILURE ran no jobs, so neither is rerun.
const FAILED = new Set(["FAILURE", "TIMED_OUT"])
const STATUS_FAILED = new Set(["FAILURE", "ERROR"])

export interface SuiteNode {
  status: string
  conclusion: string | null
  app: { slug: string } | null
  repository: { name: string; owner: { login: string } }
  workflowRun: { databaseId: number; event: string; workflow: { databaseId: number } } | null
}

interface CommitNode {
  status: { contexts: { state: string }[] } | null
  checkSuites: { nodes: (SuiteNode | null)[] } | null
}

export interface ChecksResponse {
  data?: { repository: { pullRequest: { commits: { nodes: ({ commit: CommitNode } | null)[] } } | null } | null } | null
  errors?: { message: string }[]
}

export const checksQuery = (number: number) => `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: ${number}) { commits(last: 1) { nodes { commit {
    status { contexts { state } }
    checkSuites(first: 100) { nodes { status conclusion app { slug } repository { name owner { login } } workflowRun { databaseId event workflow { databaseId } } } }
  } } } } }
}`

export interface RerunPlan {
  failed: number[]
  running: number
  elsewhere: number
}

const sameRepo = (s: SuiteNode, r: Repo) =>
  s.repository.owner.login.toLowerCase() === r.owner.toLowerCase() && s.repository.name.toLowerCase() === r.name.toLowerCase()

const failedSuite = (s: SuiteNode) => s.status === "COMPLETED" && FAILED.has(s.conclusion ?? "")

export function planRerun(res: ChecksResponse, repo: Repo): RerunPlan {
  if (res.errors?.length) throw new Error(res.errors.map(e => e.message).join("; "))
  const commit = res.data?.repository?.pullRequest?.commits.nodes[0]?.commit
  const suites = (commit?.checkSuites?.nodes ?? []).filter((s): s is SuiteNode => s !== null)
  const latest = new Map<string, { suite: SuiteNode; id: number }>()
  for (const suite of suites) {
    const run = suite.workflowRun
    if (!run || !sameRepo(suite, repo)) continue
    const key = `${run.workflow.databaseId} ${run.event}`
    const seen = latest.get(key)
    if (!seen || seen.id < run.databaseId) latest.set(key, { suite, id: run.databaseId })
  }
  const runs = [...latest.values()]
  const cantRerun = suites.filter(s => (s.workflowRun ? !sameRepo(s, repo) : s.app?.slug !== "github-actions") && failedSuite(s))
  const statuses = (commit?.status?.contexts ?? []).filter(c => STATUS_FAILED.has(c.state))
  return {
    failed: runs.filter(r => failedSuite(r.suite)).map(r => r.id),
    running: runs.filter(r => r.suite.status !== "COMPLETED").length,
    elsewhere: cantRerun.length + statuses.length,
  }
}

async function gh(run: Run, args: string[]): Promise<RunResult> {
  try {
    return await run("gh", args)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new Error("gh is not installed (https://cli.github.com)")
    throw e
  }
}

const firstLine = (r: RunResult, what: string) => r.stderr.trim().split("\n")[0] || `${what} exited with code ${r.code}`
const runs = (n: number) => `${n} ${n === 1 ? "run" : "runs"}`

export async function rerunFailed(pr: PR, run: Run): Promise<string | { info: string }> {
  if (!pr.open) return { info: `PR #${pr.number} is ${pr.state === "merged" ? "merged" : "closed"}; nothing to rerun` }
  const q = await gh(run, ["api", "graphql", "--hostname", pr.repo.host, "-f", `query=${checksQuery(pr.number)}`, "-f", `owner=${pr.repo.owner}`, "-f", `name=${pr.repo.name}`])
  let res: ChecksResponse | undefined
  try {
    res = JSON.parse(q.stdout)
  } catch {}
  if (!res || (q.code !== 0 && !res.errors?.length)) throw new Error(firstLine(q, "gh api graphql"))
  const plan = planRerun(res, pr.repo)
  if (plan.failed.length === 0) {
    if (plan.running > 0) return { info: `Nothing failed yet on PR #${pr.number}; ${runs(plan.running)} still in progress` }
    if (plan.elsewhere > 0) return { info: `No failed GitHub Actions runs on PR #${pr.number}; its failing checks can't be rerun here` }
    return { info: `Nothing failed on PR #${pr.number}` }
  }
  let started = 0
  let error: string | undefined
  for (const id of plan.failed) {
    const r = await gh(run, ["run", "rerun", String(id), "--failed", "-R", repoArg(pr.repo)])
    if (r.code === 0) started++
    else error ??= firstLine(r, "gh run rerun")
  }
  if (error) throw new Error(started ? `Reran ${started} of ${runs(plan.failed.length)} of PR #${pr.number}; ${error}` : error)
  const still = plan.running ? `; ${plan.running} still in progress` : ""
  return `Rerunning failed jobs in ${runs(started)} of PR #${pr.number}${still}`
}
