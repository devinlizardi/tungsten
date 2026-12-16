import { prKey, type Bucket, type PR } from "./data"
import { repoKey, type Repo } from "./repo"

export const topFirst = (a: PR, b: PR) => (b.stack?.position ?? 0) - (a.stack?.position ?? 0)

const at = (repo: Repo, n: number) => `${repoKey(repo)}#${n}`
const unique = (prs: PR[]) => [...new Map(prs.map(pr => [prKey(pr), pr])).values()]
// Closed layers that never merged would only clutter the box.
const listed = (pr: PR) => pr.open || pr.state === "merged"

// Only open PRs seed a box, so fully merged stacks get no box and no layer lookup.
function openStacks(buckets: Bucket[]): Map<string, PR> {
  const seeds = new Map<string, PR>()
  for (const pr of buckets.flatMap(b => b.prs)) {
    if (pr.stack && pr.open && !seeds.has(at(pr.repo, pr.stack.number))) seeds.set(at(pr.repo, pr.stack.number), pr)
  }
  return seeds
}

export function missingLayers(buckets: Bucket[]): { repo: Repo; numbers: number[] }[] {
  const loaded = new Set(buckets.flatMap(b => b.prs).map(prKey))
  return [...openStacks(buckets).values()]
    .map(({ repo, stack }) => ({ repo, numbers: stack!.layers.filter(n => !loaded.has(at(repo, n))) }))
    .filter(l => l.numbers.length > 0)
}

export function stackBuckets(buckets: Bucket[], layers: PR[], me: string, multi = false): Bucket[] {
  const prs = unique([...buckets.flatMap(b => b.prs), ...layers])
  return [...openStacks(buckets)]
    .map(([key, { repo, stack }]) => {
      const accepts = (pr: PR) => !!pr.stack && at(pr.repo, pr.stack.number) === key && listed(pr)
      const members = prs.filter(accepts).sort(topFirst)
      return {
        bucket: { name: `Stack ${multi ? `${repo.owner}/${repo.name}` : ""}#${stack!.number}`, stack: stack!.number, prs: members, accepts },
        mine: members.some(pr => pr.author.toLowerCase() === me),
        latest: Math.max(...members.map(pr => Date.parse(pr.updatedAt))),
      }
    })
    .sort((a, b) => Number(b.mine) - Number(a.mine) || b.latest - a.latest)
    .map(s => s.bucket)
}

// The page format is the one gh stack links to its own stacks.
export function stackUrl(b: Bucket): string | undefined {
  const repo = b.prs[0]?.repo
  return b.stack === undefined || !repo ? undefined : `https://${repo.host}/${repo.owner}/${repo.name}/stack/${b.stack}`
}

const LEAVE_OUT_STACKED = new Set(["Approved", "Waiting for reviewers", "Drafts"])

export function withoutStackedPrs(buckets: Bucket[]): Bucket[] {
  const stacked = unique(buckets.filter(b => b.stack !== undefined).flatMap(b => b.prs))
  if (stacked.length === 0) return buckets
  const keys = new Set(stacked.map(prKey))
  return buckets.map(b => {
    if (!LEAVE_OUT_STACKED.has(b.name)) return b
    const { total, accepts } = b
    const listed = new Set(b.prs.map(prKey))
    const prs = b.prs.filter(pr => !keys.has(prKey(pr)))
    // A paged bucket's total also counts PRs past its page, and a box can list those.
    const past = accepts && total !== undefined && total > b.prs.length ? stacked.filter(pr => !listed.has(prKey(pr)) && accepts(pr)).length : 0
    const inStacks = b.prs.length - prs.length + past
    return inStacks === 0 ? b : { ...b, prs, inStacks, total: total === undefined ? undefined : total - inStacks }
  })
}
