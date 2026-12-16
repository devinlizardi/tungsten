import { expect, test } from "bun:test"
import { findClones, type CloneProbe } from "./clones"
import type { RepoEntry } from "./config"
import { parseRepo } from "./repo"

const phoenix = parseRepo("nytimes/games-phoenix")
const scoop = parseRepo("nytimes/scoop")
const home = "/home/me"
const file = "/home/me/.config/tungsten/repos"

const probe = (folders: Record<string, string[]>): CloneProbe => ({
  exists: dir => dir in folders,
  remotes: dir => (folders[dir] ?? []).map(r => parseRepo(r)),
})

test("the current folder's clone wins over a configured path", () => {
  const entries: RepoEntry[] = [{ repo: phoenix, path: "/home/me/code/phoenix" }]
  const p = probe({ "/home/me/code/phoenix": ["nytimes/games-phoenix"] })
  const clones = findClones([phoenix], entries, { repo: phoenix, dir: "/home/me/code/phoenix-trivia" }, file, p, home)
  expect(clones.get("github.com/nytimes/games-phoenix")).toEqual({ dir: "/home/me/code/phoenix-trivia" })
})

test("a configured path serves repos the current folder isn't a clone of", () => {
  const entries: RepoEntry[] = [{ repo: phoenix, path: "/home/me/code/phoenix" }, { repo: scoop, path: "/home/me/code/scoop" }]
  const p = probe({ "/home/me/code/phoenix": ["nytimes/games-phoenix"], "/home/me/code/scoop": ["me/fork", "nytimes/scoop"] })
  const there = findClones([phoenix, scoop], entries, { repo: phoenix, dir: "/elsewhere" }, file, p, home)
  expect(there.get("github.com/nytimes/games-phoenix")).toEqual({ dir: "/elsewhere" })
  expect(there.get("github.com/nytimes/scoop")).toEqual({ dir: "/home/me/code/scoop" })
  const nowhere = findClones([phoenix, scoop], entries, undefined, file, p, home)
  expect(nowhere.get("github.com/nytimes/games-phoenix")).toEqual({ dir: "/home/me/code/phoenix" })
  expect(nowhere.get("github.com/nytimes/scoop")).toEqual({ dir: "/home/me/code/scoop" })
})

test("one repo's broken clone path leaves the other repos' clones alone", () => {
  const entries: RepoEntry[] = [{ repo: phoenix, path: "/home/me/code/phoenix" }, { repo: scoop, path: "/home/me/code/scoop" }]
  const clones = findClones([phoenix, scoop], entries, undefined, file, probe({ "/home/me/code/phoenix": ["nytimes/games-phoenix"] }), home)
  expect(clones.get("github.com/nytimes/games-phoenix")).toEqual({ dir: "/home/me/code/phoenix" })
  expect(clones.get("github.com/nytimes/scoop")).toEqual({ error: "~/code/scoop doesn't exist; fix nytimes/scoop's clone path in ~/.config/tungsten/repos" })
})

test("a repo without a usable clone gets an error saying what to fix", () => {
  const entries: RepoEntry[] = [
    { repo: phoenix, path: "/home/me/code/gone" },
    { repo: scoop, path: "/home/me/code/other" },
  ]
  const p = probe({ "/home/me/code/other": ["nytimes/else"] })
  const clones = findClones([phoenix, scoop, parseRepo("nytimes/x")], entries, undefined, file, p, home)
  expect(clones.get("github.com/nytimes/games-phoenix")).toEqual({ error: "~/code/gone doesn't exist; fix nytimes/games-phoenix's clone path in ~/.config/tungsten/repos" })
  expect(clones.get("github.com/nytimes/scoop")).toEqual({ error: "~/code/other isn't a clone of nytimes/scoop" })
  expect(clones.get("github.com/nytimes/x")).toEqual({ error: "run tungsten from a clone of nytimes/x, or add its clone path to ~/.config/tungsten/repos" })
})

test("a repo listed without a path needs the current folder", () => {
  const clones = findClones([scoop], [{ repo: scoop }], undefined, file, probe({}), home)
  expect(clones.get("github.com/nytimes/scoop")).toEqual({ error: "run tungsten from a clone of nytimes/scoop, or add its clone path to ~/.config/tungsten/repos" })
})

test("repos match case-insensitively", () => {
  const entries: RepoEntry[] = [{ repo: parseRepo("NYTimes/Scoop"), path: "/home/me/code/scoop" }]
  const p = probe({ "/home/me/code/scoop": ["NYTIMES/SCOOP"] })
  expect(findClones([scoop], entries, undefined, file, p, home).get("github.com/nytimes/scoop")).toEqual({ dir: "/home/me/code/scoop" })
})
