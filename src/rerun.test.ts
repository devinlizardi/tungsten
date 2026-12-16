import { describe, expect, test } from "bun:test"
import { demoBuckets, type PR } from "./data"
import { parseRepo } from "./repo"
import { planRerun, rerunFailed, type ChecksResponse, type SuiteNode } from "./rerun"
import type { Run, RunResult } from "./run"

const repo = parseRepo("cli/cli")
const pr: PR = { ...demoBuckets(repo)[0]!.prs[0]!, number: 42, repo }

interface SuiteOpts {
  id?: number
  workflow?: number
  event?: string
  status?: string
  conclusion?: string | null
  app?: string
  repo?: string
  run?: boolean
}

let nextId = 100
const suite = ({ id = nextId++, workflow = 1, event = "pull_request", status = "COMPLETED", conclusion = "SUCCESS", app = "github-actions", repo: where = "cli/cli", run = true }: SuiteOpts = {}): SuiteNode => {
  const [owner, name] = where.split("/") as [string, string]
  return {
    status,
    conclusion,
    app: { slug: app },
    repository: { name, owner: { login: owner } },
    workflowRun: run ? { databaseId: id, event, workflow: { databaseId: workflow } } : null,
  }
}

const failed = (o: SuiteOpts = {}) => suite({ conclusion: "FAILURE", ...o })
const running = (o: SuiteOpts = {}) => suite({ status: "IN_PROGRESS", conclusion: null, ...o })

const response = (suites: (SuiteNode | null)[], statuses: string[] = []): ChecksResponse => ({
  data: {
    repository: {
      pullRequest: {
        commits: { nodes: [{ commit: { status: { contexts: statuses.map(state => ({ state })) }, checkSuites: { nodes: suites } } }] },
      },
    },
  },
})

describe("planRerun", () => {
  test("reruns the failed run only", () => {
    const plan = planRerun(response([failed({ id: 7, workflow: 1 }), suite({ id: 8, workflow: 2 })]), repo)
    expect(plan).toEqual({ failed: [7], running: 0, elsewhere: 0 })
  })

  test("TIMED_OUT counts as failed; the other conclusions do not", () => {
    expect(planRerun(response([suite({ id: 1, conclusion: "TIMED_OUT" })]), repo).failed).toEqual([1])
    for (const [i, conclusion] of ["CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED", "SKIPPED", "NEUTRAL"].entries()) {
      expect(planRerun(response([suite({ id: i, conclusion })]), repo)).toEqual({ failed: [], running: 0, elsewhere: 0 })
    }
  })

  test("a run still going counts as running, not failed", () => {
    expect(planRerun(response([running({ id: 1 }), running({ id: 2, workflow: 2, status: "QUEUED" })]), repo)).toEqual({ failed: [], running: 2, elsewhere: 0 })
  })

  test("only the newest run of a workflow and event decides", () => {
    expect(planRerun(response([failed({ id: 1 }), suite({ id: 2 })]), repo).failed).toEqual([])
    expect(planRerun(response([suite({ id: 1 }), failed({ id: 2 })]), repo).failed).toEqual([2])
    expect(planRerun(response([failed({ id: 2 }), suite({ id: 1 })]), repo).failed).toEqual([2])
  })

  test("a newer run still going wins over an older failed one", () => {
    expect(planRerun(response([failed({ id: 1 }), running({ id: 2 })]), repo)).toEqual({ failed: [], running: 1, elsewhere: 0 })
  })

  test("push and pull_request runs of one workflow are separate", () => {
    const plan = planRerun(response([failed({ id: 1, event: "push" }), failed({ id: 2, event: "pull_request" })]), repo)
    expect(plan.failed).toEqual([1, 2])
  })

  test("a failed run in another repo is counted, not rerun", () => {
    expect(planRerun(response([failed({ id: 1, repo: "someone/cli" })]), repo)).toEqual({ failed: [], running: 0, elsewhere: 1 })
  })

  test("repo names match case-insensitively", () => {
    expect(planRerun(response([failed({ id: 1, repo: "CLI/Cli" })]), repo).failed).toEqual([1])
  })

  test("failures from other CI and failing statuses are counted", () => {
    expect(planRerun(response([failed({ app: "circleci", run: false })]), repo).elsewhere).toBe(1)
    expect(planRerun(response([], ["FAILURE", "ERROR", "SUCCESS", "PENDING"]), repo).elsewhere).toBe(2)
  })

  test("an Actions suite without a run is ignored", () => {
    expect(planRerun(response([suite({ status: "QUEUED", conclusion: null, run: false }), failed({ run: false })]), repo)).toEqual({ failed: [], running: 0, elsewhere: 0 })
  })

  test("missing data gives an empty plan", () => {
    const empty = { failed: [], running: 0, elsewhere: 0 }
    expect(planRerun(response([null, suite({ id: 1 })]), repo)).toEqual(empty)
    expect(planRerun({ data: { repository: { pullRequest: { commits: { nodes: [{ commit: { status: null, checkSuites: null } }] } } } } }, repo)).toEqual(empty)
    expect(planRerun({ data: { repository: { pullRequest: null } } }, repo)).toEqual(empty)
    expect(planRerun({ data: null }, repo)).toEqual(empty)
  })

  test("GraphQL errors throw their messages", () => {
    expect(() => planRerun({ errors: [{ message: "Bad field" }, { message: "Rate limited" }] }, repo)).toThrow("Bad field; Rate limited")
  })
})

const GRAPHQL = "gh api graphql --hostname"

// The graphql call is answered by prefix because its query is long.
function fakeRun(graphql: Partial<RunResult> | ChecksResponse, answers: Record<string, Partial<RunResult>> = {}) {
  const calls: string[] = []
  const reply: Partial<RunResult> = "stdout" in graphql || "stderr" in graphql || "code" in graphql ? (graphql as Partial<RunResult>) : { stdout: JSON.stringify(graphql) }
  const run: Run = async (cmd, args) => {
    const line = [cmd, ...args].join(" ")
    calls.push(line)
    return { code: 0, stdout: "", stderr: "", ...(line.startsWith(GRAPHQL) ? reply : answers[line]) }
  }
  return { run, cmds: () => calls }
}

const rerun = (id: number) => `gh run rerun ${id} --failed -R github.com/cli/cli`
const reruns = (cmds: string[]) => cmds.filter(c => c.startsWith("gh run rerun"))

describe("rerunFailed", () => {
  test("reruns the failed jobs of one failed run", async () => {
    const f = fakeRun(response([failed({ id: 111 }), suite({ id: 112, workflow: 2 })]))
    expect(await rerunFailed(pr, f.run)).toBe("Rerunning failed jobs in 1 run of PR #42")
    expect(f.cmds()).toHaveLength(2)
    expect(f.cmds()[0]).toStartWith(`${GRAPHQL} github.com -f query=query(`)
    expect(f.cmds()[0]).toContain("pullRequest(number: 42)")
    expect(f.cmds()[0]).toEndWith("-f owner=cli -f name=cli")
    expect(f.cmds()[1]).toBe(rerun(111))
  })

  test("reports runs still in progress next to the reruns", async () => {
    const f = fakeRun(response([failed({ id: 1, workflow: 1 }), failed({ id: 2, workflow: 2 }), running({ id: 3, workflow: 3 })]))
    expect(await rerunFailed(pr, f.run)).toBe("Rerunning failed jobs in 2 runs of PR #42; 1 still in progress")
    expect(reruns(f.cmds())).toEqual([rerun(1), rerun(2)])
  })

  test("nothing failed yet while runs are going", async () => {
    const f = fakeRun(response([running({ id: 1 }), running({ id: 2, workflow: 2 })]))
    expect(await rerunFailed(pr, f.run)).toEqual({ info: "Nothing failed yet on PR #42; 2 runs still in progress" })
    expect(reruns(f.cmds())).toEqual([])
  })

  test("nothing it can rerun, or nothing failed", async () => {
    const other = fakeRun(response([failed({ app: "circleci", run: false })]))
    expect(await rerunFailed(pr, other.run)).toEqual({ info: "No failed GitHub Actions runs on PR #42; its failing checks can't be rerun here" })
    const fork = fakeRun(response([failed({ repo: "someone/cli" })]))
    expect(await rerunFailed(pr, fork.run)).toEqual({ info: "No failed GitHub Actions runs on PR #42; its failing checks can't be rerun here" })
    const passed = fakeRun(response([suite()]))
    expect(await rerunFailed(pr, passed.run)).toEqual({ info: "Nothing failed on PR #42" })
    expect([...other.cmds(), ...fork.cmds(), ...passed.cmds()].filter(c => !c.startsWith(GRAPHQL))).toEqual([])
  })

  test("a superseded failure or a cancelled run is nothing failed", async () => {
    const superseded = fakeRun(response([failed({ id: 1 }), suite({ id: 2 })]))
    expect(await rerunFailed(pr, superseded.run)).toEqual({ info: "Nothing failed on PR #42" })
    const cancelled = fakeRun(response([suite({ id: 3, conclusion: "CANCELLED" })]))
    expect(await rerunFailed(pr, cancelled.run)).toEqual({ info: "Nothing failed on PR #42" })
    expect(reruns([...superseded.cmds(), ...cancelled.cmds()])).toEqual([])
  })

  test("tries every failed run, then reports the first error with how many started", async () => {
    const error = "HTTP 403: Must have admin rights to Repository."
    const f = fakeRun(response([failed({ id: 1, workflow: 1 }), failed({ id: 2, workflow: 2 })]), { [rerun(2)]: { code: 1, stderr: `${error}\nsecond line\n` } })
    await expect(rerunFailed(pr, f.run)).rejects.toThrow(`Reran 1 of 2 runs of PR #42; ${error}`)
    expect(reruns(f.cmds())).toEqual([rerun(1), rerun(2)])
  })

  test("when every rerun fails the error is gh's alone", async () => {
    const f = fakeRun(response([failed({ id: 1 })]), { [rerun(1)]: { code: 1, stderr: "HTTP 403: Must have admin rights to Repository." } })
    await expect(rerunFailed(pr, f.run)).rejects.toThrow(/^HTTP 403: Must have admin rights to Repository\.$/)
  })

  test("a rerun that fails without a message names the command", async () => {
    const f = fakeRun(response([failed({ id: 1 })]), { [rerun(1)]: { code: 4 } })
    await expect(rerunFailed(pr, f.run)).rejects.toThrow("gh run rerun exited with code 4")
  })

  test("a failed lookup shows gh's message", async () => {
    const f = fakeRun({ code: 1, stderr: "error connecting to api.github.com\nCheck your internet connection" })
    await expect(rerunFailed(pr, f.run)).rejects.toThrow(/^error connecting to api\.github\.com$/)
    expect(reruns(f.cmds())).toEqual([])
  })

  test("GraphQL errors in the answer are shown", async () => {
    const f = fakeRun({ errors: [{ message: "Could not resolve to a PullRequest with the number of 42." }] })
    await expect(rerunFailed(pr, f.run)).rejects.toThrow("Could not resolve to a PullRequest with the number of 42.")
    const exit1 = fakeRun({ code: 1, stdout: JSON.stringify({ errors: [{ message: "Bad credentials" }] }) })
    await expect(rerunFailed(pr, exit1.run)).rejects.toThrow("Bad credentials")
  })

  test("merged and closed PRs ask GitHub nothing", async () => {
    const f = fakeRun(response([failed()]))
    expect(await rerunFailed({ ...pr, open: false, state: "merged" }, f.run)).toEqual({ info: "PR #42 is merged; nothing to rerun" })
    expect(await rerunFailed({ ...pr, open: false, state: "author" }, f.run)).toEqual({ info: "PR #42 is closed; nothing to rerun" })
    expect(f.cmds()).toEqual([])
  })

  test("a missing gh says so", async () => {
    const run: Run = async () => {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" })
    }
    await expect(rerunFailed(pr, run)).rejects.toThrow("gh is not installed (https://cli.github.com)")
  })

  test("other hosts are passed through", async () => {
    const ghe = parseRepo("ghe.example.com/acme/app")
    const f = fakeRun(response([failed({ id: 9, repo: "acme/app" })]))
    await rerunFailed({ ...pr, repo: ghe }, f.run)
    expect(f.cmds()[0]).toStartWith(`${GRAPHQL} ghe.example.com -f query=`)
    expect(f.cmds()[0]).toEndWith("-f owner=acme -f name=app")
    expect(f.cmds()[1]).toBe("gh run rerun 9 --failed -R ghe.example.com/acme/app")
  })

  test("the PR's own repo is targeted, whichever repo that is", async () => {
    const f = fakeRun(response([failed({ id: 5, repo: "acme/app-ios" })]))
    await rerunFailed({ ...pr, repo: parseRepo("acme/app-ios") }, f.run)
    expect(f.cmds()[0]).toEndWith("-f owner=acme -f name=app-ios")
    expect(f.cmds()[1]).toBe("gh run rerun 5 --failed -R github.com/acme/app-ios")
  })
})
