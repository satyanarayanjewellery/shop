# Automated app checks and security triage

The customer storefront and Admin Desk are checked on pull requests and pushes to `main`. **App Check Bot** reports the results of the existing `CI` and `Security` workflows; it doesn't run a second copy of the scanners. No install, AI key or browser token is required for checks and troubleshooting steps.

## Using the bot

- **On a PR:** when a check fails, the bot comments with the result, a link to the job or step, and a local reproduction command or scanner report to inspect. It updates its own comment on subsequent runs, including recovery, rather than adding a comment on every push. CI and Security have separate reports. An initially green run doesn't create a comment.
- **In Actions:** open **Actions → App Check Bot → a run → Summary** for the table of results and the link to the exact upstream attempt. Skipped and unreported checks are not passes. Main, scheduled and manual runs get a summary too. Forks, closed PRs and runs without one verifiable current PR get summaries only.
- **On demand:** use **Actions → CI → Run workflow** for app checks, or **Actions → Security → Run workflow** for security checks. The bot follows each completed run automatically **once its workflow is on the default branch** and Actions is enabled.
- **Locally:** run `npm run check` with Node 22 or newer; see below for individual commands. Local checks do not require network access or contact an AI provider.

### Optional AI debugging notes

To add a short AI triage note on failures, create the **Actions repository secret** `APP_CHECK_OPENAI_KEY` under **Settings → Secrets and variables → Actions**. Calls use your OpenAI quota. Use a dedicated project key and set usage alerts; don't put it in the PWA, source tree, a PR or chat. The default Chat Completions model is `gpt-4.1-mini`; optionally set the repository **variable** `APP_CHECK_MODEL` to another compatible model your project can use. Remove the secret to turn inference off.

At most one bounded request is made per report, only for a failed same-repository run with a recognized failed check. Only fixed check labels and their built-in troubleshooting instructions go into the prompt. No source, logs, diffs, artifacts, PR text, branch names, shop data or credential values are included. A missing key, quota error or model timeout leaves the normal report intact. Model text is advisory: it cannot change a check result, execute commands, edit code or merge a PR.

The reporter runs trusted **default-branch** code on `workflow_run`. It reads job/step metadata for the completed attempt, never checks out the triggering revision or downloads its artifacts, and has no contents-write permission. PR write access is only used for its status comment. The original CI/security jobs remain the source of truth for branch protection.

## What runs automatically

| Check | Workflow | When | What to inspect |
| --- | --- | --- | --- |
| Version sync, PR version gate, script/JSON syntax and full Node test suite | `ci.yml` | PRs, pushes to `main`, manual (version gate: PR only) | Functional regressions, broken scripts or JSON in either PWA, version/cache drift |
| CodeQL static analysis (`security-extended`) | `security.yml` | PRs, pushes to `main`, weekly, manual | Security → Code scanning for findings and, where available, Copilot Autofix suggestions |
| Secret scanning (gitleaks) | `security.yml` | Same as CodeQL | Committed credentials in git history; see the `gitleaks-report` SARIF artifact and code-scanning alerts |
| Security regression tests | `security.yml` | Same as CodeQL | Token verification and storage, session handling, escaping and service-worker caching |
| Existing passive OWASP ZAP baseline | `security.yml` | Pushes to `main`, weekly (Mon 09:00 IST), manual; skipped on PRs | `zap-baseline-reports` artifact for the deployed customer and admin pages |
| App Check Bot | `app-check-bot.yml` | After CI or Security completes | Run summary; on a current same-repo PR, failure/recovery comment |
| Dependabot | `dependabot.yml` | Weekly (Mon 05:30 and 17:30 IST, 7-day cooldown) | Outdated/vulnerable SHA-pinned GitHub Actions, split into minor/patch and major groups |
| Dependabot Triage & Auto-Merge | `dependabot-auto-merge.yml` | Dependabot PRs | Auto-approves workflow-only minor/patch PRs (and enables squash auto-merge if repo allows it); flags major updates for manual review |
| Release Bot | `release-bot.yml` | Pushes to `main`, manual | Creates a tagged GitHub Release (`vX.Y.Z`) with Customer/Admin PWA & Service Worker cache details whenever a new version lands on `main` |
| PR Area Labeler | `pr-labeler.yml` | PRs | Auto-applies area labels (`customer-pwa`, `admin-pwa`, `catalog`, `tests`, `documentation`, `github_actions`) from changed files |
| Site & Asset Audit Bot | `site-audit-bot.yml` | PRs, pushes to `main`, weekly, manual | Verifies local assets/icons/catalog media/doc links, runs headless Chrome smoke checks on both PWAs, and checks pinned CLI tooling (`gitleaks`) |

A green scanner job means the tool completed, not that the site is vulnerability-free. Inspect the Security tab and the **Security workflow's** artifacts for actual findings. A gitleaks detection fails its own scan step. No scanner log or matched value is copied into bot comments or AI notes. `.gitleaks.toml` allowlists browser-storage key *names*, not credentials.

For line-by-line review **in addition to** these reports, you can request a GitHub Copilot review on a PR, install [CodeRabbit](https://github.com/apps/coderabbitai), or ask an Arena agent to audit a specific area. None of these integrations is required by the bot.

## Running checks locally

```bash
npm run check              # version sync, +1 bump gate, syntax for both apps, and all tests
npm run check:syntax       # classic JS, service workers, JSON-LD, manifests and catalog JSON; no execution
npm test                   # all Node regression tests, including bot tests with mocked APIs
npm run test:security      # just the app security, session and service-worker suites
npm run version:verify     # check customer/admin version labels
```

`npm run check` measures the bump gate against your local `origin/main`, so fetch first. To run only the gate, use `node scripts/bump-version.mjs --check-updated origin/main` (replace `main` if needed). See [AGENTS.md](AGENTS.md) before bumping versions. If gitleaks is installed, `gitleaks detect --source . --no-banner --redact` runs the history check locally.

## Admin token hygiene

The Admin Desk's GitHub token is unrelated to this bot. Use a fine-grained PAT scoped to `satyanarayanjewellery/shop` with **Contents: Read and write**, set a short expiry, and use session-only storage on shared devices. Never supply this token as the AI key.
