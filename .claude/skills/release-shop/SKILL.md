---
name: release-shop
description: Release workflow for the satyanarayanjewellery/shop repository - use when user requests a release, deployment, or says "release", "deploy", "push", or "get this live"
type: project
---

# Release Shop Skill

This skill guides Claude through a safe, validated release process for the shop repository.

## When to use

Trigger this skill when:
- User says "release", "deploy", "push", or "get this live"
- User asks to ship changes or go live
- User wants to make a release

## Steps

1. **Git status/diff review**
   - Run `git status` to see current state
   - Run `git diff` to view pending changes
   - Confirm the changes are intentional and complete

2. **Run tests**
   - Execute `npm test` to verify all tests pass
   - Stop immediately if any tests fail
   - Report test failures and wait for user instructions

3. **Version bump**
   - Run `npm run version:bump` to increment version numbers
   - This updates: package.json, index.html, admin files, and service workers

4. **Commit with clear message**
   - Stage the version bump changes
   - Commit with a descriptive message including Co-Authored-By attribution

5. **Push to main**
   - Ask user to confirm before pushing
   - Run `git push origin main` to deploy via GitHub Pages

6. **Verify with git log**
   - Run `git log --oneline -3` to confirm the commit is in history
   - Verify the deployment went live

## Safety Rules

- **NEVER push if tests fail** - always stop and report the failure
- **Ask for confirmation before pushing** - get explicit user approval
- Wait for user instructions if anything unexpected happens

## Why this works

This process ensures:
- All changes are tested before release
- Version numbers are properly incremented across all assets
- Deployment is intentional and confirmed
- Audit trail is maintained with proper commits

## How to apply

Simply invoke this skill when you need to release. Follow each step in order, and I'll handle the git commands and verification. If tests fail or anything unexpected happens, I'll stop and ask for your guidance before proceeding.