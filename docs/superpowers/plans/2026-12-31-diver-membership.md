# Diver membership implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal** Give verified divers personal access immediately and review affiliations and claims separately.

**Architecture** Keep role grants transactional. Centralise membership decisions and reuse them after a destination is created. Grant club administration only after a separate verified claim.

**Tech Stack** Node 22, PostgreSQL, Express, Vue, node:test, and Playwright.

**Spec** [Approved design](../specs/2026-12-31-diver-membership-design.md)

## Global Constraints

Preserve the junior, guardian, audit, and session safeguards in AGENTS.md. Keep existing event representation intact. Use isolated test data. Review each phase before continuing.

## Review Focus

- A repeated verification produces only one grant.
- A previously rejected request stays rejected.
- A spectator cannot bypass membership review.
- A transfer filed under the old policy needs renewed consent.
- A duplicate destination or claim cannot displace an administrator.

### 1. Automatic access

- [ ] In test/integration.test.js reproduce the pending Diver task and assert immediate approval, no reviewer task, a single audited grant after repeated verification, and no change to rejected history.
- [ ] In routes/auth.js and routes/users.js share the automatic grant with migration 116. Exclude Diver from lib/role-requests.js review lists, email, and manual decisions. Update registration, profile, welcome, and guide messaging.
- [ ] Run the focused node:test suite and browser role workflow, check for zero failures, commit, and review.

### 2. Membership and transfers

- [ ] Exercise registration as a spectator, pending diver access, missing administrators, new and old transfer consent, and independent club decisions in integration tests.
- [ ] Add migration 117 and centralise membership policy in lib/membership.js. Integrate with routes/auth.js, routes/club-changes.js, session permissions, entries, notices, and settings. Resolve the destination before changing affiliation. Keep a personal account usable while approval is pending.
- [ ] Add settings and destination controls to the Vue app, including status and cancellation. Run membership API and browser tests, commit, and review.

### 3. Directory and claims

- [ ] Test duplicate creation, reviewer order and scope, and seat grant and revocation.
- [ ] Add migration 118 and routes for missing destinations and unmanaged club claims. Reuse membership policy after creation. Include forms, review queues, and status in Vue.
- [ ] Verify API and browser behaviour, commit, and review. Run npm run verify:local, npm test, and npx playwright test against the test database. Submit through a PR only when green.
