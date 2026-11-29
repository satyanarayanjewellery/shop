# Automated Bug & Security Testing

This repo runs layered, automated checks on every pull request and every push
to `main`, plus a weekly deep scan. No manual steps are required once merged.

## What runs automatically

| Check | Workflow | When | What it catches |
| --- | --- | --- | --- |
| Full test suite (82+ tests) + version sync | `ci.yml` | Every PR, push to `main` | Functional regressions, broken inline scripts, version drift |
| **CodeQL static analysis** (`security-extended`) | `security.yml` | Every PR, push to `main`, weekly | XSS, injection, insecure randomness, tainted data flow — including the inline `<script>` code inside `index.html` and `admin/index.html` |
| **Secret scanning** (gitleaks) | `security.yml` | Every PR, push to `main`, weekly | GitHub PATs / API keys / private keys committed anywhere in git history |
| **Security regression tests** | `security.yml` | Every PR, push to `main`, weekly | Token-verification bypasses, PAT prefill/lock leaks, escaping regressions, session baseline |
| **OWASP ZAP baseline** of the live site | `security.yml` | Push to `main`, weekly (Mon 09:00 IST), manual | Missing security headers, cookie flags, information leaks on the deployed storefront **and** admin desk |
| **Dependabot** | `dependabot.yml` | Weekly | Outdated/vulnerable GitHub Actions |

## Where results appear

- **PR checks** — every pull request shows `CI` and `Security` checks; a failing
  security test or a leaked secret blocks the PR.
- **Security tab → Code scanning** — CodeQL and gitleaks alerts, with data-flow
  traces. On this public repo, **Copilot Autofix** attaches an AI-generated fix
  suggestion to each CodeQL alert: open the alert and click *Generate fix*.
- **Actions → Security → latest run → Artifacts** — `zap-baseline-reports`
  contains HTML reports for the customer storefront and the admin desk;
  `gitleaks-report` contains the raw SARIF secret-scan results.

`.gitleaks.toml` allowlists the app's browser-storage key *names* (e.g.
`sj_product_admin_gh_token_v1`) — they are public identifiers, not credentials.
Real tokens never match that allowlist pattern. If a scan ever does fail on a
PR, the workflow automatically posts the **redacted** findings as a PR comment
so you can see the rule, file, line, and commit without exposing the value.

## Adding AI code review on pull requests (optional, recommended)

The scanners above are deterministic. For an AI reviewer that reads each PR
like a human and comments on bugs, logic errors, and security smells:

1. **CodeRabbit** — free for public repos. Install the GitHub App from
   <https://github.com/apps/coderabbitai>, grant it access to this repo, and it
   automatically reviews every PR. No config needed.
2. **GitHub Copilot code review** — if you have a Copilot subscription, open a
   PR and add **Copilot** as a reviewer (Reviewers menu). It posts inline
   AI review comments.
3. **Arena agent audits** — ask the Arena agent on any branch: *"run a security
   audit of the admin auth flow"* (or any area). It reads the code, runs the
   suites, and reports findings with fixes.

## Running the checks locally

```bash
npm test                                        # full suite
node --test test/security-and-bugs.test.mjs     # security regressions only
node --test test/session-baseline.test.mjs      # session handling only

# Secret scan (same engine CI uses)
curl -sSfL https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_linux_x64.tar.gz | tar -xz gitleaks
./gitleaks detect --source . --no-banner --redact
```

## Admin token hygiene (app-specific)

The Admin Desk authenticates with a GitHub Personal Access Token stored in the
browser. Keep the blast radius small:

- Use a **fine-grained PAT** scoped to `satyanarayanjewellery/shop` only, with
  **Contents: Read and write** as the sole permission.
- Set an expiry (90 days or less) and rotate it.
- Prefer the "session only" option (no *Remember*) on shared devices — the app
  already clears tokens on lock/revocation, and the security tests enforce it.

## Triggering a scan on demand

GitHub → **Actions → Security → Run workflow** runs CodeQL, gitleaks, the
security suites, and the live-site ZAP scan immediately.
