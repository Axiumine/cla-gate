# Contributing

How a change gets into `main`, and how a release is made. The hard rules, the architecture rules and the quality gates are in [`CLAUDE.md`](CLAUDE.md), [`docs/architecture.md`](docs/architecture.md) and [`docs/quality-gates.md`](docs/quality-gates.md); read the hard rules first. [`README.md`](README.md) explains the product.

## Push flow

`main` is the only branch (Branches). The maintainer works alone, so no review step gates a change: the git hooks are the gate of every commit and every push, and a release repeats every check before it publishes anything.

1. Work on `main`, or on a short-lived local branch or worktree that you bring back with a rebase or a fast-forward (linear history). Do not push such a branch. A pull request is optional: Dependabot opens them, and a contributor without write access uses one.
2. Commit. The `pre-commit` hook runs Biome (with fixes), ESLint, `vitest related`, the caps tool and the Trivy secret scan on the staged files. Push. The `pre-push` hook runs `yarn gate`: Biome, `tsc -b`, ESLint, the escape-hatch gate, type coverage, Knip, FTA, the caps tool, Semgrep, Trivy, the runner guard and the 100% coverage suite (scripts and setup: [`docs/development.md`](docs/development.md); the pipeline: [`docs/toolchain.md`](docs/toolchain.md)). Never bypass a hook (Commit policy).
3. Add a line under `[Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md), in the matching Keep a Changelog group (Added, Changed, Deprecated, Removed, Fixed, Security). **Every change does**, docs-only ones included.
4. Update the document that owns any decision you changed in the same commit (the table in [`CLAUDE.md`](CLAUDE.md) says which one), and the epic file and index ([`docs/EPICS_STORIES.md`](docs/EPICS_STORIES.md)) when a story's status or wording changes. A story's acceptance criteria are part of its definition of done.
5. Push to `main`. Nothing on GitHub waits for a check. The checks that need Docker, a database or a browser, and the scans whose data changes without a commit, run when a release is tagged (Releases); a red one there is fixed by a new commit on `main`.
6. A pull request, from Dependabot or from a fork, runs only `codeql` (GitHub-hosted) and never a job on the shared self-hosted runner. A fork's run waits for the maintainer's approval (Repository protection and [`docs/ci-runners.md`](docs/ci-runners.md)). Code that is merged into `main` runs on that runner when a release is tagged, so the maintainer reads the whole diff before a merge. A pull request merges by squash or rebase (linear history) and needs its conversations resolved.

## Branches

`main` is the only branch (maintainer's decision, 2026-12-14). It replaced the flow in which a commit travelled `dev`, `testing` and `main` through promotion pull requests with required checks (2026-12-06 and 2026-12-08; [`docs/decisions.md`](docs/decisions.md)). `main` was fast-forwarded to `dev` first, so no commit was lost, and `dev` and `testing` were then deleted on GitHub. `main` is also the default branch: Scorecard publishes its result only from it, the README badges and the Best Practices entry read it, Dependabot's configuration comes from it, and GitHub offers a manual run only for a workflow that it has.

| Event | Workflow | Runs |
|---|---|---|
| a commit | `pre-commit` hook | Biome, ESLint, `vitest related`, caps, Trivy secrets (staged files) |
| a push | `pre-push` hook | `yarn gate` |
| a pull request, a push to `main` | `codeql.yml` (GitHub-hosted) | `codeql` |
| a push to `main` | `scorecard.yml` (GitHub-hosted) | Scorecard |
| a tag `vX.Y.Z` | `release.yml` | `version`, then `ci`, `integration` and `candidate`, then `mutation`, then `publish` (Releases) |
| by hand | `ci.yml`, `integration.yml`, `candidate.yml`, `mutation.yml`, `codeql.yml` | the jobs of that file, on the ref you choose |

- The four check files are reusable workflows (`workflow_call` and `workflow_dispatch`, no other trigger). `ci.yml` holds `static`, `coverage-shard` and `coverage`; `integration.yml` `postgres`, `e2e`, `caddy` and `container`; `candidate.yml` `semgrep`, `trivy`, `leaks`, `postgres-parity`, `server-soak` and `qodana`; `mutation.yml` `mutation`. Only `release.yml` calls them, and nobody has to run them by hand.
- No pull request and no push to a branch starts a job on the shared self-hosted runner `cla-ci`: only a pushed tag (the maintainer's) and a run by hand do. No workflow has a schedule.
- The jobs that use the CI database run only where the GitHub Environment `ci-postgres` allows: `main` and the tags `v*`. A run by hand on another ref fails them at once.
- Dependabot's pull requests target `main`.
- `scripts/ci-contract.test.ts` keeps the workflow files honest (pinned actions, no `pull_request_target`).

## Releases

A release is a tag `vX.Y.Z` on a commit of `main`. `package.json` holds `1.0.0` in the repository and is never bumped by a commit: the version of a release is its tag.

Steps for the maintainer:

1. In `CHANGELOG.md` rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` and add a fresh, empty `## [Unreleased]` above it. The text of the `[X.Y.Z]` section is the release notes.
2. Commit it and push `main`.
3. Tag and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`. The `pre-push` hook runs the gate for the tag too.

`release.yml` then runs these jobs. `version` and `publish` run on GitHub-hosted `ubuntu-24.04`; the other four only call a file, whose jobs run where that file says ([`docs/ci-runners.md`](docs/ci-runners.md)):

| Job | Needs | What it does |
|---|---|---|
| `version` | none | Requires the tag to be `vX.Y.Z` (three numbers, no leading zero, no suffix), the tagged commit to be on `main` and `CHANGELOG.md` to hold a `## [X.Y.Z]` section with text. Keeps that section as the release notes |
| `ci` | `version` | `ci.yml`: `static` and the 100% coverage suite |
| `integration` | `version` | `integration.yml`: `postgres`, `e2e`, `caddy`, `container` |
| `candidate` | `version` | `candidate.yml`: `semgrep`, `trivy`, `leaks`, `postgres-parity`, `server-soak`, `qodana` |
| `mutation` | `ci`, `integration`, `candidate` | `mutation.yml`: every shard. Many hours; a cold run is estimated at three days |
| `publish` | all of the above | Writes `X.Y.Z` into the `package.json` of its own checkout (never committed or pushed), builds the `Dockerfile`, pushes `ghcr.io/axiumine/cla-gate:X.Y.Z` and `:latest`, attests the build provenance of the image, and runs `gh release create` with the release notes |

`ci`, `integration` and `candidate` run side by side, and `mutation` waits for all three because it takes the longest. Anything red or cancelled means nothing is published: a job that needs a failed job is skipped. Every job of the four check files gates the release, those that were informative before included. The operator stack of [`docs/operations/install.md`](docs/operations/install.md) still builds from a checkout.

If a job fails, find the cause. A cause outside the code (the LAN server or the runner was away, `QODANA_TOKEN` lapsed and was renewed) is fixed and the failed jobs of the same run are re-run from the Actions page. A change of code is a commit on `main` and a new patch version, because a tag `v*` cannot be moved or deleted (Repository protection): the failed tag stays and published nothing. The notes of the new version come from its own `CHANGELOG.md` section.

## Commit policy

Commit or push only when asked (agents and tooling included). Never rewrite history on `main`: it requires a linear history and blocks force-pushes. Never bypass a hook or a gate (`--no-verify`, `LEFTHOOK=0`; hard rule 1 in [`CLAUDE.md`](CLAUDE.md)). Hooks can be skipped by whoever runs `git`, which is why the release repeats every check and the gate of every release is the whole of its workflow. A pull request merges by squash or rebase.

## Repository protection

Repo: `Axiumine/cla-gate` (public, default branch `main`). State read 2026-12-14. Nothing requires a status check or a pull request any more: the old list (`static`, `coverage`, `codeql`, `postgres`, `e2e`, `semgrep`, `trivy`, `qodana`, `leaks`, `postgres-parity`, `promotion-source`) is gone, and so are the rulesets of `dev`, `testing` and `main`.

- `main` keeps the classic branch protection, admins included: linear history, no force-push, no deletion, conversations resolved on a pull request. It has no required status check, no required pull request and no required review (single maintainer; a self-approval is impossible), so the maintainer pushes to it directly.
- The organisation's ruleset "default branch: no deletion, no force-push" covers every default branch (`~DEFAULT_BRANCH` and `refs/heads/main`) and is disabled today, so the classic protection gives `main` both blocks.
- The organisation's tag ruleset "v* tags: no deletion, no move" is active, with no bypass actors: a release tag can never be deleted, updated or moved. A published version is permanent, and a failed release is followed by the next patch version.
- The repository ruleset "CodeQL code scanning" (tool CodeQL, alerts of level error and security alerts of severity high or higher block the merge) now covers `main` only. It refuses a direct push of a commit that CodeQL has not analysed ("Code scanning is waiting for results from CodeQL", GH013, seen 2026-12-14), so while it is active a change reaches `main` through a pull request, whose `codeql` run gives those results.
- The GitHub Environment `ci-postgres` (secret `CI_DATABASE_URL`) allows the branch `main` and the tags `v*`.
- **A hook can be skipped, a release cannot.** Because nothing on GitHub stops a push that skipped the hooks, `release.yml` is the backstop: it runs every check, the slow ones the hooks do not run included, and publishes only when all are green. Its jobs fail closed: `qodana` is red when `QODANA_TOKEN` is missing (never skipped), `postgres`, `postgres-parity` and `server-soak` are red without the secret `CI_DATABASE_URL` or when the [LAN PostgreSQL server](docs/ci-runners.md#the-lan-postgresql-server) does not answer, and `coverage` and `codeql` close a matrix and are red unless every leg succeeded. `coverage` merges the reports of the `coverage shard (i/4)` jobs; it must keep running when a shard fails (`if: always()`), so that a failed shard fails it instead of skipping it, which would let a release through. These jobs are real ones, never placeholders that always pass.
- No `qodana` token, no database: no release. Renew the secret (Maintainer commands) or bring the server back, then re-run the failed jobs. There is no skip and no emergency unblock for a release.
- CI runs on one of the maintainer's shared self-hosted runners, the one labelled `cla-ci` (`[self-hosted, Linux, X64, cla-ci]`), but only for a release tag or a run by hand: no pull request starts a job there. The fork-PR approval gate (`all_external_contributors`) stays on: a fork's pull request runs `codeql` only, after approval. Because merged code reaches the runner at the next release, read the WHOLE diff before you merge. Ports are random, free, loopback only, 32769-60999 (`yarn dev` and every test that listens pick one; the app's own default `PORT` 3000 for `yarn start` is the one recorded exception). Jobs have a timeout of at most 60 minutes (the one exception is `mutation`), no `container:` or `services:`, no git hooks, and keep all tool state under `$RUNNER_TEMP`. `release.yml`, `scorecard.yml` and `codeql.yml` (any file named like them) stay on `ubuntu-24.04`, as does the `qodana` job. `release.yml` holds the only write permissions of the workflows, in its job `publish`. The `postgres`, `postgres-parity` and `server-soak` jobs hold one secret on the shared runner, the connection string of the CI database role. Full policy and the checklist: [`docs/ci-runners.md`](docs/ci-runners.md); `yarn ci:runners` guards it.
- A job added to `ci.yml`, `integration.yml`, `candidate.yml` or `mutation.yml` gates every release at once, so add one only when it is stable: it passed on its last runs by hand, with no re-run for flakiness, and its slowest run is under 80% of its `timeout-minutes`. The evidence is the run URLs from `gh run list --workflow <file> --json databaseId,conclusion,createdAt,headBranch`. A job that fails for a non-code reason twice in 7 days is fixed or taken out by a commit that says which failures counted.
- If this protection changes, update this section in the same commit.

## Maintainer commands

Repository settings are not changed by a commit, so the maintainer runs these, with `gh` authenticated as an admin of `Axiumine/cla-gate`.

1. Read back the protection (the first command lists the rulesets of the repository, the second those of the organisation, the third the rules that hold `main`):

   ```sh
   gh api repos/Axiumine/cla-gate/rulesets --jq '.[] | {id, name, enforcement}'
   gh api orgs/Axiumine/rulesets --jq '.[] | {id, name, enforcement}'
   gh api repos/Axiumine/cla-gate/rules/branches/main
   gh api repos/Axiumine/cla-gate/branches/main/protection
   ```

   The last answer has no `required_status_checks` and no `required_pull_request_reviews`, `enforce_admins` on, `required_linear_history` on, `allow_force_pushes` and `allow_deletions` off.

2. The tag ruleset, if it has to be made again (organisation level, so it covers every repository; read its id with the second command above):

   ```sh
   gh api -X POST orgs/Axiumine/rulesets --input - <<'JSON'
   {"name": "v* tags: no deletion, no move", "target": "tag", "enforcement": "active", "bypass_actors": [],
    "conditions": {"ref_name": {"include": ["refs/tags/v*"], "exclude": []}, "repository_name": {"include": ["~ALL"], "exclude": []}},
    "rules": [{"type": "deletion"}, {"type": "non_fast_forward"}, {"type": "update"}]}
   JSON
   ```

3. A ruleset with a code scanning rule (tool CodeQL, alerts of level error and security alerts of severity high or higher block the merge), no bypass actors, active, on `main`. Read-back second:

   ```sh
   gh api -X POST repos/Axiumine/cla-gate/rulesets --input - <<'JSON'
   {"name": "CodeQL code scanning", "target": "branch", "enforcement": "active",
    "conditions": {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
    "rules": [{"type": "code_scanning", "parameters": {"code_scanning_tools": [
      {"tool": "CodeQL", "alerts_threshold": "errors", "security_alerts_threshold": "high_or_higher"}]}}]}
   JSON
   gh api repos/Axiumine/cla-gate/rulesets --jq '.[] | {id, name, enforcement}'
   ```

   It exists already; this is how to make it again. Lift it in an emergency with `gh api -X PUT repos/Axiumine/cla-gate/rulesets/<id> -f enforcement=disabled` (and back to `active` afterwards).
4. The environment `ci-postgres` allows `main` and the tags `v*` (read-back first, then the rule for the tags; the one for `main` is made the same way with `type=branch`):

   ```sh
   gh api repos/Axiumine/cla-gate/environments/ci-postgres/deployment-branch-policies --jq '.branch_policies[] | {name, type}'
   gh api -X POST repos/Axiumine/cla-gate/environments/ci-postgres/deployment-branch-policies -f name='v*' -f type=tag
   ```

   The secret: `gh secret set CI_DATABASE_URL --env ci-postgres` ([`docs/ci-runners.md`](docs/ci-runners.md#the-lan-postgresql-server)).
5. Renew `QODANA_TOKEN` (last renewed 2026-11-14) when the licence is renewed or the token changes: `gh secret set QODANA_TOKEN --repo Axiumine/cla-gate`. `release.yml` hands it to `candidate.yml`, and until it is renewed `qodana` is red and no release is published. The copy in the Dependabot secrets is no longer read: no pull request runs `qodana`.

**Never enable CodeQL default setup** (Settings, Code security) next to `codeql.yml`. GitHub then rejects the upload of the workflow ("CodeQL analyses from advanced configurations cannot be processed when the default setup is enabled"), so `codeql` goes red, and default setup skips fork pull requests. If it is on, switch it off before anything else.

## Licence and dependencies

**Licence: AGPL-3.0-only** (`LICENSE`; `package.json` `"license": "AGPL-3.0-only"`; every source file carries `// SPDX-License-Identifier: AGPL-3.0-only`). Every dependency must be AGPLv3-compatible (the same set as GPLv3: MIT, BSD, ISC, Apache-2.0, LGPL-3.0 and GPL-3.0 are fine; GPL-2.0-only is not); do not add incompatible licences (for example SSPL, BUSL, PolyForm, or Apache-1.x), and do not copy code from incompatible sources. AGPL section 13: the web UI must offer every network user the corresponding source (a visible link in the dashboard footer to the exact repository and commit). The web app's dependencies (E17, E18) are MIT, except `isbot` (Unlicense, public domain), `glob` and `path-scurry` (BlueOak-1.0.0, transitive of `@fastify/static`) and `axe-core` (MPL-2.0, test-only); all are compatible. The list with the reason for each is in [`docs/toolchain.md`](docs/toolchain.md).
