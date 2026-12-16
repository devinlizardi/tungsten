# tungsten

A terminal inbox for a GitHub repo's pull requests.

<img width="2502" height="1350" alt="image" src="https://github.com/user-attachments/assets/00dfb440-843e-4c74-ab2b-80184984e309" />

Lists a repo's PRs by bucket and by stack, and allow you to open the PR in your browser

<img width="1222" height="720" alt="tungsten-demo" src="https://github.com/user-attachments/assets/81b35e8e-8eca-4ef0-bd14-66a9ba8c1505" />

## Requirements

- [Bun](https://bun.sh)
- [GitHub CLI](https://cli.github.com), logged in (`gh auth login`); 2.98 or newer for `w`

## Install

```bash
npm i -g @oscbacon/tungsten
```

Or from the source:

```bash
git clone git@github.com:OscBacon/tungsten.git
cd tungsten
bun install
bun link    # links `tungsten` into ~/.bun/bin; make sure that's on your PATH
```


## Usage

```bash
tungsten                 # the repos in ~/.config/tungsten/repos, else the current clone's repo, like gh
tungsten -R cli/cli      # or pick one: [HOST/]OWNER/REPO
tungsten -R cli/cli,cli/go-gh   # or several, listed together (repeating -R works too)
tungsten --demo          # sample data, no clone or network
tungsten --demo-multiple # sample data from several repos
tungsten --show-git-prompt  # let c and w ask for ssh passphrases or credentials
tungsten --no-watch      # don't poll for changes; r still refreshes
```

## Default repos

Without `-R`, tungsten lists the repos in `$XDG_CONFIG_HOME/tungsten/repos`, or
`~/.config/tungsten/repos` when that isn't set. Each line is a repo in the `[HOST/]OWNER/REPO`
format, optionally followed by the path of its clone, which is absolute or starts with `~/`.
Blank lines and lines starting with `#` are ignored.

```
# repos tungsten lists, and where their clones are
nytimes/games-phoenix ~/Documents/GitHub/games-phoenix
nytimes/scoop ~/Documents/GitHub/scoop
```

`-R` replaces the list, and the paths in the file still apply to the repos it names. Edits to the
file apply the next time tungsten starts.

## Buckets

- Stacks (one box each, see below)
- Needs your review (you're asked directly; team requests don't count)
- Returned to you
- Approved
- Just merged (only while there are some)
- Waiting for reviewers
- Drafts
- Recently merged

Each shows up to 25 PRs and the total count. With several repos, each bucket holds all of
their PRs, newest first, and each row names its repo next to the author. "Open", every open PR
in the repos shown, appears only during a search.

## Stacks

PRs in a GitHub stack also show in a box for their stack, above the buckets, top layer
first as on GitHub (`3/3` above `1/3`), each with its position before the title. A stack gets
a box when one of its PRs
in the buckets is open. Its layers that are in no bucket, such as someone else's or merged ones,
are listed too; closed ones aren't. Your stacks come first, then the most recently updated.
Enter on a stack's header opens the stack on GitHub; `t` collapses it.
PRs a stack box lists aren't repeated under "Approved", "Waiting for reviewers" or "Drafts"; each header says how many are in stacks.
The PR whose branch is checked out in its repo's clone (the current folder when it's a clone of
that repo, else the path in the repos file) is marked with ➜, in its stack box,
in its buckets, and on its stack's header while the box is collapsed. It's read at startup,
on `r`, and after `c` or `w`.

The boxes show only without a search. Only GitHub's own stacks count, not PRs chained by branch.

## Live updates

While it's open, tungsten checks each repo for changed PRs every 15 seconds and moves them to
the buckets they now belong in. A PR merged meanwhile shows under "Just merged" for a minute.
Layers in stack boxes update the same way; a stack created while the app is open shows after `r`.

Each check asks GitHub whether the repo's most recently updated PRs changed; when they haven't,
the answer is free under GitHub's rate limit. Changed PRs, and PRs whose CI is still running,
are fetched again. It needs only read access to the repos.

## Keys

| Key            | Action                                                                                       |
|----------------|----------------------------------------------------------------------------------------------|
| ↑↓ / j k       | move                                                                                         |
| PgUp/PgDn, h l | previous / next bucket or stack                                                              |
| t              | collapse bucket or stack                                                                     |
| enter          | open PR in browser; on a stack's header, the stack's page; on a bucket's header, collapse it |
| /              | search                                                                                       |
| c              | check out PR                                                                                 |
| w              | open PR worktree                                                                             |
| f              | rerun the failed jobs of the PR's GitHub Actions runs                                        |
| r              | refresh                                                                                      |
| q              | quit                                                                                         |

`f` reruns only the failed jobs of runs that finished on the PR's latest commit, in the PR's
repo, so it needs write access to that repo's Actions. Runs still going, cancelled runs, runs
in a fork, and checks from other CI are left alone; the message says when any of those are why
nothing was rerun. The PR's CI then shows as running, and live updates follow it.

## Search

`/` opens a prompt; `enter` searches GitHub, `esc` clears the search and goes back to the
PRs from before it without refetching them (`r` refreshes them). A search by words or @login
also looks through every open PR in the repos shown, in the Open bucket.

    fix token      words in the title
    @login         PRs by that author (several @logins: any of them)
    #123           that PR, looked up directly (in every repo shown)
    go-gh#123      that PR in one repo; cli/go-gh#123 works too

## Checking out

Both keys work in the clone of the PR's repo (see Default repos), and hand the PR to `gh pr checkout`,
so forks and remotes behave as they do there.

- `c` checks the PR out in that clone.
- `w` opens the worktree that already has the PR's branch, or creates one at
  `~/worktrees/<repo>/<branch>` (slashes in the branch become dashes). Inside tmux it opens a
  new window there; otherwise it shows the path.

A repo without a usable clone still lists its PRs, and the keys say what's missing.

The app stays on screen while gh works, so git can't prompt: a checkout that needs an ssh
passphrase, a new host key or a password fails with that error instead. Load the key into
ssh-agent or set up a credential helper, or run `tungsten --show-git-prompt` to answer the
prompts (the app is hidden while they run).
