# Security policy

## Supported versions

There is no tagged release yet, so only `main` is supported. When releases start, the latest release and `main` are supported.

## Report a vulnerability

Report it privately through GitHub: <https://github.com/Axiumine/cla-gate/security/advisories/new> (the Security tab, "Report a vulnerability"). Only the repository's maintainers see the report.

Please do **not** open a public issue, pull request or discussion for a vulnerability, and do not post details anywhere public before a fix is out.

A good report says what is affected (file, route, version or commit), the impact, steps or a proof of concept to reproduce it, and, if you have one, a suggested fix. Leave real secrets, tokens and other people's personal data out of it.

## What to expect

- An acknowledgement within 7 days.
- A first assessment (accepted, needs more information, or not a vulnerability, with the reason) within 14 days.
- Updates in the private report while a fix is made. This is a single-maintainer project, so the time to a fix depends on severity and effort; a fix for a confirmed vulnerability of medium severity or higher is the first priority.
- A fixed version, then a published GitHub security advisory (with a CVE when it qualifies) that credits you, unless you prefer to stay anonymous.

## Scope

In scope: the code, the container image, the workflows and the documented configuration in this repository, including anything that weakens the rules in [`docs/security.md`](docs/security.md): authentication and sessions, tenant isolation, webhook verification, the immutability and erasure rules of the stored data, and secret handling.

Out of scope: GitHub itself, a deployment run by someone else and its settings, denial of service by sheer traffic volume, and findings that need a victim to give up their own credentials. A vulnerability in a dependency is welcome too, but if it cannot be reached through this service, report it to the dependency's maintainers first.

## Testing safely

Test against your own instance, never against an instance you do not own, and never read, change or keep another person's data.
