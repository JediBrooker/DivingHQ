# Member privacy operations

This is the operating procedure for the app. The game keeps separate nicknames and removal keys. Do not use a leaderboard tag to identify a member.

## Before switching production over

1. Name a privacy lead, a safeguarding lead, an incident lead, and deputies. Document which organisation controls each use of the data. Confirm the operator, customers, jurisdictions, and legal coverage with Australian counsel. Record the outcome for the hosted service, public results, game, and native clients separately.
2. Check the [registered Children's Online Privacy Code](https://www.legislation.gov.au/F2026L01709/asmade), the [OAIC's coverage guidance](https://www.oaic.gov.au/privacy/privacy-registers/privacy-codes/childrens-online-privacy-code), and [APP 1](https://www.oaic.gov.au/privacy/australian-privacy-principles/australian-privacy-principles-guidelines/chapter-1-app-1-open-and-transparent-management-of-personal-information). Confirm the disclosure and parental authority process with each organiser. Assess eligibility, progression, and account access decisions, their significance, and who provides human review. Review each translated notice with a fluent reviewer before relying on it.
3. Document the impact on children before a material change. Record the purpose, age groups, data flow, optional disclosures, alternatives, foreseeable harms, controls, remaining risks, review date, and sign-off. Include third parties, information sent overseas, storage locations, access by support personnel, subcontractors, breach terms, and deletion. Publish a summary and assessment register where required. Keep identifying details out of public reports.
4. Enrol two authorised system administrators independently and test their separate recovery codes on staging. Secure hosting, mail, database, DNS, and backup accounts with their providers' MFA. Keep backup keys separate from both the dumps and the web server's application credentials. Restrict access to the people on duty.
5. Deploy between meets. Take a verified backup, run migration 114, and restart all app processes together. Until all old processes have stopped, they may still serve the previous publication rules. Expire prior cached pages, shared preview images, and exported files under the operator's control. Do not roll back to software that omits the privacy checks.
6. In production the first new sign-in consumes an existing operator's transition. An existing session can continue until then, revocation, or at most 90 days after migration. New privileged accounts have no transition. Check the next sign-in for system, federation, club, region, and meet administrators, delegated managers, and referees. Verify both the authenticator and a recovery code. Never ask anyone to send a secret or recovery code.
7. In User Manager, select **Date of birth · Unknown**. Have the responsible organisation confirm the date privately and correct it in the user's drawer. Never infer ages or use a placeholder. Independently imported results may have only a birth year. Review those with the source organisation. Run the following aggregate on the target database before and after remediation.

```sql
SELECT count(DISTINCT u.id) AS active_divers_missing_birth_date
FROM users u JOIN user_org_roles r ON r.user_id = u.id AND r.org_id = u.org_id
WHERE r.role = 'diver' AND u.deleted_at IS NULL AND u.date_of_birth IS NULL;
```

## Daily triage and immediate action

Check **Admin → Features → Privacy requests**, the support mailbox, and game reports daily and during meets. The queue does not send email. Assign an owner and acknowledge requests promptly. Use the member's verified contact channel or confirm authority independently through the responsible club. Keep case notes in a restricted register. Avoid collecting identity documents or a birth date by ordinary email.

- For a safety concern, a system administrator can use **User Manager → Hide name on results** immediately. Check the scoreboard anonymously, including the partner, live venue feed, archive, records, and downloadable files. Ask recipients to remove external copies. Look for identifying text in event and team names, announcements, screenshots, and older imported records. An event code cannot prevent someone recognising an athlete at the pool.
- A guardian link and an attestation record a declaration. They cannot settle a dispute over parental responsibility or establish a child's capacity. Withhold publication while the safeguarding lead investigates. Never take a coach's role as proof of parental responsibility.
- For a restoration, verify the subject's request, check for outstanding safety objections, and use **Restore default visibility**. An adult name may become visible again. Old junior permissions stay expired. Verify the result as a spectator.
- Accept requests from children and people without an account through support. Identify the specific information, event, and copies at issue. Check the authority for any retention, including any applicable legal exception, with the privacy lead. Apply approved corrections or destruction to all relevant stores and providers. Include older account tombstones, entry snapshots, role records, messages, native device tokens, logs, exports, and third-party copies. Keep evidence of completion or the precise grounds and expiry for an exception. Deleting a login alone does not complete a destruction request.
- Respond as soon as practicable, with an internal limit of 30 days from receipt, or sooner if applicable. Give the decision, reasons, review and complaint options, including the relevant regulator. Mark the request completed or declined only after action and communication. Closing the review item does not delete any underlying record. Escalate overdue cases and disputes to the privacy lead.

## Retention and recovery

| Data | Engineering default | Review |
|---|---|---|
| Identifying an under-18 diver on one event | Off by default. A grant lasts at most a year and ends at an applicable age boundary | Check authority, revocations, corrections, and consent notice versions |
| Decision history and closed requests | Daily cleanup after two years from the latest event decision, and one year after request resolution | Review retention with counsel. Open requests need active follow-up |
| Deleted account recovery | A keyed match for eligible adults only, valid for 30 days. Requires a verified email, name, organisation, and confirmation with the current account password | Review historic deletions separately. Earlier name-only matches are disabled |
| Competition and financial history | Event facts and some indirect identifiers remain after account deletion | Review continued need and any legal basis with the responsible organisation. Remove unnecessary identifying fields |
| Operational copies | See the [backup runbook](backups/README.md) | The local dump is a restricted file. Verify volume encryption and key isolation independently. Verify remote lifecycle and encryption settings |

A backup restoration must not undo later withdrawals or deletions. Keep a separate, access-controlled change register for the backup window. Include only subject and event references, effective time, action, and case reference. Preserve the most recent live decisions and suppression flags securely before a planned restore. For disaster recovery, use the latest independent register and verified logs. Restore into an isolated database with outbound messages disabled. Apply current migrations and reconcile later changes, including revocations, expired recovery links, closed accounts, and corrections. If reconciliation is incomplete, keep public access disabled. Check representative junior and adult cases, obtain sign-off, clear stale caches, and record the evidence before reopening.

## Suspected disclosure

Contain access, preserve minimal evidence, record the discovery time, identify affected people and recipients, and involve the safeguarding and privacy leads immediately. Consider whether the information exposes children's locations or routines. Coordinate with providers and organisers, assess likely harm, and record the decision. Follow the [OAIC breach response guidance](https://www.oaic.gov.au/privacy/notifiable-data-breaches/preventing-preparing-for-and-responding-to-data-breaches/data-breach-preparation-and-response/part-4-notifiable-data-breach-ndb-scheme) and any shorter contractual deadlines. A request queue deadline is not a notification deadline. Rehearse an inadvertent junior start-list release and an isolated restore after withdrawal. Record owners, actions, and the next exercise date.
