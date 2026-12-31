# Diver access, membership, and claims

A verified diver should be able to use DivingHQ without an administrator approving their role. Choosing where to compete and proving authority to run an organisation are separate decisions. Routine diver requests should disappear from the super administrator's inbox and dashboard.

## Approaches

We chose three sequential changes, each tested and reviewed before starting the next. Stopping after automatic roles would leave transfers unresolved. Bundling everything into one change would make errors in permissions, data migration, and notifications harder to isolate.

## 1. Grant Diver automatically

At sign-up, record the choice and grant Diver on email verification. A signed-in eligible person can add Diver immediately. Require an active, verified, non-staff account with a valid date of birth, old enough for direct use, in the same organisation as the request. Under-13 junior profiles still need separate confirmation. Preserve other roles and their existing reviews, guardian checks, and the Spectator option.

Process eligible pending requests once, recording each grant and decision in the audit history and refreshing session permissions. Leave rejected requests alone. Ineligible requests grant nothing and stay out of human review queues. Recheck on verification or an explicit retry. Never send a Diver approval task, including for an unfinished registration. Update sign-up, profile, email, and guide copy.

## 2. Decide membership separately

Club administrators choose whether joining needs approval. Federation administrators have separate settings for new registrations and incoming transfers. All three default to automatic. Apply membership settings across sign-up roles so registering as a spectator and adding Diver later cannot bypass approval. Keep direct-use and junior confirmation rules separate. Manual review goes to active administrators of the destination itself. An existing, active destination with no active administrator accepts automatically. A club awaiting activation is unavailable. Changing settings affects future requests. Keep approval of new organisations separate from membership settings.

After verification, a new diver awaiting federation approval can manage their profile and prepare personal dive lists. They cannot enter events for that federation, join its clubs, or access member-only information. Keep country context for routing without using it as proof of membership. A decline leaves them independent with the option to apply elsewhere. Defer membership-dependent roles and club access until membership is approved. Existing memberships remain valid.

A diver can leave a club immediately. For a change of club, retain existing membership until the new club accepts. For a federation transfer, require the diver's consent and only the receiving federation's decision. Retain the old affiliation until that decision. On acceptance, notify the outgoing federation, apply existing role, guardian, and administrative safeguards, and preserve historical representation. Process the requested club independently. A club refusal or delay leaves the accepted diver in the new federation without a club. The outgoing federation has no veto. Require fresh diver confirmation before completing a cross-federation move filed under the old rules. Changing defaults must never silently revoke existing roles or guardian links. Keep other pending membership decisions open for review or cancellation.

Provide destination selection, clear status, cancellation, and reviewer actions. Keep decisions and notifications scoped to the right people. Record automatic decisions too. Reviewers cannot approve their own manual requests.

## 3. Missing destinations and club claims

Let a diver report a missing destination by name, country, region where applicable, and optional context. Use the first applicable level with an active independent reviewer, in order of region, federation, then super administrator. Route a missing federation to the platform when no local authority applies. Reviewers may resolve duplicates against existing records. Preserve one country organisation per country and never activate a pending club through this flow.

On approval, create an active club without an administrator or an unclaimed country organisation. Continue the requested membership through the same policies and consent checks. Requesting creation grants no administrative rights. Keep the separate club-founder registration path distinct from reporting a missing destination.

Allow verified representatives to claim an active unmanaged club with supporting information. Use the same escalation order. Require an explicit independent decision, check affiliation and eligibility again before granting the club seat, and prevent duplicate claims or replacing an existing administrator. Include status, decision notices, audit history, and revocation. Leave national and regional voting rules unchanged.

## Checks

Use isolated test data and exercise the workflows through the API and browser. Cover verification and retries, pending and rejected requests, administrator absence, policy combinations, refusals, independent access, notifications, duplicate decisions, and cross-organisation permissions. Review each phase against these rules before continuing. Run repository checks before submitting the changes through a pull request.
