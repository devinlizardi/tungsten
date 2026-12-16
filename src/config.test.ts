import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { configFile, parseRepoConfig, readRepoConfig, tilde } from "./config"

const repo = (owner: string, name: string, host = "github.com") => ({ host, owner, name })
const home = "/home/me"

test("configFile follows XDG_CONFIG_HOME, else ~/.config", () => {
  expect(configFile({ XDG_CONFIG_HOME: "/xdg" }, home)).toBe("/xdg/tungsten/repos")
  expect(configFile({}, home)).toBe("/home/me/.config/tungsten/repos")
  expect(configFile({ XDG_CONFIG_HOME: "" }, home)).toBe("/home/me/.config/tungsten/repos")
})

test("tilde shortens paths under the home folder only", () => {
  expect(tilde("/home/me/code/app", home)).toBe("~/code/app")
  expect(tilde("/home/me", home)).toBe("~")
  expect(tilde("/home/mentor/app", home)).toBe("/home/mentor/app")
})

test("parseRepoConfig reads repos with optional clone paths", () => {
  const text = [
    "# my repos",
    "",
    "me/app ~/code/app",
    "  me/lib /srv/lib   ",
    "me/spaced ~/my code/spaced",
    "me/bare",
    "ghe.example.com/acme/tool ~",
    "ME/App /elsewhere",
    "# me/commented /nowhere",
  ].join("\n")
  expect(parseRepoConfig(text, "github.com", home)).toEqual([
    { repo: repo("me", "app"), path: "/home/me/code/app" },
    { repo: repo("me", "lib"), path: "/srv/lib" },
    { repo: repo("me", "spaced"), path: "/home/me/my code/spaced" },
    { repo: repo("me", "bare"), path: undefined },
    { repo: repo("acme", "tool", "ghe.example.com"), path: "/home/me" },
  ])
})

test("parseRepoConfig finds no repos in a file of blank lines and comments", () => {
  expect(parseRepoConfig("# none yet\n\n   \n  # me/app ~/app\n", "github.com", home)).toEqual([])
})

test("parseRepoConfig uses the default host for OWNER/REPO lines", () => {
  expect(parseRepoConfig("me/app", "ghe.example.com", home)).toEqual([{ repo: repo("me", "app", "ghe.example.com"), path: undefined }])
})

test("parseRepoConfig reports the line of a bad repo or a relative path", () => {
  expect(() => parseRepoConfig("me/app\n\ngames-phoenix ~/x", "github.com", home)).toThrow(/^line 3: expected the "\[HOST\/\]OWNER\/REPO" format/)
  expect(() => parseRepoConfig("me/app code/app", "github.com", home)).toThrow('line 1: the clone path must be absolute or start with ~/, got "code/app"')
})

test("readRepoConfig returns nothing for a missing file and names the file in errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "tungsten-config-"))
  try {
    expect(readRepoConfig(join(dir, "missing"), "github.com", dir)).toEqual([])
    mkdirSync(join(dir, ".config"))
    const file = join(dir, ".config", "repos")
    writeFileSync(file, "me/app ~/app\n")
    expect(readRepoConfig(file, "github.com", dir)).toEqual([{ repo: repo("me", "app"), path: join(dir, "app") }])
    writeFileSync(file, "me/app\nnope\n")
    expect(() => readRepoConfig(file, "github.com", dir)).toThrow(/^~\/\.config\/repos: line 2: expected the/)
    expect(() => readRepoConfig(dir, "github.com", dir)).toThrow(/EISDIR/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
