import { expect, test } from "bun:test"
import { rgbToHex } from "@opentui/core"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App, type Actions } from "./app"
import { DEMO_HEAD, DEMO_LOGIN, demoBuckets, demoLayers, type Bucket, type PR } from "./data"
import type { Watch, Watcher } from "./inbox"
import { runningCi } from "./poll"
import { parseRepo } from "./repo"
import { stackBuckets } from "./stacks"

const press = async (s: Awaited<ReturnType<typeof testRender>>, fn: () => unknown = () => {}) => {
  await act(async () => { await fn(); await new Promise(r => setTimeout(r, 10)) })
  await s.renderOnce()
}

const fg = (s: Awaited<ReturnType<typeof testRender>>, text: string) => {
  const span = s.captureSpans().lines.flatMap(l => l.spans).find(sp => sp.text.includes(text))
  return span && rgbToHex(span.fg)
}

// A lone ESC is only reported once the input parser gives up waiting for a longer sequence.
const escape = async (s: Awaited<ReturnType<typeof testRender>>) => {
  await press(s, () => s.mockInput.pressEscape())
  await press(s)
}

const repo = parseRepo("withgraphite/monologue")
const noActions: Actions = { checkout: async () => "", worktree: async () => "", rerunFailed: async () => "" }

test("arrows move, t collapses the current bucket, cursor lands on its header", async () => {
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={noActions} />, { width: 110, height: 20 })
  try {
    await press(s) // let the load resolve
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressArrow("down"))
    expect(s.captureCharFrame()).toMatch(/▌ • ◷  refactor/)
    await press(s, () => s.mockInput.pressKey("t"))
    let frame = s.captureCharFrame()
    expect(frame).toContain("▸ Needs your review")
    expect(frame).not.toContain("refactor")
    await press(s, () => s.mockInput.pressArrow("down"))   // header -> "Returned to you"
    await press(s, () => s.mockInput.pressArrow("down"))   // -> "Approved" header
    await press(s, () => s.mockInput.pressArrow("down"))   // -> first approved PR
    expect(s.captureCharFrame()).toMatch(/▌ • ✓  \[Snyk\]/)
    // scroll: walk to the bottom of a short viewport
    for (let i = 0; i < 12; i++) await press(s, () => s.mockInput.pressArrow("down"))
    frame = s.captureCharFrame()
    console.log(frame)
    expect(frame).toMatch(/▌ • ◆  fix: throw/)
    expect(frame.trimEnd().split("\n").at(-2)).toMatch(/^╰/) // last bucket fully visible
    expect(frame.split("\n")[0]).toMatch(/^ Inbox/) // a box scrolled half out of view doesn't draw over the header
  } finally { s.renderer.destroy() }
})

test("r refreshes: loading state, cursor follows its PR, a failed refresh keeps the last data", async () => {
  const withoutFirstPr = (): Bucket[] => {
    const b = demoBuckets(repo)
    b[0]!.prs.shift()
    return b
  }
  let release!: (b: Bucket[]) => void
  const loads: (() => Promise<Bucket[]>)[] = [
    () => new Promise(r => (release = r)),
    async () => withoutFirstPr(),
    async () => { throw new Error("HTTP 401: Bad credentials") },
  ]
  let calls = 0
  const load = () => loads[calls++]!()

  const s = await testRender(<App repos={[repo]} load={load} actions={noActions} />, { width: 110, height: 20 })
  try {
    await press(s)
    expect(s.captureCharFrame()).toContain("Loading pull requests…")
    await press(s, () => release(demoBuckets(repo)))
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressArrow("down"))
    expect(s.captureCharFrame()).toMatch(/▌ • ◷  refactor/)

    await press(s, () => s.mockInput.pressKey("r"))
    let frame = s.captureCharFrame()
    expect(frame).not.toContain("only find upstack")
    expect(frame).toMatch(/▌ • ◷  refactor/) // same PR, now the first row

    await press(s, () => s.mockInput.pressKey("r"))
    frame = s.captureCharFrame()
    expect(frame).toContain("✗ HTTP 401: Bad credentials")
    expect(frame).toMatch(/▌ • ◷  refactor/)
    expect(calls).toBe(3)
  } finally { s.renderer.destroy() }
})

test("a PR listed in two buckets selects and moves from the copy the cursor is on", async () => {
  const dup = demoBuckets(repo)[0]!.prs[0]!
  const buckets: Bucket[] = [
    { name: "Needs your review", prs: [dup] },
    { name: "Open", prs: [dup, { ...dup, number: 999, title: "second open pull request" }] },
  ]
  const s = await testRender(<App repos={[repo]} load={async () => buckets} actions={noActions} />, { width: 110, height: 20 })
  try {
    await press(s)
    // header -> the copy in "Needs your review" -> "Open" header -> the copy in "Open"
    for (let i = 0; i < 3; i++) await press(s, () => s.mockInput.pressArrow("down"))
    const lines = s.captureCharFrame().split("\n")
    const openHeader = lines.findIndex(l => l.includes("▾ Open"))
    expect(lines[openHeader + 1]).toContain("▌") // the copy under Open, not the one above
    expect(lines.slice(0, openHeader).join("\n")).not.toContain("▌")

    await press(s, () => s.mockInput.pressArrow("down"))
    expect(s.captureCharFrame()).toMatch(/▌ • ◷  second open pull request/)
  } finally { s.renderer.destroy() }
})

test("footer lists h/l, then / c w f between enter and r", async () => {
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={noActions} />, { width: 130, height: 20 })
  try {
    await press(s)
    expect(s.captureCharFrame().trimEnd().split("\n").at(-1)).toMatch(/↑↓ move {3}h\/l section {3}t toggle {3}enter open {3}\/ search {3}c checkout {3}w worktree {3}f rerun failed {3}r refresh {3}q quit/)
  } finally { s.renderer.destroy() }
})

test("/ types a search that only loads on enter; esc clears it", async () => {
  const searches: (string | undefined)[] = []
  const load = async (search?: string) => {
    searches.push(search)
    return search ? [{ name: "Open", prs: demoBuckets(repo)[0]!.prs.slice(1, 2) }] : demoBuckets(repo)
  }
  const s = await testRender(<App repos={[repo]} load={load} actions={noActions} />, { width: 140, height: 20 })
  try {
    await press(s)
    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.typeText("refactor rtq"))
    await press(s, () => s.mockInput.pressBackspace())
    let frame = s.captureCharFrame()
    expect(frame).toContain("/ refactor rt█")
    expect(frame).toContain("only find upstack") // nothing filtered while typing
    expect(searches).toEqual([undefined]) // and r, t, q were text, not keys

    await press(s, () => s.mockInput.pressEnter())
    frame = s.captureCharFrame()
    expect(searches).toEqual([undefined, "refactor rt"])
    expect(frame).toMatch(/Inbox {2}\/ refactor rt/)
    expect(frame).not.toContain("only find upstack")
    expect(frame).toContain("refactor: add logic")
    // The footer is back, with a way out in place of "/ search".
    expect(frame.trimEnd().split("\n").at(-1)).toMatch(/^ esc clear search {3}↑↓ move .* enter open {3}c checkout .* q quit/)

    await press(s, () => s.mockInput.pressKey("r")) // refresh keeps the search
    expect(searches.at(-1)).toBe("refactor rt")

    await press(s, () => s.mockInput.pressEscape())
    await press(s)
    expect(searches).toEqual([undefined, "refactor rt", "refactor rt"]) // cleared without a fetch
    frame = s.captureCharFrame()
    expect(frame).toContain("only find upstack")
    expect(frame.trimEnd().split("\n").at(-1)).toMatch(/^ ↑↓ move .* enter open {3}\/ search {3}c checkout/)

    // esc in the prompt also clears an applied search
    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.typeText("@someone"))
    await press(s, () => s.mockInput.pressEnter())
    expect(searches.at(-1)).toBe("@someone")
    await press(s, () => s.mockInput.pressKey("/"))
    expect(s.captureCharFrame()).toContain("/ @someone█") // reopens with the current search
    await press(s, () => s.mockInput.pressEscape())
    await press(s)
    expect(searches.at(-1)).toBe("@someone")
    expect(s.captureCharFrame()).toContain("only find upstack")
  } finally { s.renderer.destroy() }
})

// A load per call that the test resolves by hand, recording what each was for.
function manualLoads() {
  const calls: { search?: string; resolve: (b: Bucket[]) => void }[] = []
  const load = (search?: string) => new Promise<Bucket[]>(resolve => calls.push({ search, resolve }))
  return { load, calls }
}
const titled = (title: string): Bucket[] => {
  const b = demoBuckets(repo)
  b[0]!.prs[0] = { ...b[0]!.prs[0]!, title }
  return b
}
const results = (title: string): Bucket[] => [{ name: "Search results", prs: [{ ...demoBuckets(repo)[0]!.prs[1]!, title }] }]

test("clearing a search shows the last unsearched data at once, from the top; r refetches it", async () => {
  const { load, calls } = manualLoads()
  const s = await testRender(<App repos={[repo]} load={load} actions={noActions} />, { width: 110, height: 20 })
  const search = async (q: string) => {
    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.typeText(q))
    await press(s, () => s.mockInput.pressEnter())
  }
  try {
    await press(s, () => calls[0]!.resolve(titled("first unsearched load")))
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressArrow("down"))
    expect(s.captureCharFrame()).toMatch(/▌ • ◷  refactor/)

    await search("docs")
    await press(s, () => calls[1]!.resolve(results("docs result")))
    expect(s.captureCharFrame()).toContain("docs result")

    await escape(s)
    let frame = s.captureCharFrame()
    expect(calls.length).toBe(2)
    expect(frame).toContain("first unsearched load")
    expect(frame).not.toContain("loading…")
    expect(frame).not.toContain("▌") // back at the top, on the first header

    // A search still loading when it's cleared can't land afterwards.
    await search("slow")
    await escape(s)
    await press(s, () => calls[2]!.resolve(results("late search result")))
    frame = s.captureCharFrame()
    expect(frame).toContain("first unsearched load")
    expect(frame).not.toContain("late search result")

    await press(s, () => s.mockInput.pressKey("r"))
    expect(calls.map(c => c.search)).toEqual([undefined, "docs", "slow", undefined])
    await press(s, () => calls[3]!.resolve(titled("refreshed unsearched load")))
    expect(s.captureCharFrame()).toContain("refreshed unsearched load")
  } finally { s.renderer.destroy() }
})

test("an unsearched load still running when a search starts is dropped, so clearing fetches", async () => {
  const { load, calls } = manualLoads()
  const s = await testRender(<App repos={[repo]} load={load} actions={noActions} />, { width: 110, height: 20 })
  try {
    await press(s)
    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.typeText("docs"))
    await press(s, () => s.mockInput.pressEnter())
    await press(s, () => calls[0]!.resolve(titled("dropped unsearched load")))
    await press(s, () => calls[1]!.resolve(results("docs result")))
    expect(s.captureCharFrame()).not.toContain("dropped unsearched load")

    await escape(s)
    expect(calls.map(c => c.search)).toEqual([undefined, "docs", undefined])
    await press(s, () => calls[2]!.resolve(titled("fresh unsearched load")))
    expect(s.captureCharFrame()).toContain("fresh unsearched load")
  } finally { s.renderer.destroy() }
})

test("collapsed buckets are tracked by name across searches", async () => {
  const load = async (search?: string) => (search ? results("docs result") : demoBuckets(repo))
  const s = await testRender(<App repos={[repo]} load={load} actions={noActions} />, { width: 110, height: 30 })
  try {
    await press(s)
    for (let i = 0; i < 5; i++) await press(s, () => s.mockInput.pressArrow("down")) // "Approved" header
    await press(s, () => s.mockInput.pressKey("t"))
    expect(s.captureCharFrame()).toContain("▸ Approved")

    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.typeText("docs"))
    await press(s, () => s.mockInput.pressEnter())
    await press(s, () => s.mockInput.pressKey("t")) // collapse "Search results", the first bucket
    expect(s.captureCharFrame()).toContain("▸ Search results")

    await escape(s)
    const frame = s.captureCharFrame()
    expect(frame).toContain("▾ Needs your review") // not collapsed by position
    expect(frame).toContain("▸ Approved")
  } finally { s.renderer.destroy() }
})

test("c and w act on the PR under the cursor and show the outcome", async () => {
  const calls: string[] = []
  let finish!: () => void
  const actions: Actions = {
    checkout: async pr => {
      calls.push(`checkout #${pr.number}`)
      await new Promise<void>(r => (finish = r))
      return `Checked out PR #${pr.number}`
    },
    worktree: async pr => { calls.push(`worktree #${pr.number}`); throw new Error("w needs gh 2.98 or newer") },
    rerunFailed: async () => "",
  }
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={actions} />, { width: 110, height: 20 })
  try {
    await press(s)
    await press(s, () => s.mockInput.pressKey("c")) // on a bucket header: nothing to check out
    expect(calls).toEqual([])

    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("c"))
    expect(s.captureCharFrame()).toContain("Checking out PR #21325…") // the app stays up meanwhile
    await press(s, () => s.mockInput.pressKey("c")) // ignored while busy
    expect(calls).toEqual(["checkout #21325"])
    await press(s, () => finish())
    expect(s.captureCharFrame()).toContain("✓ Checked out PR #21325")

    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("w"))
    await press(s)
    expect(calls).toEqual(["checkout #21325", "worktree #21324"])
    expect(s.captureCharFrame()).toContain("✗ w needs gh 2.98 or newer")
  } finally { s.renderer.destroy() }
})

test("f reruns the PR under the cursor, marks its CI running, and says when there is nothing to do", async () => {
  const calls: string[] = []
  let finish!: () => void
  const actions: Actions = {
    ...noActions,
    rerunFailed: async pr => {
      calls.push(`#${pr.number}`)
      if (pr.number !== 21325) return { info: `Nothing failed on PR #${pr.number}` }
      await new Promise<void>(r => (finish = r))
      return `Rerunning failed jobs in 1 run of PR #${pr.number}`
    },
  }
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={actions} />, { width: 110, height: 20 })
  const line = (n: number) => s.captureCharFrame().split("\n").find(l => l.includes("│") && l.includes(`#${n}`))!
  try {
    await press(s)
    const before = s.captureCharFrame()
    await press(s, () => s.mockInput.pressKey("f")) // on a bucket header: nothing to rerun
    expect(calls).toEqual([])
    expect(s.captureCharFrame()).toBe(before)

    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("f"))
    expect(s.captureCharFrame()).toContain("Looking for failed CI runs on PR #21325…")
    await press(s, () => s.mockInput.pressKey("f")) // ignored while busy
    expect(calls).toEqual(["#21325"])
    await press(s, () => s.mockInput.pressArrow("down"))
    expect(line(21324)).toContain("▌")
    await press(s, () => finish())
    expect(s.captureCharFrame()).toContain("✓ Rerunning failed jobs in 1 run of PR #21325")
    expect(fg(s, "✓ Rerunning")).toBe("#5fb865")
    expect(line(21325)).toContain("●")
    expect(line(21325)).not.toContain("✗")
    expect(line(21324)).not.toContain("●")

    await press(s, () => s.mockInput.pressKey("f"))
    await press(s)
    const frame = s.captureCharFrame()
    expect(frame).toContain("Nothing failed on PR #21324")
    expect(frame).not.toContain("✓ Nothing")
    expect(frame).not.toContain("✗ Nothing")
    expect(fg(s, "Nothing failed on PR #21324")).toBe("#9a9ba2")
  } finally { s.renderer.destroy() }
})

test("f is text in the search prompt", async () => {
  const calls: string[] = []
  const actions: Actions = { ...noActions, rerunFailed: async pr => { calls.push(`#${pr.number}`); return "" } }
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={actions} />, { width: 110, height: 20 })
  try {
    await press(s)
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.pressKey("f"))
    expect(s.captureCharFrame()).toContain("/ f")
    expect(calls).toEqual([])
  } finally { s.renderer.destroy() }
})

test("a failed rerun leaves the CI mark alone", async () => {
  const actions: Actions = { ...noActions, rerunFailed: async () => { throw new Error("HTTP 403") } }
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={actions} />, { width: 110, height: 20 })
  try {
    await press(s)
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("f"))
    await press(s)
    const frame = s.captureCharFrame()
    expect(frame).toContain("✗ HTTP 403")
    expect(fg(s, "✗ HTTP 403")).toBe("#e5534b")
    expect(frame.split("\n").find(l => l.includes("│") && l.includes("#21325"))).toContain("✗")
  } finally { s.renderer.destroy() }
})

test("f marks every row of the PR running, and the watcher then follows its CI", async () => {
  const b = demoBuckets(repo)
  let on!: Watcher, onScreen!: () => PR[]
  const watch: Watch = (w, shown) => { on = w; onScreen = shown; return () => {} }
  const actions: Actions = { ...noActions, rerunFailed: async pr => `Rerunning failed jobs in 1 run of PR #${pr.number}` }
  const s = await testRender(<App repos={[repo]} load={async () => [...stackBuckets(b, demoLayers(repo), DEMO_LOGIN), ...b]} watch={watch} actions={actions} />, { width: 120, height: 40 })
  const rows = () => s.captureCharFrame().split("\n").filter(l => l.includes("set the location"))
  try {
    await press(s)
    expect(rows()).toHaveLength(2)
    for (let i = 0; i < 30 && !rows().some(l => l.includes("▌")); i++) await press(s, () => s.mockInput.pressArrow("down"))
    expect(runningCi(onScreen()).map(pr => pr.number)).not.toContain(21100)
    await press(s, () => s.mockInput.pressKey("f"))
    await press(s)
    expect(rows().every(l => l.includes("●"))).toBe(true)
    expect(runningCi(onScreen()).map(pr => pr.number)).toContain(21100)

    const fresh = onScreen().find(pr => pr.number === 21100)!
    await press(s, () => on.prs([{ ...fresh, ci: "pass" }]))
    expect(rows().every(l => l.includes("✓") && !l.includes("●"))).toBe(true)
    expect(runningCi(onScreen()).map(pr => pr.number)).not.toContain(21100)
  } finally { s.renderer.destroy() }
})

test("f in a multi-repo view marks only the PR of the repo it was pressed in", async () => {
  const repos = ["acme/app", "acme/app-ios"].map(r => parseRepo(r))
  const [a, b] = demoBuckets(...repos)[0]!.prs
  const buckets: Bucket[] = [{ name: "Open", prs: [{ ...a!, number: 7, ci: "fail" }, { ...b!, number: 7, ci: "fail" }] }]
  const calls: string[] = []
  const actions: Actions = { ...noActions, rerunFailed: async pr => { calls.push(`${pr.repo.name}#${pr.number}`); return "Rerunning failed jobs in 1 run of PR #7" } }
  const s = await testRender(<App repos={repos} load={async () => buckets} actions={actions} />, { width: 140, height: 20 })
  const row = (tag: string) => s.captureCharFrame().split("\n").find(l => l.includes(` ${tag}`))!
  try {
    await press(s)
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("f"))
    await press(s)
    expect(calls).toEqual(["app-ios#7"])
    expect(row("app-ios#7")).toContain("●")
    expect(row("app#7")).toContain("✗")
    expect(row("app#7")).not.toContain("●")
  } finally { s.renderer.destroy() }
})

test("several repos: rows name their repo, and PRs sharing a number are told apart", async () => {
  const repos = ["acme/app", "acme/app-ios"].map(r => parseRepo(r))
  const [a, b] = demoBuckets(...repos)[0]!.prs
  const buckets: Bucket[] = [{ name: "Open", prs: [{ ...a!, number: 7 }, { ...b!, number: 7, title: "same number, other repo" }] }]
  const s = await testRender(<App repos={repos} load={async () => buckets} actions={noActions} />, { width: 140, height: 20 })
  try {
    await press(s)
    let frame = s.captureCharFrame()
    expect(frame).toContain("acme/app, acme/app-ios")
    expect(frame).toContain("aryamannaik app#7")
    expect(frame).toContain("aryamannaik app-ios#7")

    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressArrow("down"))
    frame = s.captureCharFrame()
    expect(frame).toMatch(/▌ • ◷  same number, other repo/)
    expect(frame.match(/▌/g)).toHaveLength(1)
  } finally { s.renderer.destroy() }
})

test("page down and page up jump between bucket headers", async () => {
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={noActions} />, { width: 110, height: 40 })
  const pageDown = () => press(s, () => s.mockInput.pressKey("\x1b[6~"))
  const pageUp = () => press(s, () => s.mockInput.pressKey("\x1b[5~"))
  try {
    await press(s)
    for (let i = 0; i < 4; i++) await pageDown() // -> "Drafts" header
    await press(s, () => s.mockInput.pressArrow("down")) // into the Drafts bucket
    await pageDown() // -> "Open" header
    await press(s, () => s.mockInput.pressKey("t")) // collapses whichever bucket the cursor is in
    expect(s.captureCharFrame()).toContain("▸ Open")
    await press(s, () => s.mockInput.pressKey("t"))
    await pageUp() // -> "Drafts" header
    await press(s, () => s.mockInput.pressKey("t"))
    expect(s.captureCharFrame()).toContain("▸ Drafts")
  } finally { s.renderer.destroy() }
})

test("h and l jump between section headers, land on collapsed and empty ones, and stop at the ends", async () => {
  const s = await testRender(<App repos={[repo]} load={async () => demoBuckets(repo)} actions={noActions} />, { width: 110, height: 40 })
  const key = (k: string) => press(s, () => s.mockInput.pressKey(k))
  try {
    await press(s)
    await key("l")
    await key("l")
    await key("t")
    expect(s.captureCharFrame()).toContain("▸ Approved")
    await key("h")
    await key("h")
    await key("l")
    await key("l")
    await key("t")
    expect(s.captureCharFrame()).toContain("▾ Approved")

    await key("j")
    expect(s.captureCharFrame()).toMatch(/▌ • ✓  \[Snyk\]/)
    await key("h")
    expect(s.captureCharFrame()).not.toContain("▌")
    await key("h")
    await key("t")
    expect(s.captureCharFrame()).toContain("▸ Needs your review")
    await key("h")
    await key("t")
    expect(s.captureCharFrame()).toContain("▾ Needs your review")

    await key("j")
    expect(s.captureCharFrame()).toMatch(/▌ • ◷  fix: only find upstack/)
    await key("h")
    await key("\x1b[5~")
    expect(s.captureCharFrame()).toMatch(/▌ • ◷  fix: only find upstack/)

    for (let i = 0; i < 6; i++) await key("l")
    await key("j")
    expect(s.captureCharFrame()).toMatch(/▌ • ◆  fix: throw/)
    await key("l")
    await key("\x1b[6~")
    expect(s.captureCharFrame()).toMatch(/▌ • ◆  fix: throw/)

    await press(s, () => s.mockInput.pressArrow("right"))
    expect(s.captureCharFrame()).toMatch(/▌ • ◆  fix: throw/)
  } finally { s.renderer.destroy() }
})

test("h and l are typed in the search prompt, then move between the results' sections", async () => {
  const b = demoBuckets(repo)
  const searches: (string | undefined)[] = []
  const load = async (search?: string) => {
    searches.push(search)
    return search ? [{ name: "Drafts", prs: [b[4]!.prs[0]!] }, { name: "Open", prs: [b[5]!.prs[0]!] }] : b
  }
  const s = await testRender(<App repos={[repo]} load={load} actions={noActions} />, { width: 110, height: 40 })
  try {
    await press(s)
    await press(s, () => s.mockInput.pressKey("/"))
    await press(s, () => s.mockInput.typeText("hl"))
    expect(s.captureCharFrame()).toContain("/ hl█")
    expect(searches).toEqual([undefined])
    await press(s, () => s.mockInput.pressEnter())
    expect(searches).toEqual([undefined, "hl"])
    await press(s, () => s.mockInput.pressKey("l"))
    await press(s, () => s.mockInput.pressKey("t"))
    expect(s.captureCharFrame()).toContain("▸ Open")
  } finally { s.renderer.destroy() }
})

test("stack boxes list layers in order above the buckets and take the usual keys", async () => {
  const b = demoBuckets(repo)
  const calls: number[] = []
  const actions: Actions = { checkout: async pr => { calls.push(pr.number); return "" }, worktree: async () => "", rerunFailed: async () => "" }
  const s = await testRender(<App repos={[repo]} load={async () => [...stackBuckets(b, demoLayers(repo), DEMO_LOGIN), ...b]} actions={actions} />, { width: 120, height: 40 })
  try {
    await press(s)
    let frame = s.captureCharFrame()
    const at = (text: string) => frame.indexOf(text)
    expect(at("Stack #20700")).toBeGreaterThan(-1)
    expect(at("Stack #20700")).toBeLessThan(at("Stack #21101"))
    expect(at("Stack #21101")).toBeLessThan(at("Needs your review"))
    expect(at("3/3 experiment")).toBeGreaterThan(at("Stack #20700"))
    expect(at("3/3 experiment")).toBeLessThan(at("2/3 fix(auth)"))
    expect(at("2/3 fix(auth)")).toBeLessThan(at("1/3 refactor(auth)"))
    expect(at("1/3 refactor(auth)")).toBeLessThan(at("Stack #21101"))
    expect(frame.match(/fix\(auth\): fix edge case/g)).toHaveLength(1)
    expect(frame.match(/2\/3 fix\(auth\)/g)).toHaveLength(1)
    expect(frame).toContain("Approved 1, 1 in stacks")
    expect(frame).toContain("Drafts 1, 1 in stacks")
    expect(frame.match(/experiment\(pr_perf\)/g)).toHaveLength(1)

    await press(s, () => s.mockInput.pressKey("\x1b[6~"))
    await press(s, () => s.mockInput.pressKey("t"))
    frame = s.captureCharFrame()
    expect(frame).toContain("▸ Stack #21101")
    expect(frame).not.toContain("extract the upstack blame modal")
    await press(s, () => s.mockInput.pressKey("t"))
    expect(s.captureCharFrame()).toContain("extract the upstack blame modal")

    await press(s, () => s.mockInput.pressKey("\x1b[5~"))
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("c"))
    expect(calls).toEqual([20673])
  } finally { s.renderer.destroy() }
})

test("enter opens a stack's page from its header and a PR from its row, and toggles other headers", async () => {
  const b = demoBuckets(repo)
  const opened: string[] = []
  const s = await testRender(<App repos={[repo]} load={async () => [...stackBuckets(b, demoLayers(repo), DEMO_LOGIN), ...b]} actions={noActions} openUrl={url => opened.push(url)} />, { width: 120, height: 40 })
  try {
    await press(s)
    const stack = (n: number) => `https://github.com/withgraphite/monologue/stack/${n}`
    await press(s, () => s.mockInput.pressEnter())
    expect(opened).toEqual([stack(20700)])
    expect(s.captureCharFrame()).toContain("▾ Stack #20700")

    await press(s, () => s.mockInput.pressKey("t"))
    await press(s, () => s.mockInput.pressEnter())
    expect(opened).toEqual([stack(20700), stack(20700)])
    expect(s.captureCharFrame()).toContain("▸ Stack #20700")
    await press(s, () => s.mockInput.pressKey("t"))

    await press(s, () => s.mockInput.pressKey("j"))
    await press(s, () => s.mockInput.pressEnter())
    expect(opened[2]).toBe("https://github.com/withgraphite/monologue/pull/19965")

    await press(s, () => s.mockInput.pressKey("l"))
    await press(s, () => s.mockInput.pressEnter())
    expect(opened[3]).toBe(stack(21101))

    await press(s, () => s.mockInput.pressKey("l"))
    await press(s, () => s.mockInput.pressEnter())
    expect(s.captureCharFrame()).toContain("▸ Needs your review")
    expect(opened).toHaveLength(4)
  } finally { s.renderer.destroy() }
})

test("the checked-out PR is marked in its stack box and in buckets that list it, and is re-read only after c and on r", async () => {
  const b = demoBuckets(repo)
  let branch = DEMO_HEAD, reads = 0
  const actions: Actions = { checkout: async () => { branch = "ZiyaoWei/pr-21103"; return "" }, worktree: async () => "", rerunFailed: async () => "" }
  const readHeads = async () => { reads++; return [{ repo, branch }] }
  let on!: Watcher
  const watch: Watch = w => { on = w; return () => {} }
  const s = await testRender(<App repos={[repo]} load={async () => [...stackBuckets(b, demoLayers(repo), DEMO_LOGIN), ...b]} watch={watch} actions={actions} readHeads={readHeads} />, { width: 120, height: 40 })
  const line = (text: string) => s.captureCharFrame().split("\n").find(l => l.includes(text))
  const markedFix = () => [...s.captureCharFrame().matchAll(/➜ ✓  (2\/3 )?fix\(auth\)/g)].map(m => m.index)
  try {
    await press(s)
    const frame = s.captureCharFrame()
    const marked = markedFix()
    expect(marked).toHaveLength(1)
    expect(marked[0]).toBeGreaterThan(frame.indexOf("Stack #20700"))
    expect(marked[0]).toBeLessThan(frame.indexOf("Stack #21101"))
    expect(frame.slice(frame.indexOf("Approved"))).not.toContain("➜")

    await press(s, () => s.mockInput.pressKey("t"))
    expect(line("▸ Stack #20700")).toContain("▸ Stack #20700 3 ➜")
    expect(markedFix()).toHaveLength(0)
    expect(line("Approved")).toContain("Approved 1, 1 in stacks")
    await press(s, () => s.mockInput.pressKey("t"))
    expect(line("▾ Stack #20700")).not.toContain("➜")
    expect(markedFix()).toHaveLength(1)

    await press(s, () => s.mockInput.pressArrow("down"))
    await press(s, () => s.mockInput.pressKey("c"))
    expect(s.captureCharFrame().match(/➜/g)).toHaveLength(1)
    expect(line("➜")).toContain("3/3 feat: open the upstack blame modal")

    branch = DEMO_HEAD
    await press(s, () => on.prs([b[0]!.prs[0]!]))
    await press(s, () => on.refetch())
    expect(line("➜")).toContain("3/3 feat: open the upstack blame modal")
    expect(reads).toBe(2)
    await press(s, () => s.mockInput.pressKey("r"))
    expect(reads).toBe(3)
    expect(markedFix()).toHaveLength(1)

    branch = "ZiyaoWei/pr-21100"
    await press(s, () => s.mockInput.pressKey("r"))
    expect(reads).toBe(4)
    const frame2 = s.captureCharFrame()
    const markedRows = frame2.split("\n").filter(l => l.includes("➜"))
    expect(markedRows).toHaveLength(2)
    expect(markedRows.every(l => l.includes("set the location"))).toBe(true)
    expect(frame2.indexOf("➜")).toBeGreaterThan(frame2.indexOf("Stack #21101"))
    expect(frame2.lastIndexOf("➜")).toBeGreaterThan(frame2.indexOf("Needs your review"))
  } finally { s.renderer.destroy() }
})

test("no marker without a checkout", async () => {
  const b = demoBuckets(repo)
  const load = async () => [...stackBuckets(b, demoLayers(repo), DEMO_LOGIN), ...b]
  for (const readHeads of [async () => [], undefined]) {
    const s = await testRender(<App repos={[repo]} load={load} actions={noActions} readHeads={readHeads} />, { width: 120, height: 40 })
    try {
      await press(s)
      expect(s.captureCharFrame()).not.toContain("➜")
    } finally { s.renderer.destroy() }
  }
})

test("a stacked PR moves between the in-stacks counts of Drafts, Waiting for reviewers and Approved, never as a row", async () => {
  let on!: Watcher
  const watch: Watch = w => { on = w; return () => {} }
  const mine = (pr: PR) => pr.open && pr.author === DEMO_LOGIN
  const rules: Record<string, (pr: PR) => boolean> = {
    "Approved": pr => mine(pr) && pr.review === "pass",
    "Waiting for reviewers": pr => mine(pr) && !pr.draft && pr.review === "pending",
    "Drafts": pr => mine(pr) && pr.draft,
  }
  const b = demoBuckets(repo).map(bucket => ({ ...bucket, accepts: rules[bucket.name] }))
  const s = await testRender(<App repos={[repo]} load={async () => [...stackBuckets(b, demoLayers(repo), DEMO_LOGIN), ...b]} watch={watch} actions={noActions} />, { width: 120, height: 40 })
  const line = (text: string) => s.captureCharFrame().split("\n").find(l => l.includes(text))
  const rows = () => s.captureCharFrame().match(/experiment\(pr_perf\)/g)
  try {
    await press(s)
    const draft = b.find(x => x.name === "Drafts")!.prs.find(pr => pr.number === 19965)!
    const ready = { ...draft, draft: false, state: "review" as const, review: "pending" as const }
    await press(s, () => on.prs([ready]))
    expect(line("Waiting for reviewers")).toContain("Waiting for reviewers - 1 in stacks")
    expect(line("Drafts")).not.toContain("in stacks")
    expect(rows()).toHaveLength(1)

    await press(s, () => on.prs([{ ...ready, state: "approved", review: "pass" }]))
    expect(line("Waiting for reviewers")).toContain("Waiting for reviewers - No pull requests")
    expect(line("Approved")).toContain("Approved 1, 2 in stacks")
    expect(rows()).toHaveLength(1)
  } finally { s.renderer.destroy() }
})

test("watched changes move PRs at once, survive a lagging reload, and a merge shows under Approved for a while", async () => {
  let on!: Watcher
  const watch: Watch = w => { on = w; return () => {} }
  // Rules like toBuckets() gives its buckets, for the demo's author.
  const mine = (pr: PR) => pr.open && pr.author === "gregoryfoster"
  const rules: Record<string, (pr: PR) => boolean> = {
    "Approved": pr => mine(pr) && pr.review === "pass",
    "Waiting for reviewers": pr => mine(pr) && pr.review === "pending",
    "Open": pr => pr.open,
  }
  const withRules = (b: Bucket[]) => b.map(bucket => ({ ...bucket, accepts: rules[bucket.name] }))
  const demo = withRules(demoBuckets(repo))
  const [merging, dismissed] = demo[2]!.prs as [PR, PR]
  const fresh = { ...dismissed, review: "pending" as const, state: "review" as const }
  // The search index hasn't caught up: still under Approved, but with the fresh data.
  let loaded = demo
  const s = await testRender(<App repos={[repo]} load={async () => loaded} watch={watch} actions={noActions} justMergedMs={300} />, { width: 110, height: 40 })
  const order = () => {
    const frame = s.captureCharFrame()
    return ["Approved", "Just merged", "Waiting for reviewers", "fix(auth)", "Drafts"].map(t => frame.indexOf(t))
  }
  try {
    await press(s)
    await press(s, () => on.prs([fresh]))
    let [approved, , waiting, row, drafts] = order()
    expect(approved).toBeLessThan(waiting!)
    expect(waiting).toBeLessThan(row!)
    expect(row).toBeLessThan(drafts!)
    expect(s.captureCharFrame()).toContain("▾ Waiting for reviewers 1")

    loaded = withRules(demoBuckets(repo)).map(b => ({ ...b, prs: b.prs.map(pr => (pr.number === fresh.number ? fresh : pr)) }))
    await press(s, () => s.mockInput.pressKey("r"))
    ;[approved, , waiting, row] = order()
    expect(row).toBeGreaterThan(waiting!)

    await press(s, () => on.prs([{ ...merging, state: "merged", review: "merged", open: false }]))
    {
      const [approvedAt, justMerged, waitingAt] = order()
      expect(approvedAt).toBeLessThan(justMerged!)
      expect(justMerged).toBeLessThan(waitingAt!)
      const lines = s.captureCharFrame().split("\n")
      const header = lines.findIndex(l => l.includes("Approved - No pull requests")) // it left Approved
      expect(lines[header + 3]).toContain("▾ Just merged 1") // the next box down
    }
    await press(s, () => new Promise(r => setTimeout(r, 400)))
    expect(s.captureCharFrame()).not.toContain("Just merged")

    await press(s, () => on.error("HTTP 502"))
    expect(s.captureCharFrame()).toContain("✗ live updates paused: HTTP 502")
    await press(s, () => on.error(undefined))
    expect(s.captureCharFrame()).not.toContain("live updates paused")
  } finally { s.renderer.destroy() }
})
