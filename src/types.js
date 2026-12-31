// Shared API response shapes as JSDoc typedefs. Vue files (and any
// modern editor or AI agent) pick these up via:
//
//   /** @type {import('@/types').DiverProfile} */
//
// or by writing JSDoc on a variable. There's no runtime export, this
// file exists purely so editors and code-completion can answer
// "what's on this object?" without grepping through server.js.
//
// Keep this in sync with the actual response builders in server.js.
// AGENTS.md lists this file in the "When you change X, also check Y"
// table, please honour that.

// ---- core ---------------------------------------------------------

/**
 * @typedef {Object} JwtPayload
 * The decoded JWT, attached to req.user by verifyToken on the server,
 * and exposed via auth.user (a computed) on the client.
 *
 * @property {string}   id              UUID, do not call this user_id.
 * @property {string}   username
 * @property {string}   full_name
 * @property {string}   org_id          Primary org of the user.
 * @property {boolean} [independent]    Personal account awaiting membership or without a federation.
 * @property {string[]} org_roles       e.g. ['org_admin', 'meet_manager', 'judge', 'coach', 'diver', 'spectator']
 * @property {boolean}  is_system_admin
 * @property {?string}  [locale]        users.locale (migration 052), null until set. The
 *   SPA's auth store saves the on-screen language here and adopts it on
 *   sign-in (adoptAccountLocale); server-side mail goes out in it.
 * @property {number}   [tv]            users.token_version when minted. Behind the DB row = revoked.
 * @property {number}   [cv]            users.claims_version (migration 106). Behind the DB row =
 *   roles changed, the server rebuilds the token instead of refusing it.
 * @property {number}   iat             issued-at, set by jsonwebtoken
 * @property {number}   exp             expiry, set by jsonwebtoken
 * @property {boolean}  [has_dependents] Body-only (login + /api/auth/me), never in the JWT.
 * @property {?string}  [club_id]        Body-only: users.club_id, the club this person belongs
 *   to. null when they're in none. Rides on the body, not the JWT, because an
 *   approved club change lands between sign-ins (routes/auth.js loadMemberClub).
 * @property {?string}  [club_name]      Body-only: that club's name, null with club_id.
 * @property {?string}  [club_short_code] Body-only: that club's short code, may be null.
 * @property {?('active'|'pending')} [club_status] Body-only: clubs.status (migration 096).
 *   'pending' means the club is still waiting for its federation, so the
 *   person isn't in a club yet in any sense a meet can use.
 * @property {{id: string, name: string, region_id: ?string, org_claim_state: 'claimed'|'unclaimed'}[]} [club_admin_of]
 *   Body-only (login + /api/auth/me): clubs this user admins, and whether
 *   their org has a federation (claimed) or the clubs run it (unclaimed).
 *   UI hint only, the server re-reads club_admins on every club-scoped route.
 * @property {{id: string, name: string, short_code: string, org_claim_state: 'claimed'|'unclaimed'}[]} [region_admin_of]
 *   Body-only, same deal for region_admins (migration 088).
 * @property {boolean} [has_claim]
 *   Body-only: this user filed a claim (lib/claims.js, any status but
 *   withdrawn). Puts Claims in a claimant's nav.
 * @property {?{id: string, name: string, org_name: string}} [pending_club]
 *   Body-only: a club this user started that's still waiting for its
 *   federation to approve it (migration 096, lib/club-approvals.js).
 *   null once it's approved or rejected.
 * @property {?string} [date_of_birth] Body-only, YYYY-MM-DD. Set at signup or
 *   under Competition details (PUT /api/users/me/details); entry
 *   eligibility reads it (lib/entry-eligibility.js).
 * @property {?string} [gender] Body-only: 'female' | 'male' | 'other' |
 *   'prefer_not_to_say', same source.
 */

/**
 * @typedef {Object} EntryEligibility
 * May a diver be entered in an event (lib/entry-eligibility.js): the
 * event's gender and age group against the diver's profile. Rides on
 * GET /api/events (`entry_eligibility`, divers only, about the caller),
 * GET /api/orgs/:id/divers?event_id= and GET /api/coach/dive-lists/:id
 * (per diver). Every entry path answers 400 `code: 'ineligible'` with the
 * same reason when it fails.
 *
 * @property {boolean} allowed
 * @property {?('missing_gender'|'gender'|'missing_dob'|'too_young'|'too_old')} code
 * @property {?string} reason  Readable, names the WA Article.
 */

/**
 * @typedef {Object} MyOpenClaim
 * One row of `my_claims` on GET /api/dashboard: a claim this user filed
 * that's still being decided.
 *
 * @property {string} id
 * @property {'org'|'region'} target_kind
 * @property {string} target_name   the country's name for a national claim, else the region's
 * @property {'open'|'escalated'} status
 * @property {'clubs'|'regions'|'parent'|'sysadmin'} approver  who decides it
 * @property {boolean} activated    false until the claimant verified their email
 * @property {?string} closes_at    ISO timestamp, when voting ends
 */

/**
 * @typedef {Object} RefereeDeskSignoff
 * One row of `referee_desk.pending_signoffs` on GET /api/dashboard: a
 * dive-order sign-off request still waiting on this referee
 * (routes/dashboard.js). The "Waiting for you" card and the Sign off chip
 * link to it through signoffLink (src/lib/signoffLink.js).
 *
 * @property {string} request_id
 * @property {string} event_id
 * @property {string} event_name
 * @property {string} status          the event's status
 * @property {?string} scheduled_at
 * @property {string} created_at
 * @property {string} expires_at
 * @property {?string} requested_by_name
 * @property {boolean} by_code        a handoff-code request: there's no
 *   notification (and so no Approve / Deny banner) behind it, the referee
 *   types the code from the operator's screen at /sign-off-codes
 */

/**
 * @typedef {Object} PublicConfig
 * GET /api/public-config, public. Deployment settings the signed-out
 * pages need (routes/public-config.js).
 *
 * @property {string} support_email  SUPPORT_EMAIL, default support@divinghq.app
 */

/**
 * @typedef {Object} CountryOrg
 * One row of GET /api/orgs/by-country/:code, the org a registrant from
 * that country would join.
 *
 * @property {string} id
 * @property {string} name
 * @property {string} country_code
 * @property {'claimed'|'unclaimed'} claim_state  unclaimed = started by clubs, no federation yet
 * @property {boolean} auto_approve_clubs  claimed orgs only: a new club joins straight
 *   away instead of waiting for the federation to approve it (migration 096)
 */

/**
 * @typedef {Object} RegisterResult
 * POST /api/auth/register, 201.
 *
 * @property {string} message
 * @property {?('pending'|'active')} club_status  the club they joined or started;
 *   'pending' = a new club waiting for the federation (null when no club)
 * @property {?string} org_name  the org they joined, for "waiting for {org}"
 * @property {?('federation'|'club')} membership_pending  the first destination still to decide
 */

/**
 * @typedef {Object} ClubRow
 * One row of GET /api/clubs (org admin, meet manager, sysadmin). Rows with
 * status 'pending' only go to the org admin and the sysadmin, and only once
 * the founder has verified their email; only those carry the founder_*
 * fields and submitted_at (null on active rows).
 * Decide with POST /api/clubs/:id/approve { name?, short_code?, region_id?,
 * make_founder_admin } or POST /api/clubs/:id/reject { reason?, move_members_to? }.
 *
 * @property {string} id
 * @property {string} name
 * @property {?string} short_code
 * @property {string} created_at
 * @property {?string} region_id
 * @property {'active'|'pending'} status
 * @property {string} org_id
 * @property {string} org_name
 * @property {?string} country_code
 * @property {number} member_count
 * @property {boolean} affiliation_active
 * @property {boolean} accreditation_active
 * @property {?string} submitted_at   when the federation was asked
 * @property {?string} founder_id
 * @property {?string} founder_name
 * @property {?string} founder_username
 * @property {?string} founder_email
 * @property {?boolean} founder_email_verified
 */

/**
 * @typedef {Object} ClubSettings
 * GET / PUT /api/orgs/:id/club-settings (org admin of that org, sysadmin).
 * PUT answers 409 org_unclaimed for a country the clubs started.
 *
 * @property {boolean} auto_approve_clubs  new clubs join without approval
 * @property {'claimed'|'unclaimed'} claim_state
 */

/**
 * @typedef {Object} OrgNeedingCountry
 * One row of GET /api/orgs/needs-country (sysadmin): a live org whose
 * country_code is missing or not in lib/countries.json, so no signup can
 * find it. PUT /api/orgs/:id/country { country_code } fixes one and
 * answers with the whole organisations row.
 *
 * @property {string} id
 * @property {string} name
 * @property {?string} country_code  trimmed; null when there's none
 * @property {'active'|'suspended'} status
 * @property {'claimed'|'unclaimed'} claim_state
 * @property {string} created_at
 */

// Note (migration 090): on diver rows from the scoreboard, recap, Control
// Room, PDF and venue endpoints, `country_code` / `partner_country` hold
// the meet's representation code (country, state short code or club
// short code, per meets.represent_as), not necessarily a country.
// Team standings rows (migration 095) carry the code the team's divers
// share in `country_code` (event_team_rep_code, falling back to the team
// org's country) and the team short code in `club_name`.

/**
 * @typedef {Object} RegionList
 * GET /api/orgs/:id/regions and GET /api/countries/:code/regions.
 *
 * @property {?('state'|'province'|'home_nation'|'region')} label  null = no regions
 * @property {{id?: string, name: string, short_code: string, club_count?: number, claim_state?: 'claimed'|'unclaimed', claimed_name?: ?string, has_live_admin?: boolean}[]} regions
 *   id, club_count, claim_state, claimed_name and has_live_admin only on the
 *   per-org list (the country list is the built-in catalogue). has_live_admin
 *   is false for a claimed region whose admins have all been deleted or
 *   suspended: it can be claimed again, and its clubs can leave it.
 * @property {boolean} [catalogue]  per-org list only: DivingHQ has a built-in list
 *   for the org's country, so POST /api/orgs/:id/regions/seed can work.
 */

/**
 * @typedef {Object} MyRoleRequests
 * GET /api/role-requests/mine, for the "Request a role" dialog on your
 * own profile. POST /api/role-requests answers 201 with one `requests`
 * row (approved immediately for Diver, pending for reviewed roles),
 * or 400 role_not_requestable / 409 already_held, already_pending,
 * recently_declined.
 *
 * @property {?('claimed'|'unclaimed')} claim_state  your org's
 * @property {string[]} requestable  roles your org lets you ask for (no meet_manager where unclaimed, nothing in the Administration org)
 * @property {string[]} held         roles you already have in your org, spectator included
 * @property {{id: string, requested_role: string, status: 'pending'|'approved'|'rejected', note: ?string, created_at: string, reviewed_at: ?string}[]} requests
 *   your 20 most recent, newest first
 */

/**
 * @typedef {Object} MembershipSettings
 * GET /api/membership/settings, only destinations the caller administers.
 * @property {{id: string, name: string, auto_approve_registrations: boolean, auto_approve_transfers: boolean}[]} organisations
 * @property {{id: string, name: string, auto_approve_members: boolean}[]} clubs
 */

/**
 * @typedef {Object} ClubChangeRequest
 * GET /api/club-change-requests, own history and incoming requests.
 * @property {string} id
 * @property {string} user_id
 * @property {'club_change'|'org_transfer'} kind
 * @property {'pending'|'approved'|'rejected'} status
 * @property {boolean} initial_registration
 * @property {?string} from_org_id
 * @property {string} to_org_id
 * @property {?string} from_club_id
 * @property {?string} to_club_id
 * @property {?string} from_org_name
 * @property {string} to_org_name
 * @property {?string} from_club_name
 * @property {?string} to_club_name
 * @property {string} diver_name
 * @property {string} diver_username
 * @property {?string} diver_confirmed_at
 * @property {?string} target_approved_at
 * @property {?string} reviewed_by
 * @property {?string} note
 */

/**
 * @typedef {Object} ClubAdmins
 * GET /api/clubs/:id/admins (org admin, or the club's / its region's
 * admins where there's no federation).
 *
 * @property {{id: string, full_name: string, username: string, created_at: string, live: boolean}[]} admins  deleted accounts left out (suspended ones stay, so they can be removed); live is false for a suspended one
 * @property {{id: string, full_name: string, username: string}[]} members
 * @property {?{region_id: string, requested_at: string}} region_request
 *   a claimed region this club has asked to join and is waiting on (PUT
 *   /api/clubs/:id/region answered 202 {requested: true})
 * @property {boolean} keep_one_live  the caller can't remove the last live
 *   admin (DELETE answers 409): true for the club's own and its region's
 *   admins, false for the org admin and the sysadmin
 */

/**
 * @typedef {Object} LastOrgAdminRefusal
 * The 409 body when a change would leave a claimed federation with no live
 * org admin (lastOrgAdminRefusal in lib/admin-rows.js). Sent by POST
 * /api/users/me/delete, PUT /api/users/:id/roles when org_admin is dropped,
 * POST /api/users/:id/suspend, and by the club-change-requests create,
 * review and confirm routes when an org transfer would finish. Never to the
 * sysadmin. The SPA goes by `code` and shows its own translated text, the
 * `error` string is only English.
 *
 * @property {'last_org_admin'} code
 * @property {string} error      names the org and the support contact
 * @property {?string} org_id    the federation that would be left without one
 * @property {?string} org_name
 */

/**
 * @typedef {Object} RegionAdmins
 * GET /api/regions/:id/admins (the region's admins, or the org admin).
 *
 * @property {{id: string, full_name: string, username: string, created_at: string, live: boolean}[]} admins  same rules as ClubAdmins.admins
 * @property {{id: string, full_name: string, username: string, club_name: string}[]} candidates  live members of the region's clubs; empty unless can_manage
 * @property {boolean} can_manage  may add and remove admins here (org admin, or a region admin where there's no federation)
 * @property {boolean} keep_one_live  same as ClubAdmins.keep_one_live: false only for the org admin and the sysadmin
 */

/**
 * @typedef {Object} RegionOverview
 * GET /api/regions/:id/overview (the region's admins, or the org admin).
 *
 * @property {{id: string, name: string, short_code: string, claim_state: 'claimed'|'unclaimed', claimed_name: ?string, label: ?string, org_id: string}} region
 * @property {{id: string, name: string, short_code: ?string, member_count: number, admins: {id: string, full_name: string}[]}[]} clubs
 * @property {{id: string, name: string, short_code: ?string, member_count: number, requested_at: string, current_region_name: ?string}[]} join_requests
 *   clubs asking to join; accept with PUT /api/clubs/:id/region, decline with DELETE /api/clubs/:id/region-request
 */

/**
 * @typedef {Object} ClubSetup
 * GET /api/clubs/:id/setup (routes/club-setup.js). For the club's admins,
 * the org's admins and the sysadmin; drives the dashboard's "Get started"
 * panel and the invite link / short code card on My club.
 *
 * @property {string}  id
 * @property {string}  name
 * @property {?string} short_code
 * @property {?string} country_code   ISO alpha-3 for the invite link, null when the org has none
 * @property {'claimed'|'unclaimed'} claim_state
 * @property {boolean} can_edit_code  PUT /api/clubs/:id/short-code would be allowed
 * @property {number}  member_count   everyone in the club, the caller included if they're a member
 * @property {boolean} you_are_member
 * @property {number}  meet_count     meets this club hosts
 * @property {number}  panel_count    events in those meets with a full judge panel seated
 */

/**
 * @typedef {Object} DiverSummary
 * The lightweight diver row returned from the cross-org search and
 * browse endpoints. Used for autocomplete + filterable lists.
 *
 * @property {string} id
 * @property {string} full_name
 * @property {string} username
 * @property {string} org_id
 * @property {string} org_name
 * @property {string} [country_code]
 * @property {string} [club_id]
 * @property {string} [club_name]
 * @property {string} [club_code]
 */

// ---- /api/divers/:id/profile -------------------------------------

/**
 * @typedef {Object} DiverProfile
 *
 * @property {Object}            diver
 * @property {string}            diver.id
 * @property {string}            diver.full_name
 * @property {string}            diver.org_id
 * @property {string}            diver.org_name
 * @property {string}            [diver.country_code]
 * @property {string}            [diver.club_id]
 * @property {string}            [diver.club_name]
 * @property {string}            [diver.club_code]
 * @property {DiverProfileStats} stats
 * @property {PersonalBest[]}    personal_bests
 * @property {ScoreTrendRow[]}   score_trend
 * @property {string[]}          [dashboard_widgets]  Present only when the
 *   viewer is the owner / org admin / coach. Stripped for outside viewers.
 */

/**
 * @typedef {Object} DiverProfileStats
 * @property {number}        total_meets
 * @property {number}        total_dives
 * @property {number|null}   avg_dd
 * @property {number|null}   best_single_dive
 */

/**
 * @typedef {Object} PersonalBest
 * @property {string}      dive_code
 * @property {string}      position    e.g. 'A' | 'B' | 'C' | 'D'
 * @property {string}      height      e.g. '0m' | '1m' | '3m' | '5m' | '7.5m' | '10m'
 * @property {number}      dd
 * @property {string}      [description]
 * @property {number}      best_total
 * @property {string}      event_name
 * @property {string}      event_id
 * @property {string}      created_at  ISO timestamp of when the event took place (its scheduled_at, else its meet's start date, else when it was created; db/queries.js EVENT_DATE)
 * @property {number}      attempts
 */

/**
 * @typedef {Object} ScoreTrendRow
 * @property {string}        event_id
 * @property {string}        event_name
 * @property {string}        [height]
 * @property {string}        [gender]
 * @property {string}        status        'pending' | 'live' | 'completed'
 * @property {string}        created_at    ISO, when the event took place (see PersonalBest.created_at)
 * @property {string}        event_type    'individual' | 'synchro_pair' | 'team'
 * @property {number}        total_score   The standings total: the team's in a team event,
 *                                         H2H carry included in a Super Final semi.
 * @property {number}        final_rank    Place in the standings: the team's place in a
 *                                         team event (equal totals share it).
 * @property {string}        [partner_name]  Synchro partner. When the pair was entered under
 *                                         the other diver (partner_id = this diver), it's that
 *                                         diver, and the result is the pair's.
 * @property {string}        [team_name]
 */

// ---- /api/divers/:id/analytics -----------------------------------

/**
 * @typedef {Object} DiverAnalytics
 *
 * @property {RecentFormRow[]}      recent_form
 * @property {Placings}             placings
 * @property {HeightBreakdownRow[]} height_breakdown
 * @property {RoundStaminaRow[]}    round_stamina
 * @property {QualityMix}           quality_mix
 * @property {DDRisk}               dd_risk
 * @property {FrequentDive[]}       frequent_dives
 * @property {{kind: 'win'|'podium'|null, length: number}} streak
 * @property {ComparePeers}         compare_peers
 * @property {EventTypeSplit[]}     event_type_splits
 * @property {YearOverYearRow[]}    year_over_year
 * @property {{from_date: string|null, to_date: string|null}} filter
 */

/**
 * @typedef {Object} RecentFormRow
 * @property {string}      event_id
 * @property {string}      event_name
 * @property {string}      created_at  when the event took place (see PersonalBest.created_at)
 * @property {number}      total       The standings total: the team's in a team event,
 *                                     H2H carry included in a Super Final semi.
 * @property {number}      rank        Place in the event's standings (equal totals share
 *                                     it, WA Art 4.1.5); the team's place in a team event.
 * @property {number}      field_size  Entries on the event's standings (reserves aside):
 *                                     teams in a team event.
 * @property {RecentFormDive[]} [dives] Per-dive breakdown for the click-to-expand panel.
 */

/**
 * @typedef {Object} RecentFormDive
 * @property {string}            event_id
 * @property {number}            round_number
 * @property {string}            [dive_code]
 * @property {string}            [position]
 * @property {string}            [height]
 * @property {number}            [dd]
 * @property {string}            [description]
 * @property {number}            number_of_judges
 * @property {string}            event_type
 * @property {number}            dive_total
 * @property {Array<{judge_number:number, score:number}>} judges
 */

/**
 * @typedef {Object} Placings
 * @property {number} gold
 * @property {number} silver
 * @property {number} bronze
 * @property {number} finalist     ranks 4..8
 * @property {number} further      9th+
 * @property {number} total_meets
 */

/**
 * @typedef {Object} HeightBreakdownRow
 * @property {string} height
 * @property {number} dive_count
 * @property {number} avg_score
 * @property {number} best_score
 */

/**
 * @typedef {Object} RoundStaminaRow
 * @property {number} round_number
 * @property {number} dive_count
 * @property {number} avg_score
 */

/**
 * @typedef {Object} QualityMix
 * @property {number} failed
 * @property {number} very_deficient
 * @property {number} deficient
 * @property {number} satisfactory
 * @property {number} good
 * @property {number} very_good
 * @property {number} excellent
 * @property {number} total
 */

/**
 * @typedef {Object} DDRisk
 * @property {number|null} avg_dd
 * @property {number|null} max_dd
 * @property {number|null} avg_score
 * @property {number|null} avg_score_at_highest_dd
 * @property {number}      attempts_at_highest_dd
 */

/**
 * @typedef {Object} FrequentDive
 * @property {string} dive_code
 * @property {string} position
 * @property {string} height
 * @property {number} attempts
 * @property {number} avg_score
 * @property {number} best_score
 */

/**
 * @typedef {Object} ComparePeers
 * @property {number|null} my_avg_dd
 * @property {number|null} peer_avg_dd
 * @property {number|null} my_max_dd
 * @property {number|null} peer_max_dd
 * @property {number|null} my_avg_score
 * @property {number|null} peer_avg_score
 * @property {number}      my_dives
 * @property {number}      peer_dives
 */

/**
 * @typedef {Object} EventTypeSplit
 * @property {string}      event_type           'individual' | 'synchro_pair' | 'team'
 * @property {number}      meets
 * @property {number}      dives
 * @property {number|null} avg_dive_score
 * @property {number|null} best_single_dive
 * @property {number|null} avg_meet_total
 * @property {number|null} best_meet_total
 */

/**
 * @typedef {Object} YearOverYearRow
 * @property {number}      year        the year the events took place (db/queries.js EVENT_DATE)
 * @property {number}      meets
 * @property {number|null} avg_meet_total
 * @property {number|null} best_meet_total
 * @property {number}      wins
 * @property {number}      podiums
 */

// ---- /api/event-templates ----------------------------------------

/**
 * @typedef {Object} EventTemplate
 * A saved create-form configuration (GET / POST upsert by name / DELETE
 * /api/event-templates). Each belongs to one owner and only that owner's
 * admins see it (migration 104): no query param is the caller's org,
 * ?club_id= a club they admin, ?region_id= a region they admin. config is
 * the form state as the Meet Manager saved it: gender, height,
 * number_of_judges, total_rounds, event_type, age_group, event_format,
 * advance_count, dd_limit_*, round_rules, optionally round_dives.
 *
 * @property {string} id
 * @property {string} name
 * @property {Object} config
 * @property {string|null} club_id    set for a club's template, else null
 * @property {string|null} region_id  set for a region's template, else null
 * @property {string} created_at
 * @property {string} updated_at
 */

// ---- /api/events/:id/roster --------------------------------------

/**
 * @typedef {Object} RosterRow
 * Row returned by the roster endpoint and used by the Control Room
 * queue. Every row is one (competitor, round, dive) tuple; a synchro
 * pair is one row per round with the second diver in partner_id.
 *
 * The Control Room sends the active row as the set_active_diver
 * payload. What the server keeps and broadcasts as state_update is a
 * public copy of it: dive_list_id, competitor_org_id,
 * competitor_org_name and paid_entry are dropped, and club_name /
 * club_code are null unless the diver's club is approved.
 *
 * @property {string}      dive_list_id      cdl.id, target for reorder/withdraw
 * @property {number|null} display_order
 * @property {string|null} withdrawn_at      ISO timestamp or null
 * @property {boolean}     is_reserve        reserve row (migration 040): listed, but not in the
 *                                           start order or the diving queue until promoted
 * @property {number|null} round_order       1-based position in its round; null for withdrawn and reserve rows
 * @property {string}      competitor_id
 * @property {string}      full_name
 * @property {string}      competitor_org_id
 * @property {string}      competitor_org_name
 * @property {string}      [country_code]
 * @property {string}      [club_name]
 * @property {string}      [club_code]
 * @property {string}      [partner_id]
 * @property {string}      [partner_name]
 * @property {string}      [partner_country]
 * @property {string}      [team_id]
 * @property {string}      [team_name]
 * @property {string}      [team_code]
 * @property {string}      public_id         per-event sha256 (event_id + competitor_id)
 *                                           truncated to 12 hex chars. Stable per event,
 *                                           non-reversible, used to match against the
 *                                           public scoreboard standings without exposing
 *                                           internal UUIDs to spectators. Same value
 *                                           appears on the standings rows.
 * @property {string}      [team_public_id]  Same idea but for team_id; only set on team events.
 * @property {string}      event_id
 * @property {number}      round_number
 * @property {string}      dive_id
 * @property {string}      dive_code
 * @property {string}      [description]
 * @property {number}      dd
 * @property {string}      position
 * @property {string}      event_type
 * @property {number}      number_of_judges
 */

// ---- /api/events/:eventId/dive-scores ----------------------------

/**
 * @typedef {Object} JudgeDiveScores
 * GET /api/events/:eventId/dive-scores?competitor_id=&round_number=
 * (routes/event-staff.js). The scores already in for one dive, for the
 * judge screen to restore after a reload or reconnect. Panel judges only
 * (404 otherwise). Rows a re-dive set aside (status 'redive') are left out.
 *
 * @property {number} judge_number  the caller's seat on the panel
 * @property {Array<{ judge_number: number, score: number }>} scores
 *   one per judge who has scored, by judge_number; the value stored,
 *   after any referee call
 */

// ---- /api/events/:id/dive-panel ----------------------------------

/**
 * @typedef {Object} ControlDivePanel
 * GET /api/events/:id/dive-panel?competitor_id=&round_number=
 * (routes/control-room.js). The same dive's stored scores for the Control
 * Room, which rebuilds the live pool's tiles from them after a reload, a
 * reconnect or an undone finalise (restoreLiveScores in
 * src/composables/useLivePools.js). Roster gate: org admins, meet
 * managers, referees and the event's delegates. Re-dive set-asides are
 * left out; the same read as JudgeDiveScores (lib/dive-scores.js, asked
 * for judge ids).
 *
 * @property {string} event_id
 * @property {string} competitor_id
 * @property {number} round_number
 * @property {'failed'|'cap'|null} referee_call  the call on the dive (migration 102)
 * @property {number|null} referee_cap           the declared maximum for a cap
 * @property {Array<{ judge_id: string, judge_number: number, score: number }>} scores
 *   one per judge who has scored, by judge_number; the value stored, after
 *   any referee call. judge_id keys them like a live score_received.
 */

// ---- socket get_active_diver ack ---------------------------------

/**
 * @typedef {Object} LiveDiveScores
 * The ack of socket `get_active_diver` (routes/socket.js), when the caller
 * passes one: the scores already stored for the dive on the board, read by
 * lib/dive-scores.js like JudgeDiveScores. The spectator scoreboard puts its
 * judge pills back from it after opening mid-dive or reconnecting.
 * `scores` is null when nobody is on the board. A refusal is
 * `{ ok: false, error: 'not_found' | 'rate_limited' }`.
 *
 * @property {boolean} ok
 * @property {string}  [event_id]
 * @property {string}  [competitor_id]
 * @property {number}  [round_number]
 * @property {Array<{ judge_number: number, score: number }>|null} [scores]
 * @property {string}  [error]
 */

/**
 * @typedef {Object} RosterImportRoundPreview
 * @property {number} round_number
 * @property {string} dive_code
 * @property {string} position
 * @property {'insert'|'update'} action
 * @property {string|null} current
 */

/**
 * @typedef {Object} RosterImportRowPreview
 * @property {string} username
 * @property {string|null} full_name
 * @property {string|null} partner_username
 * @property {string|null} partner_name
 * @property {RosterImportRoundPreview[]} rounds
 */

/**
 * @typedef {Object} RosterImportResult
 * Returned by POST /api/events/:id/roster/import for both preview
 * and commit. `preview=true` means no database rows were written.
 *
 * @property {boolean} preview
 * @property {number} added
 * @property {number} skipped
 * @property {number} rounds_written
 * @property {Array<{username:string,error:string}>} errors
 * @property {RosterImportRowPreview[]} rows
 */

// ---- /api/events/:id/audit-recent -------------------------------

/**
 * @typedef {Object} ControlAuditRow
 * Recent event-scoped audit row shown in Control Room next to risky
 * workflows. Score rows come from score_audit_log; activity rows come
 * from audit_log.
 *
 * @property {'score'|'activity'} kind
 * @property {string}      id
 * @property {string}      created_at
 * @property {string}      action
 * @property {string|null} [reason]
 * @property {number|null} [round_number]
 * @property {number|null} [old_score]
 * @property {number|null} [new_score]
 * @property {string|null} [competitor_name]
 * @property {string|null} [judge_name]
 * @property {string|null} [actor_name]
 * @property {string|null} [entity_type]
 * @property {string|null} [entity_name]
 * @property {Object|null} [metadata]
 */

// ---- /api/meets/:id/readiness-report ----------------------------

/**
 * @typedef {Object} MeetReadinessFederation
 * @property {string} org_id
 * @property {string} org_name
 * @property {string|null} [country_code]
 * @property {number} active_diver_count
 * @property {number} missing_dive_rows
 * @property {number} incomplete_diver_count
 */

/**
 * @typedef {Object} MeetReadinessEvent
 * @property {string} event_id
 * @property {string} event_name
 * @property {string} status
 * @property {boolean} ready
 * @property {Array<{key:string,label:string,hint:string,to:string,owner:string}>} blockers
 * @property {Object|null} next_action
 * @property {number} active_diver_count
 * @property {number} incomplete_diver_count
 * @property {number} missing_dive_rows
 * @property {number} judge_count
 * @property {number} required_judges
 * @property {number} late_arrival_pending_count
 * @property {number} synchro_pending_count
 * @property {MeetReadinessFederation[]} federations
 */

/**
 * @typedef {Object} MeetReadinessReport
 * @property {Object} meet
 * @property {Object} summary
 * @property {number} summary.event_count
 * @property {number} summary.ready_count
 * @property {number} summary.blocker_count
 * @property {number} summary.late_arrival_pending_count
 * @property {number} summary.synchro_pending_count
 * @property {number} summary.hard_conflict_count
 * @property {number} summary.soft_conflict_count
 * @property {MeetReadinessEvent[]} events
 * @property {Object[]} conflicts
 */

// ---- /api/events/:id/participation-requests ---------------------

/**
 * @typedef {Object} EventParticipationRequest
 * @property {string} id
 * @property {string} event_id
 * @property {string} org_id
 * @property {'pending'|'accepted'|'declined'|'cancelled'} status
 * @property {string} requested_at
 * @property {string|null} [responded_at]
 * @property {string|null} [note]
 * @property {string} org_name
 * @property {string|null} [country_code]
 * @property {string|null} [org_slug]
 * @property {string|null} [requested_by_name]
 * @property {string|null} [responded_by_name]
 */

/**
 * @typedef {Object} StandingsRow
 * One row of /api/scoreboard/:eventId standings. In a team event each
 * row is a team: full_name is the team name, competitor_id is null.
 * A junior's event-specific ID never links to a profile. Named juniors
 * can show their entry club and meet code. Masked and earlier name-only
 * results omit both. The same rules apply to the upcoming queue.
 *
 * @property {string|null}  [competitor_id]
 * @property {string}       full_name
 * @property {string|null}  [country_code]     Representation code, see the migration 090 note.
 *                                             Team rows: the code the team's divers share.
 * @property {string|null}  [club_name]        Team rows: the team short code.
 * @property {string}       [partner_name]
 * @property {string|null}  [partner_country]
 * @property {number}       total
 * @property {string}       public_id          See RosterRow.public_id.
 * @property {boolean}      is_tied_on_total   True when 2+ rows share this total, and so
 *                                             share the place (World Aquatics Art 4.1.5).
 */

/**
 * @typedef {Object} MeetDayTarget
 * One medal row of GET /api/events/:id/me-meet-day targets.
 *
 * @property {number}       gap        Points behind that place's total, 0 when achieved.
 * @property {number|null}  needs_avg  Per-judge average needed on every remaining dive,
 *                                     rounded up to a half; null with no dives left.
 * @property {boolean|null} possible   False when that average is over 10.
 * @property {boolean}      achieved   The diver holds that place or better right now.
 */

/**
 * @typedef {Object} MeetDayBundle
 * GET /api/events/:id/me-meet-day, the diver's /me/meet/<event> page.
 * Fields not listed here are the event, next dive and dive counts the
 * page prints as they come.
 *
 * @property {{ rank: number|null, total: number, total_competitors: number, behind_leader: number }} standing
 *   rank is null until the diver has a total of their own (it doesn't mean
 *   "first"). total_competitors is the entered field, reserves left out.
 * @property {{ gold: MeetDayTarget|null, silver: MeetDayTarget|null, bronze: MeetDayTarget|null }} targets
 *   A target is null while nobody holds that place and the diver has no
 *   total either: nothing to chase yet. The page leaves it out.
 * @property {{ active_diver_name: string|null, active_round: number|null,
 *   divers_until_me: number|null, my_position_in_round: number|null }} queue
 *   divers_until_me counts the dives before the diver's next one in dive
 *   order, across a round change too: the one on the board until its panel
 *   is in, then everyone between. 0 is "you're up"; null before anyone is
 *   on the board.
 */

/**
 * @typedef {Object} ScoreboardPanelRow
 * One judge row from /api/scoreboard/:eventId.panel.
 *
 * @property {string}      judge_id
 * @property {number}      judge_number
 * @property {string}      full_name
 * @property {string|null} [country_code]
 * @property {string}      org_name
 * @property {string|null} [club_name]
 * @property {string|null} [club_code]
 */

/**
 * @typedef {Object} ScoreboardUpcomingRow
 * One row from /api/scoreboard/:eventId.upcoming.
 *
 * @property {number}      round_number
 * @property {number}      round_order
 * @property {string}      competitor_id
 * @property {string|null} [partner_id]
 * @property {string}      full_name
 * @property {string|null} [country_code]
 * @property {string|null} [club_name]
 * @property {string|null} [partner_name]
 * @property {string|null} [partner_country]
 * @property {string|null} [team_name]
 * @property {string|null} [dive_code]
 * @property {string|null} [position]
 * @property {string|null} [description]
 * @property {number|string|null} [dd] PostgreSQL numeric fields may arrive as text.
 */

/**
 * @typedef {Object} ArchiveEventMeta
 * The `event` block of GET /api/archive/:eventId/results.
 *
 * @property {string}      name
 * @property {string}      [gender]
 * @property {string}      [height]
 * @property {number}      total_rounds
 * @property {number}      number_of_judges
 * @property {'individual'|'synchro_pair'|'team'} event_type
 * @property {string}      org_name
 * @property {'country'|'region'|'club'} represent_as  The meet's setting; 'country' outside a meet.
 * @property {?('state'|'province'|'home_nation'|'region')} region_label  What the org calls its regions, null = none.
 */

/**
 * @typedef {Object} ArchiveResultsPayload
 * GET /api/archive/:eventId/results, the completed-event recap.
 *
 * @property {ArchiveEventMeta} event
 * @property {StandingsRow[]}   standings  With rank; no public_id / is_tied_on_total here.
 * @property {{code: string, gold: number, silver: number, bronze: number}[]} medal_table  Completed event totals by representation.
 * @property {Object[]}         dives
 * @property {ScoreboardPanelRow[]} panel
 * @property {ScoreboardRecordMark[]} records  Records this event's dives currently hold.
 */

/**
 * @typedef {Object} ScoreboardRecordMark
 * A record one of this event's dives currently holds. Rides on
 * GET /api/scoreboard/:eventId and GET /api/archive/:eventId/results as
 * `records`, and matches a dive by competitor_id + dive_code + position
 * + score. Personal bests and first marks never appear here.
 * @property {'club'|'region'|'federation'|'continental'} scope
 * @property {string}  scope_id     the book's club / region / org id, or the continent key
 * @property {string}  scope_code   club / region short code, country code, or the continent key
 * @property {string}  height       e.g. '3m'; with scope, scope_id, gender, dive_code and position it names the book
 * @property {boolean} official     false for an unclaimed region or country
 * @property {'Male'|'Female'} gender
 * @property {string}  competitor_id
 * @property {string}  dive_code
 * @property {string}  position
 * @property {number}  score
 * @property {number}  prev_score   the record this one beat
 */

/**
 * @typedef {Object} ScoreboardPayload
 * @property {StandingsRow[]}      standings
 * @property {Object[]}            history
 * @property {ScoreboardUpcomingRow[]} upcoming
 * @property {ScoreboardPanelRow[]} panel
 * @property {ScoreboardRecordMark[]} records
 */

// ---- /api/records ------------------------------------------------

/**
 * @typedef {Object} RecordRow
 * One row of GET /api/records (public). A bare array of these, sorted by
 * board height, dive code, position, then gender.
 *
 * @property {string}  id
 * @property {'personal'|'club'|'region'|'federation'|'continental'} scope
 * @property {string}  scope_id     uuid, or the continent key for 'continental'
 * @property {string}  scope_name   club / region / federation name, the continent, or the diver for 'personal'
 * @property {'Male'|'Female'|null} gender  Which book (migration 094). null = an old row that couldn't be resolved; the /records page hides those.
 * @property {string}  height       board_height, e.g. '3m'
 * @property {string}  dive_code
 * @property {string}  position     A / B / C / D
 * @property {string}  score        numeric, arrives as text; always above 0 (a failed dive never sets one)
 * @property {string|null} prev_score  what this record beat; null for a first mark
 * @property {string}  set_at       when the dive that set it was scored
 * @property {string|null} holder_id
 * @property {string|null} holder_name
 * @property {string|null} holder_country_code  the holder's federation country
 * @property {boolean} holder_deleted  the account is gone, so don't link /profile/:id
 * @property {string|null} event_id  null once the event is deleted
 * @property {string|null} event_name
 * @property {boolean} official     false for a region or country nobody has claimed yet
 * @property {string|null} book_org_id  the federation the club / region / national book belongs to; null for personal and continental
 * @property {string|null} dd       from the dive directory, arrives as text
 * @property {string|null} description
 */

/**
 * @typedef {Object} ActiveOrg
 * One row of GET /api/orgs/active (public).
 * @property {string}      id
 * @property {string}      name
 * @property {string|null} country_code
 * @property {string}      slug
 * @property {'africa'|'americas'|'asia'|'europe'|'oceania'|null} continent
 * @property {'claimed'|'unclaimed'} claim_state  unclaimed = a country account the clubs started (migration 087)
 */

// ---- /api/events -------------------------------------------------

/**
 * @typedef {Object} EventListRow
 * GET /api/events. Every events column (e.*) plus the joined names below.
 * Only the fields the SPA leans on are listed.
 *
 * @property {string}      id
 * @property {string}      org_id
 * @property {string}      name
 * @property {'Upcoming'|'Live'|'Completed'|string} status
 * @property {string}      event_type
 * @property {string}      height
 * @property {string|null} [meet_id]
 * @property {string}      org_name
 * @property {string|null} [country_code]
 * @property {string|null} [meet_name]
 * @property {number}      participating_orgs_count
 * @property {boolean}     can_change_scores  Whether the caller may type in
 *   or correct a score here (manual entry, PUT /api/scores/:id, conflict
 *   resolution, dive-off results): the host's meet managers only, per
 *   scoreAuthority in lib/middleware.js. Always false for anonymous callers.
 * @property {EntryEligibility} [entry_eligibility]  Only when the caller
 *   holds the diver role: may they themselves enter this event.
 */

/**
 * @typedef {Object} ScoreAuthorityRefusal
 * The 403 body from any hand-entered score write the host-org rule
 * turned away.
 *
 * @property {string} error  Names who can, e.g. "Only the host club's admins
 *   and meet managers can change scores on this event".
 * @property {'score_authority'} code
 * @property {'club'|'region'|'org'} host
 */

// ---- /api/coach/events ------------------------------------------

/**
 * @typedef {Object} CoachEligibility
 * @property {boolean}     host_federation
 * @property {boolean}     invited_federation
 * @property {boolean}     can_submit
 * @property {boolean}     can_withdraw
 * @property {boolean}     read_only
 */

/**
 * @typedef {Object} CoachEventRow
 * @property {string}      event_id
 * @property {string}      event_name
 * @property {string}      height
 * @property {string}      event_type
 * @property {string}      status
 * @property {string|null} [meet_id]
 * @property {string|null} [meet_name]
 * @property {string|null} [entries_close_at]
 * @property {string|null} [dive_list_locks_at]
 * @property {number}      total_rounds
 * @property {number}      squad_entered_count
 * @property {CoachEligibility} coach_eligibility
 */

// ---- /api/coach/dive-lists/:event_id ----------------------------

/**
 * @typedef {Object} CoachDiveListDive
 * @property {number}      round_number
 * @property {string|null} [dive_id]
 * @property {string|null} [dive_code]
 * @property {string|null} [position]
 * @property {number|string|null} [dd] PostgreSQL numeric fields may arrive as text.
 * @property {string|null} [description]
 */

/**
 * @typedef {Object} CoachDiveListDiver
 * @property {string}      diver_id
 * @property {string}      full_name
 * @property {string|null} [country_code]
 * @property {string|null} [club_name]
 * @property {string|null} [club_code]
 * @property {string}      org_id
 * @property {CoachDiveListDive[]} dives
 * @property {string|null} [partner_id]
 * @property {string|null} [partner_name]
 * @property {string|null} [confirmed_at]
 * @property {string|null} [withdrawn_at]
 * @property {boolean}     is_reserve
 * @property {number|null} [reserve_position]
 * @property {EntryEligibility} entry_eligibility  The event's gender / age group
 *   against this diver; can_submit is false when it isn't allowed.
 * @property {CoachEligibility} coach_eligibility
 */

/**
 * @typedef {Object} CoachDiveListsResponse
 * @property {Object}      event
 * @property {string}      event.id
 * @property {string}      event.name
 * @property {string}      event.height
 * @property {string}      event.event_type
 * @property {string}      event.status
 * @property {number}      event.total_rounds
 * @property {Object|null} [event.round_rules]
 * @property {string|null} [event.entries_close_at]
 * @property {string|null} [event.dive_list_locks_at]
 * @property {string|null} [event.meet_id]
 * @property {string|null} [event.meet_name]
 * @property {CoachEligibility} event.coach_eligibility
 * @property {Array<{round_number:number,dive_id:string|null,height:number|null}>} event.prescribed_rounds
 * @property {CoachDiveListDiver[]} divers
 */

// ---- claims (lib/claims.js, migrations 089 + 092) -----------------

/**
 * @typedef {Object} Claim
 * One row of GET /api/claims. Withdrawn claims come back to their
 * claimant, and to anyone who could see them while they were live.
 *
 * @property {string}  id
 * @property {'org'|'region'} target_kind
 * @property {string}  target_name      the country's name for a national claim
 * @property {?string} region_code
 * @property {string}  org_name
 * @property {string}  country_code
 * @property {string}  body_name
 * @property {?string} website
 * @property {boolean} domain_verified
 * @property {string}  claimant_name
 * @property {string}  claimant_since
 * @property {'parent'|'clubs'|'regions'|'sysadmin'} approver
 * @property {'open'|'escalated'|'approved'|'rejected'|'withdrawn'|'revoked'} status
 * @property {?string} status_reason    English, shown as-is
 * @property {boolean} activated        false until the claimant verifies their email
 * @property {?string} closes_at
 * @property {string}  created_at
 * @property {{eligible: number, approvals: number, objections: number}} tally
 * @property {string[]} objections      reasons, sysadmin only (empty otherwise)
 * @property {boolean} mine
 * @property {{voter_id: string, name: string, vote: ?('approve'|'object')}[]} my_votes
 * @property {boolean} can_vote
 * @property {boolean} can_decide       only once activated
 * @property {boolean} can_revoke
 */

/**
 * @typedef {Object} ClaimRevokeResult
 * POST /api/claims/:id/revoke. Everything the revoke took back, so the
 * sysadmin can re-grant anything that should have stayed.
 *
 * @property {true} ok
 * @property {Object} removed
 * @property {{user_id: string, full_name: string, role: 'org_admin'|'meet_manager'|'referee'}[]} removed.org_roles
 *   referee only when granted since the approval by someone other than a sysadmin
 * @property {{user_id: string, full_name: string, club_id: string, club_name: string}[]} removed.club_admins
 * @property {{user_id: string, full_name: string, region_id: string, region_name: string}[]} removed.region_admins
 * @property {{user_id: string, full_name: string, event_id: string, event_name: string}[]} removed.event_managers
 *   event manager seats handed out (or held) under the claim since it was approved
 * @property {{id: string, body_name: string}[]} removed.region_claims
 *   region claims the federation approved, revoked along with it
 * @property {{id: string, name: string}[]} activated_clubs
 *   clubs that were waiting on the federation's approval (migration 096)
 *   and joined when the claim went; empty for a region claim
 */

// ---- guardians (migration 083) --------------------------------------

/**
 * @typedef {Object} GuardianSearchResult
 * GET /api/guardians/search?q=. Live members of the caller's own
 * federation, at least two characters of name, up to 20. Names and club
 * only; the link request checks the age.
 *
 * @property {string}  id
 * @property {string}  full_name
 * @property {?string} club_name
 */

/**
 * @typedef {Object} GuardianLink
 * GET /api/guardians/my-dependents. Approved links only by default, which
 * is what the payments "Paying for" picker wants. ?include=pending adds
 * the ones still waiting for a decision (the Dependents page passes it;
 * pending ones sort last, and include_pending=1 is the old spelling).
 * POST /api/guardians/:id/revoke ends an approved link or withdraws a
 * pending one.
 *
 * @property {string}  guardian_link_id
 * @property {'approved'|'pending'} status
 * @property {string}  id               the dependent's user id
 * @property {string}  username
 * @property {string}  full_name
 * @property {?string} date_of_birth
 */

/**
 * @typedef {Object} GuardianRequest
 * GET /api/guardian-requests. The pending links the caller decides with
 * POST /api/guardian-requests/:id/review { decision }. An org admin gets
 * their org's (the sysadmin every org's); where there's no federation a
 * club admin gets the ones for children in their club and a region admin
 * the ones for their region's clubs (lib/guardian-requests.js).
 *
 * @property {string}  id
 * @property {'pending'} status
 * @property {string}  requested_at
 * @property {string}  org_id
 * @property {string}  guardian_id
 * @property {string}  guardian_name
 * @property {string}  guardian_username
 * @property {string}  dependent_id
 * @property {string}  dependent_name
 * @property {string}  dependent_username
 * @property {?number} dependent_age    whole years, null without a birthday
 * @property {?string} club_name        the child's club
 * @property {?string} [dependent_dob]  org admins and the sysadmin only
 */

/**
 * @typedef {Object} UserManagerRow
 * One member in GET /api/users (routes/users.js), the org admin's User
 * Manager list; the sysadmin gets every org's.
 *
 * @property {string}   id
 * @property {string}   username         a junior's is made up and never shown
 * @property {string}   full_name
 * @property {boolean}  is_system_admin
 * @property {?string}  email
 * @property {?string}  email_verified_at
 * @property {boolean}  is_junior        a junior profile (migration 107): no sign-in at all
 * @property {?string}  date_of_birth    YYYY-MM-DD
 * @property {?string}  gender
 * @property {?string}  nationality
 * @property {?string}  suspended_at
 * @property {string}   org_id
 * @property {string}   org_name
 * @property {?string}  country_code
 * @property {?string}  org_slug
 * @property {?string}  club_id
 * @property {?string}  club_name
 * @property {?string}  club_code
 * @property {string[]} org_roles
 */

// ---- junior divers (migration 107) -----------------------------

/**
 * @typedef {Object} JuniorProfile
 * GET /api/juniors (routes/juniors.js). A diver under 13 the caller looks
 * after, coaches, or runs the club of (lib/juniors.js). Nobody signs in to
 * one. date_of_birth and handover only come to someone who manages it.
 *
 * @property {string}  id
 * @property {string}  full_name
 * @property {?string} date_of_birth    YYYY-MM-DD, managers only
 * @property {?number} age
 * @property {?string} gender           'female' | 'male' | 'other'
 * @property {?string} club_id
 * @property {?string} club_name
 * @property {'pending'|'active'} status
 * @property {'parent'|'coach'|'club'|'org'} created_as
 * @property {string}  created_at
 * @property {{ link_id: string, user_id: string, full_name: string, username: string,
 *   status: 'pending'|'approved' }[]} parents
 * @property {{ guardian: ?('approved'|'pending'), coach: boolean, club_admin: boolean, added: boolean }} you
 * @property {{ manage: boolean, remove: boolean, hand_over: boolean }} can
 * @property {?{ email: string, sent_at: string, expires_at: string }} handover
 */

/**
 * @typedef {Object} JuniorQueue
 * GET /api/juniors/pending: what the caller confirms, on the diver-request
 * ladder. Juniors go to POST /api/juniors/:id/review, parent links to
 * POST /api/guardian-requests/:id/review.
 *
 * @property {{ id: string, full_name: string, gender: ?string, age: ?number, club_name: ?string,
 *   created_as: 'parent'|'coach'|'club'|'org', created_at: string,
 *   added_by: { full_name: ?string, username: ?string }, possible_duplicate: boolean }[]} juniors
 * @property {{ id: string, requested_at: string, junior_id: string, junior_name: string, age: ?number,
 *   club_name: ?string, parent: { full_name: string, username: string } }[]} parent_links
 */

/**
 * @typedef {Object} JuniorOptions
 * GET /api/juniors/options: the clubs a junior can be added to, and as
 * what. confirmed_as lists the ways that start confirmed.
 *
 * @property {{ id: string, name: string, as: ('parent'|'coach'|'club'|'org')[],
 *   confirmed_as: ('parent'|'coach'|'club'|'org')[] }[]} clubs
 * @property {string[]} genders
 * @property {number} minimum_age
 */

// ---- ops --------------------------------------------------------

/**
 * @typedef {Object} OpsStatus
 * GET /api/ops/status (routes/ops-status.js). Public, no-store, always a
 * 200: `ok` goes false when the database doesn't answer. The backup,
 * restore_check and deploy blocks come from the JSON files the ops
 * scripts write to OPS_STATE_DIR (lib/ops-state.js), and every field in
 * them is null when its file is missing or unreadable. The shape is shared
 * with the external monitor, so change it there too.
 *
 * @property {boolean} ok               process up and a trivial DB query worked
 * @property {?number} schema_version
 * @property {string}  time             ISO, the server's now
 * @property {{
 *   last_attempt_at: ?string,
 *   last_success_at: ?string,
 *   last_ok: ?boolean,
 *   offsite: 'ok'|'failed'|'not_configured'|null,
 *   size_bytes: ?number,
 * }} backup                           scripts/ops/backup-db.sh, the newest local dump
 * @property {{ last_run_at: ?string, ok: ?boolean }} restore_check
 *   scripts/ops/restore-check.sh, the weekly scratch restore
 * @property {{ last_at: ?string, ok: ?boolean, sha: ?string }} deploy
 *   deploy.sh, sha is the 7-character short commit it deployed (or tried to)
 * @property {{ window_minutes: number, server_errors: number, requests: number }} errors
 *   5xx and total responses from this process over the last 15 minutes,
 *   from zero again after a restart (lib/request-window.js)
 */

// Force this file to be a module so import('@/types') works in
// editors that need an export to consider it an importable module.
export {}

/**
 * Short-lived admission credential for the native websocket only. Never persist.
 * @typedef {Object} NativeSocketTicket
 * @property {string} ticket
 * @property {string} user_id
 */

/**
 * The signed-in judge's panel assignments from GET /api/judge/my-events.
 * @typedef {Object} JudgeAssignedEvent
 * @property {string} id
 * @property {string} name
 * @property {'Upcoming'|'Live'|'Completed'} status
 * @property {number} number_of_judges
 * @property {number} total_rounds
 * @property {string|null} meet_id
 * @property {string|null} meet_name
 */

/**
 * GET and POST /api/game/high-scores/:event. Totals are integer hundredths.
 * @typedef {Object} GameHighScores
 * @property {Array<{id: string, initials?: string, nickname?: string, total: number}>} scores
 * @property {boolean} [posted] Whether the submission set a new personal best for this tag in any period.
 */

/**
 * @typedef {Object} DirectoryRequest
 * @property {string|null} org_id
 * @property {string|null} region_id
 * @property {string|null} club_name
 * @property {string} id
 * @property {'club'|'federation'|'club_claim'} kind
 * @property {string} name
 * @property {string|null} country_code
 * @property {string|null} region_name
 * @property {string|null} org_name
 * @property {string} user_id
 * @property {string} full_name
 * @property {string|null} note
 * @property {string} created_at
 * @property {'pending'|'approved'|'rejected'|'revoked'|'cancelled'} status
 */
/**
 * @typedef {Object} DirectoryInbox
 * @property {DirectoryRequest[]} mine
 * @property {DirectoryRequest[]} review
 * @property {{id: string, name: string}|null} claimable
 */
