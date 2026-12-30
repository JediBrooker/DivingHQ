# DivingHQ Privacy Policy

Last updated 31 December 2026

This policy explains what DivingHQ collects, why, who can see it, how long it's kept, and how to get it removed. It covers the hosted service at [divinghq.app](https://divinghq.app) and the DivingHQ iOS and Android apps that connect to it.

## 1. The short version

DivingHQ uses accounts, dive lists, scores, and judging assignments to run meets. We don't sell your data, run ads, or track you across other websites.

Three things are worth knowing up front:

- Live scoreboards show names and clubs. Both stay visible after the event unless hidden. Earlier results keep their existing permissions.
- **Your club's data can come under a federation later.** A club can start on DivingHQ before its national federation or state body does. If that body later joins and its claim is approved, its administrators can see and manage the accounts of members of clubs in its area. See §6.
- **You control your information.** Open Privacy and public results in your profile to hide your name, ask for a copy, fix a mistake, or request deletion. You can also contact us without an account.

## 2. Who we are

DivingHQ is operated by **DivingHQ (divinghq.app)**.

- Website: [https://divinghq.app](https://divinghq.app)
- Privacy and support contact: [support@divinghq.app](mailto:support@divinghq.app)

When you use DivingHQ through a club, a state or regional body, a federation or a meet host, that organisation is also responsible for how it uses your data for its own members and events. DivingHQ provides the software and runs the service; the organisation runs its meets and decides who holds which role.

## 3. Data map

A summary of every kind of data DivingHQ stores. Detail follows in §4 and §6.

| Data | Where it comes from | Who can see it | How long we keep it |
|---|---|---|---|
| Account (username, full name, email, password hash, country, club, state or region) | You, at sign-up | You; your club's admins; your region's admins; your federation's admins once there is one (§6) | Until you delete the account |
| Competition details (date of birth, gender, nationality) | You or an authorised adult or administrator | You and authorised organisers for eligibility checks | Until account deletion |
| Junior profiles for divers under 13 (name, date of birth, gender, club; who added it, who agreed and when) | A parent, coach or club admin (§9) | The child's linked parents, linked coaches, their club's and region's admins, the federation's admins (§6) | Until it's deleted or handed over to the diver at 13 (§9) |
| Role requests (the role you asked for and your note) | You | The admins who review them (§6) | Until you delete the account |
| Dive lists and pairings | You or your coach | You, your coach, organisers, and public viewers subject to §6 | Retained with event results under §7 |
| Scores, rankings, and judging history | Judges and officials | Public subject to §6 | Retained for results and disputes under §7 |
| Publication decisions and privacy requests | You or your guardian | You, linked guardians where applicable, and authorised staff | Decisions for two years after the last choice per event. Requests for one year after closure |
| Game high scores | Optional submission after a final | Public top ten by event and period with initials or a nickname. Administrators review reports. This browser holds a removal key. We store its hash separately from accounts | We keep the best score per tag until replaced or removed. We discard the replay after verification |
| Name, destination, region, and supporting information | You | The applicant, the reviewing administrators, and DivingHQ | Until you delete the account |
| Club and federation membership applications, destinations, decisions, and optional notes | You and the administrators reviewing the application | You and the receiving administrators. The outgoing federation is notified when a transfer completes. | Until account deletion, subject to audit retention |
| Claims (the body's name, website, votes and objection reasons) | The body applying, and the clubs or regions voting | The claimant, the voters, the deciding admins, DivingHQ | Kept as the record of who runs an account |
| Two-factor secret and recovery codes (hashed) | You, at 2FA setup | Only used at sign-in | Until you turn 2FA off or delete the account |
| Notifications and browser push subscriptions | Your browser and the app | Only you | Until you revoke them or delete the account |
| Native push device and installation records | The iOS or Android app when notifications are enabled | DivingHQ operations; Apple/Google receive the token needed for delivery | Delivery stops on revocation, expiry or deletion; device records have no automatic purge schedule (§4) |
| Audit log of privileged actions | The server, on every privileged action | Admins of the organisation concerned | **30 days**, then purged |
| Security logs (IP address, user agent, sign-in attempts) | The server | DivingHQ operations | 30 days |

**Where DivingHQ runs.** The application and its database run on servers operated by DivingHQ. Every request to divinghq.app reaches them through Cloudflare, which handles the encrypted connection and protects the service from abuse (see §6). We keep database backups so we can recover from a failure: a nightly copy on our own servers, kept for two weeks, and an encrypted copy of it stored with Cloudflare R2, kept for about five weeks. The off-site copies are encrypted before they leave our servers, and Cloudflare is never given the key, so it can't read them. Backups are access-restricted and used for nothing else. Data you delete can remain in a backup until that backup expires, at most about five weeks later.

## 4. What we collect in detail

### Account

When you sign up: **username, full name, email address, password** (stored as a bcrypt hash, never readable), **country**, and your **club** and **state or region** if you pick or create one. If you ask for a role (diver, judge, referee), we store the request and any note you add.

Set later:

- **Competition details** include your date of birth, gender, and nationality. We require a birth date for event entry. Contact your organiser to correct it.
- **Two-factor authentication**: a TOTP secret and bcrypt-hashed recovery codes. You see the codes once at setup; we only keep their hashes.
- **Language preference**: one of the 26 supported languages.
- **Dashboard widgets**: which analytics panels you've pinned.

You can update your name, email, password and 2FA from your profile page.

### Competition data

- **Dive lists**: the dives you (or your coach) entered for each event.
- **Scores**: every judge's score for every dive you performed, and the resulting points.
- **Rankings, results, dive-offs and score corrections** for every meet you took part in.
- **Representation**: what you represented at each meet (your club, state or country, depending on the meet's "Divers represent" setting). It's saved on your entry when you enter, so results don't change if you move club later.
- **Judging assignments**: if you're a judge, which events you sat on and in which panel position.
- **Synchro pairings**: who your partner was for each synchro event.

### Server logs

Like every web service, we record IP addresses, user agents, timestamps and request paths so we can debug, secure and operate the service. Failed sign-ins, rate-limit trips and privileged actions (score corrections, withdrawals, role grants, suspensions) are logged.

### Email

We send service email only: confirming your address, password resets, email changes, role decisions, claim notices, and meet notices for events you're entered in. We don't send marketing email.

### Push notifications

If you turn on push notifications (for example a coach's "your diver is up next" alert), your browser gives us an endpoint URL and a pair of keys. The endpoint belongs to your browser's push service (Google for Chrome and Edge, Mozilla for Firefox, Apple for Safari). Every payload is encrypted, so the push service relays it without seeing the content.

The iOS app uses Apple Push Notification service (APNs); Android uses Firebase Cloud Messaging (FCM). If you enable app notifications, we store the provider-issued device token, a random installation identifier, your account association, notification preference, session expiry and delivery diagnostics. Apple or Google receives the device token, a generic DivingHQ alert and a notification identifier. App notifications contain no meet, account or message details on the lock screen; the app fetches those details securely after you open it and sign in. These native payloads use encrypted connections but are visible to the delivery provider; browser Web Push encryption is different.

You can enable, disable or test notifications in Settings, or change permission in device settings. Signing out disables that installation and removes notifications already in its notification centre; if offline, server cleanup is retried when connected. An alert already queued at Apple or Google can still arrive, but contains only the generic text. Tokens also stop being used when the account session expires, is revoked or the account is suspended. Deleting an account stops notification delivery through account and session checks, but native device records can remain in the database, including the device token, installation ID, former account association and delivery diagnostics. These records currently have no automatic expiry or purge schedule; contact support to request their removal. A separate hash of the installation's revoke-only key and revision is retained to reject delayed registration requests; it cannot access your account or messages.

### Payments (not switched on yet)

DivingHQ can take payments (entry fees, memberships, fines) through **Stripe**, but payments are switched off on the hosted service today. When they're switched on, Stripe collects and processes card details directly. We never see or store card numbers; we keep a record of each payment (amount, currency, status and Stripe's reference). We'll update this policy before payments go live.

### Browser and app storage

DivingHQ keeps a few things in your browser or the app’s embedded browser:

| Storage | Name | Purpose |
|---|---|---|
| Cookie (httpOnly) | `dhq_session` | Keeps you signed in until you sign out, including after you close the browser. It's renewed while you use DivingHQ and expires after 90 days without use. Unreadable by scripts on the page |
| sessionStorage | `dhq_identity`, `profile.claim.seen` | Who's signed in on this tab, so a refresh on bad venue Wi-Fi doesn't sign you out; whether you've already dismissed the "claim past results" prompt |
| localStorage | `locale`, `dhq-theme`, `dhq-sidebar` | Language, light or dark theme, sidebar collapsed or not |
| localStorage | `sb_sort_by`, `dashboard.activeTab.v1`, `setup.wizard*` | Scoreboard sort order, last dashboard tab, first-run wizard state |
| localStorage | `dr_tour_seen_*`, `scheduler.*`, `dr_control_auto_advance_seconds*` | Which role tours you've already seen, the scheduler's drawer settings, the Control Room's auto-advance delay |
| localStorage | `divinghq.records.last_book`, `dashboard.gettingStarted.*` | The record book you last opened, so the records page reopens it; which parts of a club admin's "Get started" panel you've hidden or opened (stored per account, so the name includes your user ID, and not cleared when you sign out) |
| localStorage | `divinghq.game.arcade`, `divinghq.game.competition` | Arcade finals and full competitions each save their own dive list, scores, and replay inputs in this browser until you start another game in that mode |
| localStorage | `divinghq.game.removal.*` | Delete scores from the same browser. If you clear its data, contact support for removal |
| IndexedDB | `dive-recorder-cache` | Copies of recent pages so the app works offline. Kept per user and cleared when you sign out |
| IndexedDB | `divinghq-outbox` | Scores and other meet-day actions waiting to be sent while offline |
| Native Preferences | `divinghq.native-push.v1` | Random installation ID, notification opt-in, account ID and a revoke-only key that can disable delivery but cannot read data or sign in; pending offline cleanup survives app restart |
| Service worker cache | `divinghq-shell-*` | The app's own code and assets, so it opens offline once installed |

The iOS and Android apps keep the same sign-in cookie in the device's app cookie
storage. Like the website's, it survives closing and reopening the app, is
renewed while you use the app and expires after 90 days without use. Signing
out clears the app cookie storage and the per-user page cache. The
apps also keep the offline queue and interface preferences listed above. Their
code is bundled with the installation rather than stored by a browser service
worker.

When you export a PDF, CSV or calendar file, the app temporarily writes it to its
private cache so the operating system can offer Save or Share. These temporary
files are removed at the next app launch or account change, and after one hour
while the app is running. Files you explicitly save or share outside DivingHQ
remain in the destination you choose. Shared page links use the public DivingHQ
address and never contain your sign-in cookie.

Native notification delivery requires device permission and configured Apple or Google delivery credentials. Settings displays whether delivery is available for the installed build. Notices also arrive inside the app while it is open and connected. The test builds use the same hosted accounts and competition data as the website.

No third-party cookies, no analytics scripts, no ad pixels.

### What we deliberately don't collect

DivingHQ isn't designed for medical records, government identity numbers, payment card details or biometric data. Please don't type any of that into free-text fields (role-request notes, score-correction reasons, withdrawal reasons, objection reasons). Those fields are stored as written.

## 5. How we use it, and why we're allowed to

We use the data above to:

- run your account: sign-in, password reset, email confirmation, 2FA (**to provide the service you signed up for**);
- run meets: events, dive lists, judging panels, scoring, results and archives (**to provide the service**, for you and for the organisations running the meets);
- calculate scores and publish competition results subject to the choices in §6, so participants can check their performance and standings,
- send the service emails and push notifications described in §4 (**to provide the service**; push only with your **consent**, which you can withdraw in browser or app settings);
- produce PDFs and CSV exports (programmes, start lists, score sheets, results);
- give divers, coaches and judges their analytics dashboards;
- keep an audit trail of privileged actions for disputes and integrity (**legitimate interest**);
- protect the service against abuse, fraud and unauthorised access, and debug and improve it (**legitimate interest**).

We don't sell data, run ads, or share data with anyone for advertising or profiling.

### Decisions made with software

DivingHQ automatically checks date of birth, role, and account status to control access. It checks entry details, date of birth, gender, and event rules to accept or block entries. It uses your dive list, difficulty, and judges’ marks to calculate points and rankings. These rankings help officials decide who progresses to the next round. Ask the organiser or contact support for a human review.

## 6. Who else sees your data

### People in your sport

Access follows the structure of your sport on DivingHQ. Each admin controls their own level and the levels beneath it, never sideways.

- **Club admins** see their own club's members: names, usernames and role requests. They run their club's meets and approve their members' role requests.
- **Region admins** (a state, province or home nation body) see the same for every club in their region, and run the region's meets.
- **Federation admins** see and manage the accounts of everyone in their country's organisation on DivingHQ: names, usernames, email addresses, clubs, regions, roles, competition details, account status and competition entries. They approve role requests, appoint club admins, and can suspend accounts. They can also read the audit log for their organisation.
- **Meet organisers and officials** see what they need to run a meet: entries, dive lists and scores for their events.
- **Coaches** see the profiles and analytics of divers they're linked to as a coach.
- **Guardian link requests** (a parent or guardian asking to pay on a child's behalf) go to whoever approves them: the federation's admins, or, where the clubs run the country, the admins of the child's club (or of its region, or DivingHQ if the club has nobody to ask). They see the parent's name and username and the child's name, club and age. Club and region admins get the child's age, not their date of birth, and never decide a request they're part of.

### Clubs that join before their federation (claims)

A club can start on DivingHQ before its national federation or state body is here. Until one arrives, the country's account is "unclaimed" and each club runs its own meets.

If that federation or state body later joins, it applies to run the country or region on DivingHQ. This is called a **claim**. Here is what happens:

- **The clubs are told.** When a claim opens, the club admins it affects are notified by email and in the app, with the body's name, its website, and whether the applicant's email address is on that website's domain.
- **The clubs decide.** Where enough clubs are eligible, the clubs in that country or region vote (for a national claim, the state bodies already on DivingHQ may vote instead). Any single objection sends the claim to DivingHQ for a decision, together with the reason given. Where there aren't enough eligible voters, DivingHQ reviews the claim itself. A state body's claim in a country whose federation is already on DivingHQ is decided by that federation.
- **What an approved body can see.** Once a claim is approved, the body's administrators become the federation admins (for a country) or region admins (for a state or region) described above. For a country, that means they can see and manage the accounts of members of every club in that country, including names, usernames, email addresses, clubs, roles and competition entries, and they can approve role requests and appoint club admins. For a region, it's the same for the clubs in that region. Club admins keep seeing their own members as before.
- **Nothing is copied or moved.** Your data stays where it is. The body gets access to the account your club is already in, and your club's history (meets, results, records) stays with it.
- **The clubs hear the result.** When a claim is approved, the club admins in its area are told who now runs it.
- **Revocation.** DivingHQ can revoke an approved claim at any time, for example if a body turns out not to be who it said it was. Revoking returns the country or region to unclaimed. It also removes the admin access the claim granted and the access handed out under it: federation admin, meet manager and referee roles, club and region admins appointed since the approval, and event-manager seats those people gave out. A club founder keeps admin of their own club. For a country, state-body claims the federation approved are revoked with it; a state body whose claim DivingHQ or the clubs approved keeps it. Other roles the body approved, such as judge, coach or diver, stay in place. Everyone who loses access is told, and the body's actions stay in the audit log for the normal 30 days.

If you think a claim affecting your club is wrong, reply to the claim email or write to [support@divinghq.app](mailto:support@divinghq.app).

### The public

Live scoreboards show names and clubs. Both stay visible after the event unless hidden. Earlier results keep their existing permissions.

Under-18s and their linked adult guardians can replace names with event codes in all completed events. Live scores are unaffected.

Medals still count towards the country, state, or club total when a name is hidden. In small events, this may help people recognise a diver.

We keep this setting until you change it. Scoreboards never link to children’s profiles. If a diver’s age is unknown, we hide their name and club.

Safety blocks and withdrawals still apply. People may have saved copies.

You can hide your name across events in your profile. Contact support to reverse this. Hiding a name changes future views. We cannot recall copies people have already saved or shared.

### DivingHQ

DivingHQ operations staff see what's needed to keep the service running: logs, errors, and your messages if you contact us. System administrators can see across every organisation to review claims, handle support requests and investigate abuse.

### Service providers

These providers process data for us, only to run the service:

| Provider | What for | What they see |
|---|---|---|
| Cloudflare | Every request to divinghq.app passes through Cloudflare (encrypted connection, abuse protection) | Your IP address, browser details and the pages you request |
| Cloudflare Email Sending | Delivering our service emails | Your name, email address and the email's content |
| Cloudflare R2 | Storing encrypted copies of our database backups | Nothing it can read: the backups are encrypted before upload and Cloudflare doesn't have the key |
| Google Fonts | The typefaces the pages use (IBM Plex Sans, DM Mono), loaded from Google's servers | Your IP address and browser details when your browser fetches the fonts |
| Apple APNs / Google FCM (native apps) | Delivering app notifications you turn on | Device token, generic alert and notification identifier; no notification details |
| Your browser's push service (Google, Mozilla or Apple) | Delivering push notifications you turned on | An encrypted payload it can't read |
| Stripe (only once payments are switched on) | Taking payments | What you enter on Stripe's payment page |

Cloudflare and Google operate worldwide, so this data may be processed outside your country.

**Translation tooling** (used to keep the app's interface in 26 languages) processes only the app's own English interface text, never user data or competition records.

We don't use third-party analytics or marketing tools.

## 7. Deleting your account

You can delete your account from **Profile → Delete account**. We ask for your password first.

If you're the only administrator left in your federation, we ask you to appoint another one first, so the federation isn't left with nobody who can run it. If there's nobody to hand it to, write to us at [support@divinghq.app](mailto:support@divinghq.app): we can take the administrator role off your account, and then you can delete it as usual.

**What we delete, straight away:**

- The login itself: password, email address, 2FA secret and recovery codes.
- Personal details and settings: date of birth, gender, nationality, language, dashboard layout and browser push subscriptions. Native push delivery stops; retained device records are described in §4.
- Anything that links your *account* to other people: roles, coach links, guardian links, role requests, club change or transfer requests still open (they're closed), club and region admin roles, any claim you made that's still being decided (it's withdrawn), and your public profile address (so `/profile/<you>` stops working).
- Every active session, on every device. You're signed out immediately.

**What stays, and why:**

- We remove your name from the account and hide it on results. Scores, entries, representation snapshots, and an internal reference remain for competition history and disputes. These can still identify someone in context. Contact us to request destruction of specific information, including on older records.
- **Audit log entries** of privileged actions you took (for example score corrections you signed off as a referee). Kept for dispute and integrity reasons, then purged on the normal 30-day cycle.

**Returning adults**

For up to 30 days after deletion, an adult whose results were not hidden can claim previous entries with the same name, verified email, and organisation. We store a coded match for this purpose. Claiming can also transfer team places, memberships, accreditations, and payment history. Contact support about other cases.

**If a result needs removing completely** (safeguarding, child protection, a court order, mistaken identity), contact the club or federation that ran the event, and us at [support@divinghq.app](mailto:support@divinghq.app). We'll work with the organisation that ran it.

## 8. Security

- Passwords are stored with bcrypt and are never readable.
- Administrators, event and meet managers, and referees must enrol an authenticator app. Save your one-time recovery codes privately.
- All traffic is encrypted (HTTPS).
- An HttpOnly cookie holds your session. Changing your password, suspension, and account deletion end active sessions. Changes to roles update access.
- Rate limits on sign-in, password reset and bulk actions.
- A strict Content Security Policy: no third-party scripts and no inline JavaScript.
- An audit log of every privileged action.

No service can promise perfect security. Use a strong password, turn on 2FA, and tell us at [support@divinghq.app](mailto:support@divinghq.app) if you think someone has got into your account.

## 9. Children and teenagers

DivingHQ’s website and mobile apps are intended for direct use by people aged **13 and older**. Children under 13 must not create an account or sign in using another person’s account. New account registration requires a declaration that the person registering is at least 13. We do not collect a date of birth just for this declaration, and it is not verified proof of age. Where an existing competition profile’s date of birth shows that someone is under 13, direct account access is restricted; the competition record is retained.

Parents, guardians, coaches and authorised officials may use their own authorised accounts to manage younger competitors’ entries and results. This does not remove the organiser’s responsibility to establish a lawful basis and obtain any required parental permission before collecting or publishing a child’s information. A guardian link in DivingHQ is not a record of verified parental consent.

**Junior profiles.** A diver under 13 can compete through a junior profile, which a parent, a coach or a club admin adds for them. It holds the child’s name, date of birth, gender and club, and nothing to sign in with: no email address, no password, no photo. Whoever adds it confirms that they are the child’s parent or guardian, or that a parent or guardian has agreed; we record who confirmed it and when. That confirmation is a declaration, not verified consent. A junior profile can’t be used until someone who confirms that club’s divers (the club’s or region’s admins, or the federation’s admins) has checked it; one they turn down is deleted.

Only the person who hid the name or the adult diver can restore it.

**Earlier events**

A linked adult guardian with parental responsibility can give permission to show a child’s name for one event before age 15. From 15, the diver decides. Permission lasts up to a year and a guardian’s permission ends at 15 or when the link ends. You or a linked guardian can withdraw through Privacy and public results. You can ask us for help at any age.

Under 18, access to your profile and search listing is restricted. Under 13, your linked guardians receive your notifications and event emails. At 13, a parent or club can invite you to take over the profile with your own email and password. Deletion is covered in §7.

Teenagers aged 13–17 should involve a parent or guardian. Additional parental permission or other protections may be required where they live; a 13+ minimum does not establish compliance with every country’s rules.

Contact [support@divinghq.app](mailto:support@divinghq.app) about an under-13 account, an incorrect date of birth, a child’s published results or any safeguarding concern. We will review the access or information concerned with the responsible organisation. Changing the direct-use age does not automatically delete historical competition records.

## 10. Your rights

You can:

- **Access** the data we hold about you: most of it is on your profile, or email us for a copy.
- **Correct** anything that's wrong: most fields are self-service on your profile; email us for the rest.
- **Delete** your account at any time (see §7).
- **Object** to, or ask us to **restrict**, specific processing: contact us.
- **Complain** to your data protection regulator if you're not happy with our answer.

Use Privacy and public results in your profile or email [support@divinghq.app](mailto:support@divinghq.app), even after account closure. Tell us which information you want us to review or destroy. We will check your authority, respond within 30 days, and explain any refusal and complaint options.

## 11. Data breaches

If personal data is exposed, we will:

1. Contain it and start investigating within 24 hours of finding out.
2. Tell affected users, and the admins of the affected clubs and organisations, within 72 hours of confirming that personal data was exposed.
3. Tell the relevant regulator within whatever time the law requires (72 hours under GDPR).
4. Publish a summary of what happened once it's fixed.

## 12. Changes to this policy

We may update this policy. If a change is material (a new kind of data, a new provider, or a change to your rights), we'll email account holders before it takes effect. The date at the top shows the latest change.

## 13. Contact

Privacy questions, deletion requests, complaints and safeguarding concerns: write to **DivingHQ (divinghq.app)** at [support@divinghq.app](mailto:support@divinghq.app).
