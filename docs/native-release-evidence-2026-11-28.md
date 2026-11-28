# Native release evidence: 1.3.1 (9), 28 November 2026

Version **1.3.1 (build 9)** is a fixes-only release. The native apps bundle
their own copy of the SPA, so the app-side fixes merged since 1.3 (8) only
reach phones through a new store build:

- cached API reads stay with the session that asked for them, and the old
  anonymous cache entries are dropped when the cache opens;
- the offline queue only sends for the account that queued it;
- native requests recover after a failed cookie clean-up;
- a schedule reflow confirmed against stale times is refused.

Both packages were built on the mac-mini from `main` at `c6d665fa` (the merge
of the version bump, PR #136) with
`VITE_NATIVE_API_ORIGIN=https://divinghq.app npm run native:sync`. The backend
was already on the matching code: production was deployed at `40d24f9`
(schema 110) the same evening, before either upload.

## Packages

| Package | Path on the mini | SHA-256 |
|---|---|---|
| iOS | `/Volumes/Storage/DivingHQ-releases/1.3.1-9/ios/App.ipa` | `bdb3ca2533222d67e33de981ea0dd7ff8c418bb3003c55cf9a83a25e5aa6e5bf` |
| Android | `/Volumes/Storage/DivingHQ-releases/1.3.1-9/android/DivingHQ-1.3.1-9.aab` | `ef794155d5d66d4ddf8907818073d6550be93e66dedf7c1692ca77f8e524dec2` |

Build, upload and readback logs are in `verification/` beside them. The
release volume was empty when this release started, so the 1.0 to 1.3 folders
earlier notes point at are no longer there.

Checks on the packages:

- IPA: `CFBundleShortVersionString 1.3.1`, `CFBundleVersion 9`,
  `ITSAppUsesNonExemptEncryption false`; signed by Apple Distribution, team
  `6MY34D5RKG`, with `aps-environment` and `applinks:divinghq.app`; embedded
  profile `DivingHQ App Store Native`. Exported with
  `ios/ExportOptions-AppStore.plist`.
- AAB: `jarsigner -verify` passes, signer `CN=DivingHQ Upload`; Play read the
  upload back as versionCode 9.
- Both: `index.html` and the asset list are identical to the `dist-native/`
  bundle built for this release, the shell carries `https://divinghq.app` and
  no local origin, and there is no `server.url` wrapper.

The archive and export ran in the desktop session on the mini, so the login
keychain was unlocked and the LaunchAgent workaround from the 17 October note
wasn't needed.

No simulator or device run was done for this build. The changes are covered by
the web suites (1,719 Node and integration tests, 465 Playwright, all passing
on the commit before the version bump); nothing here is evidence of a
store-installed 1.3.1 on a physical device.

## Google Play

Uploaded through the Play Developer API with the same stdlib publisher as
1.3 (8) (`verification/play_publisher_divinghq.py`, keyless gcloud
impersonation of the `play-publish@…` service account). A `--dry-run` validated
the edit first. The real edit set the production track to one release,
**1.3.1 (9)**, status `completed`, with the `en-AU` notes below, and committed
at **09:37 UTC on 28 November 2026**. Track readback:
`production completed 1.3.1 (9) codes=['9']`. Before this, production held
1.3 (8). Managed publishing is off, so it goes live when Google's review
passes. No listing, pricing, audience or declaration was changed.

## Apple

The first attempts failed: every App Store Connect API call, `altool`
included, answered 403 `REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED` until the
account holder accepted a pending agreement. The block cleared a few minutes
after that, one endpoint at a time.

- Upload: `xcrun altool --upload-app`, delivery
  `045c9799-9463-40c4-b0ab-a376ab4059f0`, finished 09:49 UTC. The build with
  the same id processed as **VALID**, version 1.3.1 build 9.
- App Store version **1.3.1** (`e67d6380-d9a5-4276-82ac-045a62952884`) was
  created with release type AFTER_APPROVAL. The description, keywords, URLs,
  promotional text and review details came across from 1.3 on their own; only
  What's New was set.
- Review submission `557723a1-dfd1-490d-a104-bc888e419ab5`, submitted at
  **09:52 UTC on 28 November 2026**. Readback: app store state
  **WAITING_FOR_REVIEW**. Version 1.3 (8) was READY_FOR_SALE at the time, so
  nothing had to be cancelled.

## Release notes used on both stores

> Fixes for shared devices and patchy connections. Pages saved for offline use
> now stay with the account that loaded them. Scores and changes queued while
> offline are only sent for the account that queued them. The app recovers
> properly if signing out is interrupted. A schedule change confirmed against
> out-of-date times is refused so it can be reviewed again.

## Still open

- Both reviews are pending.
- If the App Store Connect API starts answering 403 again, look for a new
  agreement under Business in App Store Connect and on the developer account
  page before anything else.
