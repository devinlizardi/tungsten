import { expect, test } from "bun:test"
import { demoBuckets, type PR } from "./data"
import { currentBranch, isCheckedOut } from "./head"
import { parseRepo } from "./repo"
import type { Run, RunResult } from "./run"

const repo = parseRepo("cli/cli")
const pr: PR = { ...demoBuckets(repo)[0]!.prs[0]!, branch: "feature/x" }

function fakeRun(result: Partial<RunResult> | Error) {
  const calls: { cmd: string; args: string[] }[] = []
  const run: Run = async (cmd, args) => {
    calls.push({ cmd, args })
    if (result instanceof Error) throw result
    return { code: 0, stdout: "", stderr: "", ...result }
  }
  return { run, calls }
}

test("currentBranch reads the branch HEAD points at", async () => {
  const { run, calls } = fakeRun({ stdout: "feature/x\n" })
  expect(await currentBranch(run)).toBe("feature/x")
  expect(calls).toEqual([{ cmd: "git", args: ["symbolic-ref", "--short", "-q", "HEAD"] }])
})

test("currentBranch finds no branch on a detached HEAD or when git can't run", async () => {
  expect(await currentBranch(fakeRun({ code: 1 }).run)).toBeUndefined()
  expect(await currentBranch(fakeRun(Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" })).run)).toBeUndefined()
})

test("isCheckedOut needs the same repo and the same branch", () => {
  const head = { repo, branch: "feature/x" }
  expect(isCheckedOut(pr, [head])).toBe(true)
  expect(isCheckedOut({ ...pr, repo: parseRepo("cli/other") }, [head])).toBe(false)
  expect(isCheckedOut({ ...pr, branch: "feature/y" }, [head])).toBe(false)
  expect(isCheckedOut(pr, [])).toBe(false)
  expect(isCheckedOut(pr)).toBe(false)
})

test("isCheckedOut checks each repo's own head", () => {
  const other = parseRepo("cli/other")
  const heads = [{ repo, branch: "feature/x" }, { repo: other, branch: "feature/y" }]
  expect(isCheckedOut(pr, heads)).toBe(true)
  expect(isCheckedOut({ ...pr, repo: other, branch: "feature/y" }, heads)).toBe(true)
  expect(isCheckedOut({ ...pr, repo: other }, heads)).toBe(false)
})
