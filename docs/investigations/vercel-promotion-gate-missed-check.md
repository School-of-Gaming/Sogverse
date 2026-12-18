# Vercel's promotion gate misses a GitHub check that finished

**Status: OPEN. The cause inside Vercel is unknown, and no support ticket has been
filed. One occurrence so far, 2026-12-18.** Nothing here is decided. Vercel's dashboard
and API move, so re-verify the steps below before relying on them.

This doc is an occurrence log. Each time the failure happens, add a row to the table, so a
pattern can show up across occurrences.

## The symptom

After a release merges into `main`, the production deployment builds and goes `READY`
but stays `STAGED`. No custom domain is assigned, and the commit's Vercel status stays at
"Waiting for checks to complete". The production migrations job doesn't wait for
promotion, so prod runs the previous build against the new schema until someone promotes
by hand.

## Telling it from the other cause of the same symptom

A check listed under Deployment Checks that never reports gives the same symptom. A
renamed CI job does that, as the header of `.github/workflows/ci.yml` describes. This
failure is different. Every listed check ran and completed green on GitHub, yet Vercel's
page for the deployment still shows one of them running, linked to the right GitHub job.

What to read, in order:

1. **The deployment's state:** `vercel api /v13/deployments/<deployment id> --scope
   school-of-gaming` shows `readySubstate: STAGED` and `checks.deployment-alias.state:
   pending`. From Git Bash, set `MSYS_NO_PATHCONV=1`, or the path is rewritten into a
   Windows path.
2. **The gate's list:** in Vercel, project Settings → Build and Deployment → Deployment
   Checks. It needs a signed-in browser; the API doesn't expose the list.
3. **What Vercel thinks:** the Deployment Checks section on the deployment's page shows
   which check is pending, and its row links to the GitHub job Vercel is tracking.
4. **What GitHub says:** `gh api repos/School-of-Gaming/Sogverse/commits/<sha>/check-runs`
   for that job: its status, attempt count and `completed_at`.
5. **The timing:** the deployment's `ready` time, when Vercel starts gating, against each
   check's `completed_at`.

## Occurrences

| Date | Commit | Deployment | Stuck check (GitHub job) | Gating began | Check completed | Gap | Way out |
|---|---|---|---|---|---|---|---|
| 2026-12-18 | `99aea04ef`, the release merge | `dpl_6YB1mhvfvd9nB8aNyLf5ab7yqxrQ` | Lint & Type Check (`155108674631`) | 11:41:08Z | 11:41:23Z | 15 s | Promoted by hand at 12:00:57Z, 20 minutes after the deploy was ready. A redeploy at 13:09Z stuck on the same job. |

In the same deployment, Build & Smoke completed 24 s after gating began and was recorded.
In the previous release, which promoted normally, the first check completed 57 s after
gating began.

## Ruled out on 2026-12-18

- **A wrong or duplicate run.** The commit had one Lint & Type Check run with one attempt,
  and Vercel's row linked to that exact job.
- **The gate's list.** Its five names matched the five jobs that ran, all green.
- **The GitHub side.** The job's record was clean: every step succeeded, there were no
  annotations, and it completed three minutes after it started.
- **An outage.** Neither githubstatus.com nor vercel-status.com posted an incident near
  the window.

## What the stuck state is

**Vercel's own record of one GitHub job is stuck at "running", and every deployment of
the commit reads that record.** A production redeploy of the same commit
(`dpl_8gecSfaG7D9DNmmLJ6ENtyBPY6un`, ready at 13:13:22Z, 92 minutes after every check had
finished) stuck the same way. Its other four checks resolved within a second, so Vercel
read their finished state. Lint & Type Check showed as running again, linked to the same
job, `155108674631`. So the stale state belongs to Vercel's record of that job, not to
one deployment's gate, and a redeploy can't clear it.

That rules out a race inside one deployment's gating. How the record went stale is
still unknown. The only distinguishing fact is that this job finished 15 s after the first
deployment started gating, the shortest gap of any check that day. The pattern to watch
is whether a stuck job is always one that finished within seconds of a deployment's
`ready`.

What the stuck record does and doesn't affect:

- **A manual promote assigns the domains but never clears the gate.** After the promote,
  the deployment's `deployment-alias` check still read `pending`, and its page went on
  showing "Running Checks" as the current production deployment, for at least an hour.
- **GitHub's commit status is separate.** Vercel's status on the commit turned to
  "Deployment has completed" at 12:10:27Z, about ten minutes after the promote, while the
  gate stayed pending.
- **Vercel documents no timeout for Deployment Checks**, and the dashboard and the API
  offer no way to cancel or skip one.

## What would settle it

Only Vercel can see the deliveries GitHub made to its app and its own stored state for
the job. A support ticket needs both deployment ids, the GitHub job id and the timestamps
above. It should ask why the record never took the completion, and whether Vercel can
clear it.

## Getting out

Promote the staged build: `vercel promote <deployment url> --scope school-of-gaming`. The
checks passed for this build, and promoting only assigns its domains. A redeploy of the
same commit doesn't help: it reads the same stuck record and stays staged too. Don't
re-run the stuck job without deciding to: "Deploy to Production" depends on every check
job, so GitHub re-runs it as well, and it pushes to the production database.
