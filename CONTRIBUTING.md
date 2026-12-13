# Contributing

How a change gets into `dev`, and from there into `testing` and `main`. The hard rules, the architecture rules and the quality gates are in [`CLAUDE.md`](CLAUDE.md), [`docs/architecture.md`](docs/architecture.md) and [`docs/quality-gates.md`](docs/quality-gates.md); read the hard rules first. [`README.md`](README.md) explains the product.

## Pull request flow

1. Branch from `dev` and open the pull request against `dev` (see Branches). There are no direct pushes to `dev` and no commits on `testing` or `main`: every change, including docs, goes through a pull request.
2. Run `yarn gate` before you push (the pre-push hook runs it too). It runs locally what the CI jobs `static` and `coverage` run, and the `semgrep` and `trivy` scans of a later stage; `codeql` runs in CI only (scripts and setup: [`docs/development.md`](docs/development.md)).
3. Add a line under `[Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md), in the matching Keep a Changelog group (Added, Changed, Deprecated, Removed, Fixed, Security). **Every pull request does**, docs-only ones included.
4. Update the document that owns any decision you changed in the same pull request (the table in [`CLAUDE.md`](CLAUDE.md) says which one), and the epic file and index ([`docs/EPICS_STORIES.md`](docs/EPICS_STORIES.md)) when a story's status or wording changes. A story's acceptance criteria are part of its definition of done.
5. Open the pull request. `static`, `coverage` and `codeql` must pass on a branch that is up to date with `dev`, and every conversation must be resolved. Merge with squash or rebase (linear history). The checks that need Docker, a database or a browser run after the merge, on `dev` (see Branches); a red one there is fixed by another pull request.
6. A pull request from a fork runs nothing until the maintainer has read the whole diff and approved the run (see Repository protection and [`docs/ci-runners.md`](docs/ci-runners.md)). The checks of a pull request need no secret, so a fork's pull request can pass them like any other.

## Branches

A commit travels `dev`, then `testing`, then `main` (maintainer's decision, 2026-12-06). A promotion is a pull request merged with a merge commit (maintainer's decision, 2026-12-08, which replaced the fast-forward of 2026-12-06): every commit of `main` is a commit of `testing`, and every commit of `testing` a commit of `dev`, and each promotion adds one merge commit whose tree is the tested tree. Each check is owned by one stage and runs once. Each stage is a workflow file with its own `on:`; nothing runs on a schedule. `scripts/ci/ci-stages.test.ts` pins this table.

| Stage | Started by | Runs (workflow) | Required before |
|---|---|---|---|
| Pull request | a pull request into `dev` (a promotion pull request runs `codeql` only) | `static`, `coverage` (`ci.yml`), `codeql` (`codeql.yml`) | the merge into `dev` |
| Integration | a push to `dev` (a merge) | `postgres`, `e2e`, `container`, `caddy` (`integration.yml`) | `testing`: `postgres`, `e2e` |
| Candidate | a push to `testing` | `semgrep`, `trivy` (production and dev dependencies), `qodana`, `leaks`, `postgres-parity`, `server-soak` (`candidate.yml`) | `main`: `semgrep`, `trivy`, `qodana`, `leaks`, `postgres-parity` |
| `main` | a push to `main` | Scorecard (`scorecard.yml`) and the CodeQL baseline | nothing |
| Mutation gate | a tag `v*`, or by hand | `mutation` (`mutation.yml`) | nothing (yet, see below) |

- `dev` is the integration branch. Every pull request targets it, Dependabot's included.
- A promotion moves `dev` to `testing`, then `testing` to `main`, by a pull request merged with a merge commit, never a squash or a rebase, and only when the maintainer says so (an agent asks twice before it touches `main`). The pull request from `dev` into `testing` needs the integration checks of the tip of `dev`; the one from `testing` into `main` needs the candidate checks of the tip of `testing`. GitHub judges required checks on the head commit of a pull request, so the checks run once, on the push to the source branch, and the promotion inherits them: `ci.yml` runs on pull requests into `dev` only, and a promotion pull request runs `codeql` and nothing else. After a promotion, `git rev-parse testing^{tree} main^{tree}` prints the same tree twice. No commit of their own on `testing` or `main`, no hotfix branch, no rollback by force-push: a bug found on `testing` or `main` is fixed by a pull request into `dev` (a bad `main` by a revert there) and travels again.
- A pull request into `testing` must come from `dev`, and one into `main` from `testing`: the job `promotion-source` (`promotion-source.yml`) fails any other. It blocks a merge once the rulesets of those branches require it. Branch protection of `testing` and `main` has to allow merge commits for this: it does not require linear history there, which is one of the settings the maintainer changes before the first promotion pull request (Maintainer commands).
- Of several merges in a row, GitHub may drop the integration run of the commits in between (one pending run per concurrency group): promote the newest green one.
- The pre-push hook runs the gate on every push: a promotion is merged on GitHub, so no push goes to `testing` or `main` from a clone ([`docs/toolchain.md`](docs/toolchain.md), hook pipeline).
- `codeql.yml` is the one exception to "runs once": it also runs on a push to `dev`, to `testing` and to `main`, which gives code scanning its baseline of those branches (a promotion pull request is compared with the branch it goes into). Every workflow but Scorecard can also be started by hand.
- By hand, `integration.yml` runs on `dev` only and `candidate.yml` on `testing` only: on any other ref every job fails right after the checkout, so a commit that never travelled that far does not collect their checks. It guards against a mistake, not against whoever can push a branch, who can also change the file on it.
- The mutation gate belongs to no stage and no branch requires it: a cold run of its shards holds the one runner for days. It runs on the pushes to `testing` and becomes a required check of `main` once a full run takes 8 hours or less on a new server (maintainer, 2026-12-07). Until then a `v*` tag starts it and nothing else.
- `main` stays the default branch: Scorecard publishes its result only from it, the README badges and the Best Practices entry read it, Dependabot's configuration comes from it, and GitHub offers a manual run only for a workflow that it has.

## Commit policy

Commit or push only when asked (agents and tooling included). Do not rewrite history on shared branches. Never bypass a hook or a gate (`--no-verify`, `LEFTHOOK=0`; hard rule 1 in [`CLAUDE.md`](CLAUDE.md)). Squash or rebase merges only, because `main` keeps a linear history.

## Repository protection

Repo: `Axiumine/cla-gate` (public, default branch `main`). Branch protection on `dev` (set 2026-12-06), `testing` (set 2026-12-06) and `main` (set 2026-11-01), applied to admins too (`enforce_admins`):

- Required status checks: on `dev` `static`, `coverage` and `codeql`; on `testing` `postgres` and `e2e`; on `main` `semgrep`, `trivy`, `qodana`, `leaks` and `postgres-parity` (this allocation takes effect when the maintainer runs the commands below). Strict on `dev`: a pull request merges only when its branch is up to date with `dev`. After a merge nothing runs `static` or `coverage` again, and a squash or rebase merge gives `dev` a new commit id: its tree is the one the checks judged only because the branch was up to date. Not strict on `testing` and `main`, which take fast-forwards. These are the exact job names the workflows must use; renaming a job breaks the rule. All fail closed: `qodana` is red when `QODANA_TOKEN` is missing (never skipped, because a skipped required job counts as passing), `postgres` and `postgres-parity` are red without the secret `CI_DATABASE_URL` or when the LAN server does not answer, and `coverage` and `codeql` close a matrix and are red unless every leg succeeded.
- Linear history, force-pushes and deletion blocked; conversation resolution required where pull requests merge.
- No required reviews (single maintainer; a self-approval is impossible).
- Consequence: there are no direct pushes to `dev`. Every change, including docs, goes through a pull request whose three required checks pass; `testing` and `main` only receive a fast-forward of a commit that is green on the stage before (Branches). The required jobs are real ones, never placeholders that always pass. `coverage` merges the reports of the `coverage shard (i/4)` jobs; it must keep running when a shard fails (`if: always()`), so that a failed shard fails the check instead of skipping it.
- Emergency unblock (maintainer only, re-add the checks afterwards): `gh api -X DELETE repos/Axiumine/cla-gate/branches/dev/protection/required_status_checks` (`testing` or `main` in place of `dev` for the others). If only the Qodana licence or token lapsed, `qodana` is red on every candidate and blocks every promotion to `main` (no skip): renew the secret (see Maintainer commands) or set the checks of `main` without `qodana` and put it back afterwards. If the [LAN PostgreSQL server](docs/ci-runners.md#the-lan-postgresql-server) or the secret `CI_DATABASE_URL` is away, `postgres-parity` is red on every candidate and blocks every promotion to `main` (no skip), as `postgres` does for `testing`: bring it back and re-run the failed job, or set the checks of `main` without `postgres-parity` and put it back afterwards.
- CI runs on one of the maintainer's shared self-hosted runners, the one labelled `cla-ci` (`[self-hosted, Linux, X64, cla-ci]`), with the fork-PR approval gate (`all_external_contributors`) as the only protection: read the WHOLE diff before approving a fork run. Ports are random, free, loopback only, 32769-60999 (`yarn dev` and every test that listens pick one; the app's own default `PORT` 3000 for `yarn start` is the one recorded exception). Jobs have a timeout of at most 60 minutes (the one exception is `mutation`), no `container:` or `services:`, no git hooks, and keep all tool state under `$RUNNER_TEMP`. `release.yml`, `scorecard.yml` and `codeql.yml` (any file named like them) stay on `ubuntu-24.04`, as does the `qodana` job. The `postgres`, `postgres-parity` and `server-soak` jobs hold one secret on the shared runner, the connection string of the CI database role. Full policy and the checklist: [`docs/ci-runners.md`](docs/ci-runners.md); `yarn ci:runners` guards it.
- **Stable** (a job that is not required yet may become required only when it is): it passed on the last 10 runs of its stage and on every run of the last 7 days, with no re-run for flakiness, and its slowest run is under 80% of its `timeout-minutes`. The evidence is the run URLs from `gh run list --workflow <file> --json databaseId,conclusion,createdAt,headBranch`.
- The jobs `container` (E19-S08, the container smoke test) and `caddy` (E19-S05, the validation of the proxy's configuration) are required of no branch. `container` may be added to `testing` once it is stable. Neither is `server-soak` (the [memory soak of the server](docs/quality-gates.md#server-memory-soak)), which may be added to `main` once it is stable.
- **Promotion** of a further job is one PR per job. It holds the evidence; the exact `gh api` command for the maintainer (a PR cannot change repository settings) with its read-back; the documentation updates (this section, `CLAUDE.md` Branch protection, `docs/toolchain.md`, `docs/ci-runners.md`, `scripts/ci/ci-stages.test.ts`); and an independent revert. The stage allocation of 2026-12-06, completed on 2026-12-07 for `leaks`, made the checks of `testing` and `main` required by decision, without these steps, as `qodana` and `codeql` were on 2026-11-14 ([`docs/decisions.md`](docs/decisions.md)). So was `postgres-parity` for `main` on 2026-12-07: it is required by the maintainer's decision, not by the **Stable** rule, which it does not meet yet (one red run, a deadlock since fixed by #101, and one green, run 47944744399 of 2026-12-08).
- **Demotion**: a required job that fails for a non-code reason twice in 7 days is removed from the required list by a PR until it is fixed, and the PR says which failures counted.
- `scripts/ci-contract.test.ts` parses the required-checks bullet of `CLAUDE.md` (Branch protection): it must keep starting `Required checks:` or `Required status checks:`, with every job name, and no branch name, in backticks before the first opening parenthesis. The test fails when such a job is missing from the workflows, renamed, or has a job-level `if` other than `always()`.
- If this protection changes, update this section in the same PR.

## Maintainer commands

A pull request cannot change repository settings, so the maintainer runs these, with `gh` authenticated as an admin of `Axiumine/cla-gate`.

**Order for the split of the CI by stage.** (1) Run step 1 for `dev` before the pull request that splits the workflows is merged: it runs no `qodana`, so it would wait for that check forever. The same command turns `strict` on, so that pull request has to be up to date with `dev`. (2) After the merge, bring every other open pull request up to date: a head that predates the split reports the old job names. (3) When the push run of `integration.yml` on `dev` is green, run step 1 for `testing`; it must be in place before a commit is promoted. (4) Before the first fast-forward of `main`, when the push run of `candidate.yml` on `testing` is green, run step 1 for `main`: it adds the candidate checks and drops the pull request ones (a squashed commit of `dev` never gets `static` or `coverage`). Requiring a check that has never reported blocks every push.

1. Required status checks (`enforce_admins` is on, so even an admin cannot bypass a red check). Each command is followed by its read-back:

   ```sh
   gh api -X PATCH repos/Axiumine/cla-gate/branches/dev/protection/required_status_checks --input - <<'JSON'
   {"strict": true, "contexts": ["static", "coverage", "codeql"]}
   JSON
   gh api repos/Axiumine/cla-gate/branches/dev/protection/required_status_checks --jq '.contexts'
   ```

   `testing` was protected without required checks, so the whole protection is written once:

   ```sh
   gh api -X PUT repos/Axiumine/cla-gate/branches/testing/protection --input - <<'JSON'
   {"required_status_checks": {"strict": false, "contexts": ["postgres", "e2e"]},
    "enforce_admins": true, "required_pull_request_reviews": null, "restrictions": null,
    "required_linear_history": true, "allow_force_pushes": false, "allow_deletions": false}
   JSON
   gh api repos/Axiumine/cla-gate/branches/testing/protection/required_status_checks --jq '.contexts'
   ```

   ```sh
   gh api -X PATCH repos/Axiumine/cla-gate/branches/main/protection/required_status_checks --input - <<'JSON'
   {"strict": false, "contexts": ["semgrep", "trivy", "qodana", "leaks", "postgres-parity"]}
   JSON
   gh api repos/Axiumine/cla-gate/branches/main/protection/required_status_checks --jq '.contexts'
   ```

2. A ruleset with a code scanning rule (tool CodeQL, alerts of level error and security alerts of severity high or higher block the merge), no bypass actors, active, on `dev` and `main` (`testing` takes no pull requests, so it is not included). Read-back second:

   ```sh
   gh api -X POST repos/Axiumine/cla-gate/rulesets --input - <<'JSON'
   {"name": "CodeQL code scanning", "target": "branch", "enforcement": "active",
    "conditions": {"ref_name": {"include": ["refs/heads/dev", "refs/heads/main"], "exclude": []}},
    "rules": [{"type": "code_scanning", "parameters": {"code_scanning_tools": [
      {"tool": "CodeQL", "alerts_threshold": "errors", "security_alerts_threshold": "high_or_higher"}]}}]}
   JSON
   gh api repos/Axiumine/cla-gate/rulesets --jq '.[] | {id, name, enforcement}'
   ```

   It exists already; this is how to make it again. Lift it in an emergency with `gh api -X PUT repos/Axiumine/cla-gate/rulesets/<id> -f enforcement=disabled` (and back to `active` afterwards). The organisation's ruleset "default branch: no deletion, no force-push" names `main` and the default branch only; `dev` and `testing` get the same two blocks from their branch protection.
3. Renew `QODANA_TOKEN` (last renewed 2026-11-14) when the licence is renewed or the token changes: `gh secret set QODANA_TOKEN --repo Axiumine/cla-gate`. Until then `qodana` is red on every candidate. The copy in the Dependabot secrets is no longer read: no pull request runs `qodana`.

**Never enable CodeQL default setup** (Settings, Code security) next to `codeql.yml`. GitHub then rejects the upload of the workflow ("CodeQL analyses from advanced configurations cannot be processed when the default setup is enabled"), so `codeql` goes red, and default setup skips fork pull requests. If it is on, switch it off before anything else.

## Licence and dependencies

**Licence: AGPL-3.0-only** (`LICENSE`; `package.json` `"license": "AGPL-3.0-only"`; every source file carries `// SPDX-License-Identifier: AGPL-3.0-only`). Every dependency must be AGPLv3-compatible (the same set as GPLv3: MIT, BSD, ISC, Apache-2.0, LGPL-3.0 and GPL-3.0 are fine; GPL-2.0-only is not); do not add incompatible licences (for example SSPL, BUSL, PolyForm, or Apache-1.x), and do not copy code from incompatible sources. AGPL section 13: the web UI must offer every network user the corresponding source (a visible link in the dashboard footer to the exact repository and commit). The web app's dependencies (E17, E18) are MIT, except `isbot` (Unlicense, public domain), `diff` (BSD-3-Clause), `glob` and `path-scurry` (BlueOak-1.0.0, transitive of `@fastify/static`) and `axe-core` (MPL-2.0, test-only); all are compatible. The list with the reason for each is in [`docs/toolchain.md`](docs/toolchain.md).
