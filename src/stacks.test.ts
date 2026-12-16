import { expect, test } from "bun:test"
import { demoBuckets, type Bucket, type PR } from "./data"
import { parseRepo } from "./repo"
import { missingLayers, stackBuckets, stackUrl, withoutStackedPrs } from "./stacks"

const repo = parseRepo("withgraphite/monologue")
const other = parseRepo("withgraphite/other")
const base = demoBuckets(repo)[0]!.prs[0]!

const layer = (number: number, stack: number, position: number, over: Partial<PR> = {}, layers = [1, 2, 3]): PR => ({
  ...base,
  number,
  author: "someone",
  open: true,
  state: "review",
  updatedAt: "2026-01-01T00:00:00Z",
  stack: { number: stack, position, size: layers.length, layers },
  ...over,
})
const box = (...prs: PR[]): Bucket[] => [{ name: "Approved", prs }]
const numbers = (b: Bucket) => b.prs.map(pr => pr.number)

test("stackBuckets lists layers top first, whatever order they come in", () => {
  const [stack] = stackBuckets(box(layer(1, 9, 1), layer(2, 9, 2), layer(3, 9, 3)), [], "me")
  expect(stack).toMatchObject({ name: "Stack #9", stack: 9 })
  expect(numbers(stack!)).toEqual([3, 2, 1])
})

test("stackBuckets adds layers from outside the buckets, keeps merged ones and drops closed ones", () => {
  const merged = layer(1, 9, 1, { open: false, state: "merged" })
  const closed = layer(3, 9, 3, { open: false, state: "author" })
  const [stack] = stackBuckets(box(layer(2, 9, 2)), [merged, closed], "me")
  expect(numbers(stack!)).toEqual([2, 1])
})

test("stackBuckets skips a stack whose only loaded layers are merged", () => {
  const merged = layer(1, 9, 1, { open: false, state: "merged" })
  expect(stackBuckets(box(merged), [layer(2, 9, 2)], "me")).toEqual([])
})

test("stackBuckets gives no box to PRs outside a native stack", () => {
  expect(stackBuckets(box({ ...base, open: true, stack: undefined }), [], "me")).toEqual([])
})

test("stackBuckets puts your stacks first, then the most recently updated", () => {
  const theirs = layer(10, 1, 1, { updatedAt: "2026-03-01T00:00:00Z" }, [10])
  const older = layer(20, 2, 1, { author: "Me", updatedAt: "2026-01-01T00:00:00Z" }, [20])
  const newer = layer(30, 3, 1, { author: "me", updatedAt: "2026-02-01T00:00:00Z" }, [30])
  expect(stackBuckets(box(theirs, older, newer), [], "me").map(b => b.stack)).toEqual([3, 2, 1])
})

test("stackBuckets names boxes by repo when several are shown, and keeps same-numbered stacks apart", () => {
  const here = layer(1, 9, 1, {}, [1])
  const there = layer(1, 9, 1, { repo: other }, [1])
  expect(stackBuckets(box(here), [], "me").map(b => b.name)).toEqual(["Stack #9"])
  const boxes = stackBuckets(box(here, there), [], "me", true)
  expect(boxes.map(b => b.name).sort()).toEqual(["Stack withgraphite/monologue#9", "Stack withgraphite/other#9"])
  expect(boxes.map(b => b.prs.length)).toEqual([1, 1])
})

test("a stack box accepts fresh layers of its own stack, open or merged", () => {
  const [stack] = stackBuckets(box(layer(1, 9, 1)), [], "me")
  const accepts = stack!.accepts!
  expect(accepts(layer(4, 9, 4))).toBe(true)
  expect(accepts(layer(2, 9, 2, { open: false, state: "merged" }))).toBe(true)
  expect(accepts(layer(1, 9, 1, { repo: other }))).toBe(false)
  expect(accepts(layer(5, 8, 1))).toBe(false)
  expect(accepts(layer(6, 9, 3, { open: false, state: "author" }))).toBe(false)
  expect(accepts({ ...base, stack: undefined })).toBe(false)
})

test("stackUrl links a stack box to its stack's page in the box's repo, and nothing else", () => {
  const [stack] = stackBuckets(box(layer(1, 9, 1)), [], "me")
  expect(stackUrl(stack!)).toBe("https://github.com/withgraphite/monologue/stack/9")
  const ghe = parseRepo("ghe.example.com/acme/app")
  expect(stackUrl(stackBuckets(box(layer(1, 9, 1, { repo: ghe })), [], "me", true)[0]!)).toBe("https://ghe.example.com/acme/app/stack/9")
  expect(stackUrl(box(layer(1, 9, 1))[0]!)).toBeUndefined()
  expect(stackUrl({ name: "Stack #9", stack: 9, prs: [] })).toBeUndefined()
})

test("missingLayers asks only for unloaded layers of stacks with an open layer", () => {
  expect(missingLayers(box(layer(2, 9, 2)))).toEqual([{ repo, numbers: [1, 3] }])
  expect(missingLayers(box(layer(1, 9, 1), layer(2, 9, 2), layer(3, 9, 3)))).toEqual([])
  expect(missingLayers(box(layer(1, 9, 1, { open: false, state: "merged" })))).toEqual([])
  expect(missingLayers(box(layer(2, 9, 2), layer(2, 9, 2, { repo: other })))).toEqual([{ repo, numbers: [1, 3] }, { repo: other, numbers: [1, 3] }])
})

test("withoutStackedPrs drops PRs a stack box lists from Approved, Waiting for reviewers and Drafts only", () => {
  const draft = layer(3, 9, 3, { state: "draft", draft: true })
  const waiting = layer(2, 9, 2)
  const approved = layer(1, 9, 1, { state: "approved" })
  const alone = { ...layer(7, 9, 1, { state: "draft", draft: true }), stack: undefined }
  const soloApproved = { ...layer(8, 9, 1, { state: "approved" }), stack: undefined }
  const elsewhere = layer(3, 9, 3, { state: "draft", draft: true, repo: other })
  const stack: Bucket = { name: "Stack #9", stack: 9, prs: [draft, waiting, approved] }
  const needs: Bucket = { name: "Needs your review", prs: [waiting] }
  const [s, n, a, w, d] = withoutStackedPrs([
    stack,
    needs,
    { name: "Approved", total: 5, prs: [approved, soloApproved] },
    { name: "Waiting for reviewers", prs: [waiting] },
    { name: "Drafts", total: 30, prs: [draft, alone, elsewhere] },
  ])
  expect(s).toBe(stack)
  expect(n).toBe(needs)
  expect(a).toMatchObject({ prs: [soloApproved], inStacks: 1, total: 4 })
  expect(w).toMatchObject({ prs: [], inStacks: 1 })
  expect(d).toMatchObject({ prs: [alone, elsewhere], inStacks: 1, total: 29 })
})

test("withoutStackedPrs keeps stacked PRs in Returned to you", () => {
  const returned: Bucket = { name: "Returned to you", prs: [layer(2, 9, 2, { review: "fail" })] }
  const [, r] = withoutStackedPrs([{ name: "Stack #9", stack: 9, prs: returned.prs }, returned])
  expect(r).toBe(returned)
})

test("withoutStackedPrs keeps a PR whose stack has no box in its bucket until a load adds the box", () => {
  const approved: Bucket = { name: "Approved", prs: [layer(5, 12, 1, { state: "approved" })] }
  const [, before] = withoutStackedPrs([{ name: "Stack #9", stack: 9, prs: [layer(3, 9, 3)] }, approved])
  expect(before).toBe(approved)
  const [, after] = withoutStackedPrs([...stackBuckets([approved], [], "me"), approved])
  expect(after).toMatchObject({ prs: [], inStacks: 1 })
})

test("withoutStackedPrs counts stacked PRs past a paged bucket's page, but not in a fully listed one", () => {
  const isDraft = (pr: PR) => pr.draft
  const top = layer(3, 9, 3, { state: "draft", draft: true }), middle = layer(2, 9, 2, { state: "draft", draft: true })
  const stack: Bucket = { name: "Stack #9", stack: 9, prs: [top, middle, layer(1, 9, 1)] }
  const [, paged] = withoutStackedPrs([stack, { name: "Drafts", total: 30, prs: [top], accepts: isDraft }])
  expect(paged).toMatchObject({ prs: [], inStacks: 2, total: 28 })
  const [, full] = withoutStackedPrs([stack, { name: "Drafts", total: 1, prs: [top], accepts: isDraft }])
  expect(full).toMatchObject({ prs: [], inStacks: 1, total: 0 })
  const approvedLayer = layer(1, 9, 1, { state: "approved" })
  const [, approved] = withoutStackedPrs([{ ...stack, prs: [top, middle, approvedLayer] }, { name: "Approved", total: 10, prs: [], accepts: pr => pr.state === "approved" }])
  expect(approved).toMatchObject({ prs: [], inStacks: 1, total: 9 })
})

test("withoutStackedPrs changes nothing without stack boxes", () => {
  const buckets: Bucket[] = [
    { name: "Approved", prs: [layer(2, 9, 2, { state: "approved" })] },
    { name: "Drafts", prs: [layer(3, 9, 3, { state: "draft", draft: true })] },
  ]
  expect(withoutStackedPrs(buckets)).toBe(buckets)
})
