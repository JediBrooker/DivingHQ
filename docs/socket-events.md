# Socket.IO event registry

For event updates, spectators receive only the published fields. Protected competitors use the same event-specific identifier in live state, score updates, corrections, records, referee calls, and acknowledgements as on the scoreboard. Private correction notes, previous holder names, and personal records for protected competitors are withheld. The server checks the assignment, session version, and required second factor before sending official details.

Every event the server listens for or emits, with the auth gate, the
expected payload shape, and the broadcast scope. If you add a new
event, add it here in the same commit — agents reviewing the wire
should be able to see the whole surface in one file.

The browser/API handshake auth is **soft**: spectators connect with no token (the SPA
authenticates off the httpOnly session cookie; a `token` in the handshake
auth also works) and that's intentional, but every privileged event has to
check the caller before mutating anything. How that's done today:

- The Control Room events (`set_active_diver`, `announce_score`, the three
  `referee_*` actions, `meet_hold`, `meet_resume`) go through
  `guardControl` in `routes/socket.js`: `socketRequireRole(socket)`
  (signed in, not in maintenance mode), then `socketCanManageEvent`
  (`lib/middleware.js`: a UUID event id, token version current (roles that
  changed since the handshake are reloaded in place, `refreshSocketSession`,
  rather than refused), event in
  the caller's org, one of the control roles or a delegate of the event),
  then a per-(action, user) rate limit. `claim_event_control` runs the same
  two gates without the rate limit.
- `submit_score` and `judge_signal` pass `socketRequireRole(socket)` and
  then do their own checks (judge/referee role or a seat on the event's
  panel, token version).
- `notification:ack` needs no role and asks `socketMaintenanceBlocked`
  directly.

The bundled native apps use `auth.ticket`, obtained with their native HTTP
session cookie from `GET /api/auth/socket-ticket` (`verifyToken`, no-store).
The ticket has a dedicated type and audience, expires within 30 seconds and
cannot authenticate an HTTP request. Every native reconnect obtains a fresh
ticket; malformed, expired or revoked tickets reject the handshake instead of
silently connecting as a spectator. The original session expiry bounds the
native socket's lifetime, and the same per-action token-version and role gates
still apply. Sessions longer than Node's timer limit reconnect after roughly
24.8 days to reauthenticate, avoiding timer overflow; the default eight-hour
session is unchanged. `auth.token: 'spectator'` explicitly opts out of both cookie and
ticket authentication. See `docs/native-apps.md` for the transport boundary.

Maintenance mode is the one check, `socketMaintenanceBlocked`, which
`socketRequireRole` and `socketCanManageEvent` both run (details below the
client-to-server heading).

Refusals from those gates arrive as `unauthorized` (see below) and, where
the client passed an ack callback, as `{ ok: false, error }` on the ack.

---

## Server → client (`io.emit` or `socket.emit`)

| Event | Payload | Sent when |
|---|---|---|
| `result_visibility_changed` | `{ event_id }` | A publication decision changed. Refresh the displayed results and active diver. For spectators, `state_update` shows a named junior’s approved entry club and meet code on new scoreboards. An event code or an earlier name-only permission hides both. Junior IDs remain event-specific. |
| `state_update`            | `{ event_id, diverName, country_code, club_name, club_code, diveCode, description, round_number, status, … }` | A diver becomes active in the Control Room (to room `event:<id>`), or in reply to `get_active_diver`. On connect, a signed-in socket also gets the current diver of each event it judges on (`event_judges`) or drives (a meet_manager / referee / org_admin role in the host org), all of them for a sysadmin; nobody else gets a replay. The judge screen takes the same dive arriving again as a replay, not a new diver: it keeps the keypad as it was and re-reads the dive's scores from `GET /api/events/:id/dive-scores`, so a judge who has scored stays shut after a reconnect or a reload. The Control Room does the same for its pool: whenever it lands on a dive it didn't watch (the server's diver on load, a reconnect, a pick-up from the history after an undone finalise) it rebuilds that dive's tiles from `GET /api/events/:id/dive-panel`, so Next or Finalise arms on a panel that finished out of sight. Everything sent while its socket was down only went to the room, so a reconnect reads the dive this way (a re-dive's set-aside panel comes off and disarms Next, a Failed or Cap's awards come back held) and re-reads the queue for a `roster_changed` it missed. A diver for an event the judge screen has just shown as finished is ignored, until the Live adopt puts that event back in its URL. |
| `score_received`          | `{ event_id, competitor_id, round_number, score, judge_id, judge_number }`, built from the checked values, never an echo of the client's object; `score` is the value stored, which a referee Failed or cap call on the dive may have brought down | A judge submits a score. Broadcast to everyone watching the meet. When the judge's value lost to an earlier manual entry, only the judge's own socket gets it, with the operator's `score` and `superseded_by: 'manual_entry'`. |
| `score_rejected`          | `{ reason: 'not_authenticated' \| 'insufficient_role' \| 'maintenance' \| 'token_revoked' \| 'not_on_panel' \| 'event_not_live' \| 'bad_payload' \| 'bad_round' \| 'bad_score' \| 'rate_limited' \| 'server_error', message?: string }` | A submit_score from this socket failed validation. Sent only to the offending socket; the submit's ack carries the same `reason` as `error`. `maintenance` means the platform is in maintenance mode (non-sysadmins can't score until it's lifted; the judge's outbox keeps the mark, retries a few times, then holds it as failed for a manual resend). `bad_score` covers anything that isn't a number or a plain numeric string in 0-10 half points, `null` and `""` included. `event_not_live` is final: the judge's outbox closes the entry on it (status `rejected`, no retries, left out of the offline banner) and the judge screen says the event has finished and which score wasn't recorded. A refusal that comes back while the judge is on another screen (the outbox drains on every route) is said the next time the judge screen opens; the entry is marked acknowledged once it has been, so it's said once. |
| `score_corrected`         | `{ event_id, competitor_id, round_number, score_id, old_score, new_score, reason, actor_user_id }`; after a referee call just `{ event_id, competitor_id, round_number, reason: 'referee:failed' \| 'referee:cap(<n>)' }` | A score was changed by hand over HTTP: a correction (`PUT /api/scores/:id`) or a conflict settled with the judge's value (`POST /api/conflicts/:id/resolve`). Only someone the host-org score rule lets in can do either (`scoreAuthority` in `lib/middleware.js`: the host club's, the host region's, or for its own meets the org's admins and meet managers, never another level's). Also sent after a referee Failed or Cap, right behind `referee_action_failed` / `referee_action_cap`. To room `event:<event_id>`, so other operators and the scoreboard re-pull; the scoreboard drops its cached copies of the event's score reads first (`invalidateEventScores`), or a correction inside the cache's 5s (live) or 24h (recap) window re-read the old numbers. When it's for the dive still on the board, the scoreboard also asks `get_active_diver` again with an ack, so the live pills and Dive Total under the performer take the corrected value (the payload has no judge number to patch a single pill with). |
| `final_score_announced`   | `{ event_id }` to spectators for a refresh. Assigned officials also receive standings | Announcer presses "Announce" in the Control Room. The scoreboard refetches its standings on receipt. |
| `referee_action_failed`   | `{ event_id, competitor_id, round_number }`, built from the checked values, never an echo of the caller's object | Referee marks a dive failed (WA 8.6.6: 0 points). The server has already set every stored score for the dive to 0 and holds any award still to come to 0. Screens already showing the dive's awards hold them to the call (`heldAward` in `useScoreTrim.js`): the Control Room pool's tiles (`applyRefereeCall`), the scoreboard's live pills and dive total, the judge screen's panel. `score_corrected` follows for History and Standings. |
| `referee_action_cap`      | `{ event_id, competitor_id, round_number, cap_value }`, built from the checked values; `cap_value` is the maximum actually applied (the Control Room sends 2.0) | Referee declares a maximum award (WA 8.4.7): every stored score above `cap_value` comes down to it, and later awards are held to it. Same screens as `referee_action_failed` bring the awards they show down to `cap_value`. `score_corrected` follows. |
| `referee_action_redive`   | `{ event_id, competitor_id, round_number }`, built from the checked values | Referee orders a re-dive. The judge screen reopens its keypad and clears the panel for that dive, the Control Room resets the pool's tiles and disarms Next (`applyRedive`), and the scoreboard clears its live pills. |
| `record_broken`           | `{ event_id, round_number, scope: 'personal' \| 'club' \| 'region' \| 'federation' \| 'continental', scope_id, scope_name, scope_code, official, gender: 'Male' \| 'Female', height, dive_code, position, score, prev_score \| null, holder_id, holder_name, prev_holder_name \| null }` | A completed individual dive set one or more records (`lib/records.js` `checkAndApplyRecords`), or a dive that was already scored went up and now holds a book (`recomputeRecordKeys`, after a score correction, a resolved conflict, a manual-entry fix, a judge scoring again after a redive). A dive whose total went down is never announced; its books are replayed quietly and the scoreboard cache dropped. A dive worth 0 points (a referee Failed call, WA 8.6.6) never sets or keeps a record: after a Failed call on a record holder the replay hands the book back to the mark it beat, or empties it. One emit per book, to room `event:<event_id>`, server-only. `scope_code` is the short label (club or region short code, country code, or the continent key); `prev_score` is null for a first mark; `official` is false for an unclaimed region or country. The scoreboard cache is dropped just before the emit. `ScoreboardView` turns club / region / federation / continental marks with a `prev_score` into the record chip (standard scoreboard and recap only, never broadcast or overlay), and drops any mark it already had in the same book (`scope`, `scope_id`, `gender`, `height`, `dive_code`, `position`), since that dive doesn't hold it any more; the same marks ride on `GET /api/scoreboard/:id` and `GET /api/archive/:id/results` as `records` for anyone who loads the page later. |
| `meet_held`               | `{ event_id, reason \| null, since: <ms epoch> }` | Operator holds the meet, or a new client joins while a hold is active. |
| `roster_changed`          | `{ event_id, competitor_id, change: 'withdrawn' }` | A coach withdrew a diver from the event (`POST /api/coach/dive-lists/:event_id/:diver_id/withdraw`, allowed while it's Live). Sent to room `event:<event_id>`, server-only, after the scoreboard cache is dropped. Ids only: spectators share the room and the withdrawal reason can be medical. `ControlViewV2` re-reads that pool's roster (`refreshPoolRoster` / `rebaseQueue`: the stage stays on the same diver, even the withdrawn one mid-dive) and warns the operator with the diver's name from the fresh roster. The pool's queue only holds competing rows (`competingQueue`), and advancing steps over withdrawn rows and reserves regardless (`nextQueueIndex`). |
| `meet_resumed`            | `{ event_id }` | Operator resumes the meet. |
| `venue.scoreboard_state`  | Canonical venue payload from `lib/venue-state.js` | Emitted to `venue:<event_id>` subscribers after subscribe, active-diver changes, score changes, score announce, hold, and resume. Used by hardware bridges. |
| `unauthorized`            | `{ reason: 'not_authenticated' \| 'insufficient_role' \| 'maintenance' \| 'missing_event_id' \| 'bad_event_id' \| 'event_not_found' \| 'wrong_org' \| 'token_revoked' \| 'server_error' }` | A privileged event was refused: anonymous or under-roled socket, maintenance mode (non-sysadmins), an `event_id` that's missing or not a UUID, an event outside the socket's org, a revoked session, or a server-side failure while checking. The Control Room events also ack `{ ok: false, error }`. |
| `referee_action_rejected` | `{ reason: 'bad_round' \| 'bad_cap_value' \| 'event_not_live' \| 'server_error', message?: string }` | A `referee_failed_dive` / `referee_cap_scores` / `referee_redive` passed the gate but couldn't be applied: `event_not_live` when the event isn't Live. Sent only to the offending socket; the action's ack carries the same reason as `error`. |
| `conflict_pending`        | Officials only. `{ conflict_id, action_type: 'submit_score_vs_manual_entry', actor_id, actor_local_time, target: { event_id, competitor_id, round_number, judge_id }, existing_value: { score, source: 'manual_entry' }, proposed_value: { score, source: 'judge_direct' }, resolution_required_by: 'operator', created_at }` | A judge's (usually offline-queued) score arrived for a slot the operator already filled by manual entry, with a different value. The operator's value stands; the Control Room's review tray shows the mismatch. To room `event:<event_id>`. The judge's own socket gets a `score_received` with `superseded_by: 'manual_entry'`. Never sent for a row a `referee_redive` set aside: the operator's mark there was for the thrown-out dive, so the judge's goes in as theirs for the new one. |
| `judge_signal`            | Officials only. `{ event_id, competitor_id, round_number, judge_id, judge_number, signaled }` | A panel judge toggled "Signal Referee" on the keypad. `judge_id`/`judge_number` come from `event_judges`, never the wire. To room `event:<event_id>`; the Control Room highlights that judge's tile. |
| `event_control_granted`   | `{ event_id }` | This socket claimed exclusive event progression. Protocol 2 adds private `control_token` and `lease_ms` (30 seconds), sent only to the claimant. The acknowledgement also includes `active` (the canonical active diver or null). Tokens never appear in public state. |
| `event_control_conflict`  | `{ event_id, sameUser }` | Another live socket already holds the lease. To the claiming socket; `sameUser` is true when it's the same account in another window. The claimant cannot advance this event until it explicitly takes over or the holder releases/expires. |
| `event_control_lost` | `{ event_id }` | Explicit takeover revoked this socket's progression lease. Stop timers and require a new deliberate claim. |
| `event_control_contested` | `{ event_id, sameUser }` | Someone else just tried to claim a lease this socket holds. To the holder only. |
| `notification`            | `{ id, category, title, body, data, action_url, expires_at, created_at }` | `lib/push.js` `sendNotification` fanned a notification out. To room `user:<id>` (every socket joins its own user room at connect), in parallel with Web Push. `data.actions` carries any action buttons (the referee sign-off has Approve/Deny). The dashboard refetches its bundle on a `referee_signoff` one so the referee desk and its chip show the request straight away. An `event_live` notice with `data.role: 'judge'` also sends a judge screen that's still waiting for an event to look for its Live panel. |
| `referee_signoff_response` | `{ event_id, request_id, decision: 'approved' \| 'declined' \| 'expired', by_user_id }` | A dive-order sign-off request closed. `approved` / `declined`: the referee answered (the in-app banner, the notification's own Approve/Deny, the handoff code, or signing in at the operator's laptop, which closes their pushed request too). `expired`: the operator withdrew it (Cancel, `POST /api/events/:id/dive-order/sign-off/request/:requestId/cancel`), a newer request or code replaced it, the order was signed off another way (the manager attesting with `POST /api/events/:id/dive-order/sign-off`, or a different referee signing in at the laptop), or the referee answered after it ran out or after the order no longer needed it (already signed off, or the event left Upcoming: that answer gets a 409 and changes nothing); `by_user_id` is whoever closed it. Every close goes through `closeSignoffRequests` in `routes/control-room-signoff.js`, which retires the request's notification in the same statement. Sent through `push.emitEvent` to rooms `event:<event_id>`, `user:<requested_by>` and `user:<target referee>` in one emit, so the manager's SignoffModal leaves its waiting state, every device of the referee's drops the request's Approve/Deny banner (`usePush`) and their open dashboard drops the request. A device whose socket was down when the close went out (a phone that locked) asks after every sign-off banner it still shows when it reconnects, through `GET /api/events/:id/dive-order/sign-off/request/:requestId`, and drops the closed ones. The Control Room's Setup stage joins `event:<id>` while the event is Upcoming and takes an `approved` for its event whoever asked and whether or not its dialog is open (closing the dialog leaves the request out), so the checklist moves on to Start Event without a reload. The user room is the one that matters: sign-off happens while the event is Upcoming and the Control Room only joins `event:<id>` once it's Live. The dialog also polls `GET /api/events/:id/dive-order/sign-off/request/:requestId` every 3 s (and on reconnect) while it waits, so a missed message still lands. |
| `schedule:conflict_dismissed` | `{ meet_id, action: 'dismiss' \| 'undismiss' }` | A scheduler conflict was dismissed or un-dismissed via the editor-only API. Drawer clients refetch `/api/meets/:id/conflicts` on receipt. The broadcast is intentionally minimal and does not include personnel labels. |
| `schedule:block_updated`      | `{ meet_id, session_id, block_id?, created?, session_updated? }` | A Phase 3 manual edit landed (`PUT /api/blocks/:id`, `POST /api/sessions/:sessionId/blocks`, or `PUT /api/sessions/:id`). Other timeline tabs refetch `/sessions` and update inline. The broadcast is intentionally minimal; conflict details stay behind `/api/meets/:id/conflicts`. |
| `schedule:block_deleted`      | `{ meet_id, session_id, block_id }` | A schedule block was deleted via `DELETE /api/blocks/:id`. Other tabs refetch the schedule. |
| `schedule:session_duplicated` | `{ meet_id, source_session_id, session_id }` | A session was cloned forward via `POST /api/sessions/:id/duplicate`. Other tabs refetch `/sessions`. |
| `event_status_changed`        | `{ event_id, org_id, from, to }` | `PUT /api/events/:id/status` flipped an event (Upcoming / Live / Completed). Sent to rooms `event:<id>`, `org:<host org>`, `org:<each participating org>` and `sysadmins` (every signed-in socket joins `org:<its org>`, and a sysadmin also `sysadmins`, on connect), the people whose dashboard pulse lists the event. The dashboard refetches its pulse; the spectator scoreboard patches its event row so it flips between the live board and the recap; the diver's meet-day page (`/me/meet/<event>`) re-reads its bundle, so its LIVE pill, next dive and targets follow a finalise (it re-reads on reconnect too, for a flip it missed); the Control Room reconciles its event list and stands up (or drops) live pools. On the judge screen, a screen with no event yet (`/judge`, opened before the start) looks for its Live panel when `to` is `Live` (an event it had shown as finished going back to Live takes that notice down first, so an undone finalise with no diver announced doesn't leave the keypad shut), and the event it's judging going off Live (or straight to Completed) clears the diver, locks the keypad and says the event is over, then waits for the next Live panel the same way. The broadcast can be missed, so the judge screen also asks `GET /api/judge/my-events` on open, reconnect and wake, and a score refused with `event_not_live` lands on the same notice. |
| `role_request_created`        | `{ org_id, requested_role }` | Someone asked for a role requiring review (excludes automatic Diver access) at signup (`POST /api/auth/register`) or later from their profile (`POST /api/role-requests`). The dashboard's pulse strip refetches its pending count. Public broadcast, no names; who may see the request is decided by the REST fetch. |
| `schedule:shifted`            | `{ meet_id, shifted_block_ids: [...], delta_seconds }` | Phase 4 live re-flow committed — `POST /api/blocks/reflow` shifted every listed block forward by `delta_seconds` and appended a `schedule_block_shifts` ledger row per block. Timeline tabs refetch `/api/meets/:id/sessions` so the new windows appear. Public broadcast, with no personnel labels. |

Not emitted, despite what you might read in `lib/idempotency.js`'s usage
comment: `action_result` and `error`. The one socket write that's
idempotent (`submit_score`) replays a cached result as `score_received`.

---

## Client → server (`socket.on` handlers)

The meet-control events below go through `socketCanManageEvent`
(`lib/middleware.js`). The event has to be in the socket's org, and the
socket needs one of the listed roles **or** has to be a delegate for that
event: an `event_managers` row, or admin of the club hosting the event's
meet (`meets.host_club_id`, migration 087). That second path is how a club
in a country with no federation on DivingHQ runs its own meets.

Every async handler runs through a small wrapper in `routes/socket.js`
(`on(name, handler)`): a throw is logged and, when the client passed an
ack callback, answered with `{ ok: false, error: 'server_error' }`. A
rejected socket listener used to be an unhandled rejection, which ends a
Node 20 process. An id has to be a UUID string (`isUuid`, `lib/uuid.js`;
an array holding one isn't), and a malformed `event_id` is refused before
any DB work: `unauthorized` with reason `bad_event_id` on the Control
Room events and `claim_event_control`, `bad_payload` on `submit_score`
(which checks `competitor_id` the same way), and silently everywhere
else.

Maintenance mode (the `maintenance` feature flag) refuses every socket
write from a non-sysadmin. The check is `socketMaintenanceBlocked`
(`lib/middleware.js`): `socketRequireRole(socket)` runs it at the top of
the Control Room events (`guardControl`), `submit_score`, `judge_signal`
and `claim_event_control`, `socketCanManageEvent` runs it again with the
event check, and `notification:ack`, which needs no role, asks it
directly. A refused write gets ack `{ ok: false, error: 'maintenance' }`
(`score_rejected` reason `maintenance` for a score).

| Event | Required role | Payload | Notes |
|---|---|---|---|
| `subscribe_event`         | none (any socket)             | `{ event_id }` | Joins room `event:<event_id>`. How a spectator, judge or Control Room gets that event's broadcasts. The id must be a UUID (anything else is ignored), and one socket sits in at most 50 event rooms: joining a 51st drops the room it touched longest ago (joins through `get_active_diver` / `get_meet_hold` count as touches). |
| `claim_event_control` | `guardControl` (control roles or delegate; maintenance/token-version checked) | `{ event_id, protocol?: 2, takeover?: true }` | Claim exclusive progression; an occupied event returns `control_conflict`. `takeover: true` explicitly transfers it, emitting `event_control_lost` to the former holder. Protocol 2 returns a private token and 30-second lease; heartbeat every 10 seconds. Legacy leases last until disconnect or takeover. |
| `renew_event_control` | `guardControl` plus owning socket/token | `{ event_id, control_token }` | Extend a current generation 30 seconds. An expired/replaced generation returns `control_lost`; never reacquires. |
| `release_event_control` | `guardControl` plus owning socket/token | `{ event_id, control_token }` | Release the current generation. Used on hidden page, navigation and deliberate release; disconnect also frees leases. |
| `judge_signal`            | signed in, seat on the event's panel (`event_judges`) | `{ event_id, competitor_id, round_number, signaled }` | Rate-limited per user, token version re-checked. Rebroadcast as `judge_signal` to the event room. A caller not on the panel, or a malformed `event_id` / `competitor_id`, is dropped silently. |
| `set_active_diver`        | meet_manager / referee / org_admin / sysadmin | Roster row + `diverName`, `diveCode`, `eventName`, `status` (built by `activeDiverPayload` in `src/lib/activeDiver.js`) | The server keeps and broadcasts a public copy: `paid_entry`, `competitor_org_id`, `competitor_org_name` and `dive_list_id` are dropped, and `club_name` / `club_code` are nulled unless the diver's club is approved (`clubs.status = 'active'`). That copy goes in `activeDivers[event_id]` (and `event_live_state`) so late-joiners see it. Readers run `normaliseActiveDiver` so a replayed payload without the display fields still renders. |
| `get_active_diver`        | none (any socket)             | `{ event_id }` | Read-only — joins the room (same rules as `subscribe_event`) and returns the current state to the asking socket only. Asked with an ack callback, it also answers with the scores already stored for the dive on the board, after the `state_update`: `{ ok: true, event_id, competitor_id, round_number, scores: [{ judge_number, score }] }` (`lib/dive-scores.js`, the same read as the judge screen's `GET /api/events/:id/dive-scores`: stored values, so already held to any referee call, and none a re-dive set aside), `{ ok: true, scores: null }` when nobody is on the board, `{ ok: false, error: 'not_found' }` when the caller may not see the event's scores (`canSeeEvent`, `lib/event-visibility.js`: Live and Completed for anyone, earlier only the host or a participating org), and `{ ok: false, error: 'rate_limited' }` past 20 a minute per socket. The spectator scoreboard asks this way when it opens an event, on every reconnect, and after a `score_corrected` for the dive on the board, so a board opened mid-dive, back from a dropped connection, or watching a correction to that dive shows the panel as it's stored. Without an ack (the judge screen, the Control Room) there's no DB read. |
| `submit_score`            | judge / referee / sysadmin    | `{ event_id, competitor_id, round_number, score, dive_id?, judge_number? }` | Server-trusted `judge_id = socket.userId`. Rate-limited (60/min/judge). Validates 0–10 in 0.5 steps, confirms event_judges membership. Over a row a `referee_redive` set aside, the mark is the judge's for the new dive and goes in as their own (`score_source` back to `judge_direct`), even when the operator typed the old one. Otherwise a sync that differs from an operator's manual entry is refused but still acked, `{ ok: true, superseded_by: 'manual_entry', response }` with the operator's value, and cached under its `idempotency_key` so a retry replays it. The idempotency hash covers the submission fields only (`event_id`, `competitor_id`, `round_number`, `dive_id`, `judge_id`, `judge_number`, `score`), and `actor_local_time` is kept only when it's a string. |
| `announce_score`          | meet_manager / referee / org_admin / sysadmin | `{ event_id, standings }` (the Control Room sends the focused pool's standings) | Re-broadcast as `final_score_announced`. `event_id` is required: the manage-event gate reads it, and a payload without it is refused as `missing_event_id`. |
| `referee_failed_dive`     | referee / meet_manager / org_admin / sysadmin | `{ event_id, competitor_id, round_number }` | Zeroes the scores already in, and stores the call on the dive-list row (`referee_call = 'failed'`, migration 102) so every award that lands afterwards is stored as 0 too (WA 8.6.6). Live events only, like `submit_score`: otherwise it acks `{ ok: false, error: 'event_not_live' }` and sends `referee_action_rejected`, and the same goes for cap and redive. Logged to `score_audit_log`, one row per score, or a single row with no judge when nobody has scored yet. The dive's record books are replayed (`recomputeRecordKeys`), so a record it set goes back to whoever held it before, or comes off the book if nobody else has done that dive: a 0-point dive never holds a record. The room hears `referee_action_failed` then `score_corrected`. |
| `referee_cap_scores`      | referee / meet_manager / org_admin / sysadmin | `{ event_id, competitor_id, round_number, cap_value }` | Caps the scores already in and stores the cap on the dive (`referee_call = 'cap'`, `referee_cap`), so a later award above it is stored as the cap (WA 8.4.7). Logged the same way as a failed dive. Record books replayed, as for a failed dive. The room hears `referee_action_cap` (with the `cap_value` applied) then `score_corrected`. |
| `referee_redive`          | referee / meet_manager / org_admin / sysadmin | `{ event_id, competitor_id, round_number }` | Logged. Clears any Failed or cap call on the dive. Marks the round's score rows `status = 'redive'` until each judge scores again, so records don't count the dive until the whole panel is fresh; any record the old total held is replayed away. Each judge's score for the new dive goes on `score_audit_log` even when it repeats their old mark (reason `re-scored after redive`), and so does a manual entry over a set-aside row, so the log shows who scored the second dive. The operator's manual entry (`POST /api/scores/manual-entry`) takes a set-aside row whoever wrote it: a judge's own row isn't the usual 409 there, since that judge hasn't scored the new dive, and the row becomes a `manual_entry` for it. The other way round, a judge's mark over the operator's set-aside entry isn't a clash with it (no `conflict_pending`), see `submit_score`. A clash raised before the redive can still be settled after it (`POST /api/conflicts/:id/resolve`), but the row stays set aside until the judge, or the operator, scores the new dive. |
| `meet_hold`               | meet_manager / referee / org_admin / sysadmin | `{ event_id, reason? }` | Updates in-memory `meetHolds[event_id]`. |
| `meet_resume`             | meet_manager / referee / org_admin / sysadmin | `{ event_id }` | Clears the hold. |
| `get_meet_hold`           | none (any socket)             | `{ event_id }` | Read-only — joins the room (same rules as `subscribe_event`) and returns the current hold state to the asking socket. |
| `notification:ack`        | any signed-in socket          | `{ id }` | Rechecks the caller’s current account/session eligibility (including minimum direct-use age) and disconnects revoked sessions. Marks the caller's own notification `acknowledged` (the UPDATE is scoped to `socket.userId`). Dropped silently in maintenance mode, like its HTTP twin `POST /api/notifications/:id/acknowledge`. |
| `subscribe_venue`         | none (any socket)             | `{ event_id }` | Joins `venue:<event_id>` and immediately emits a fresh `venue.scoreboard_state` snapshot for hardware bridges. |
| `disconnect`              | (built-in)                    | — | Frees the socket's slot in the per-IP connection count and any Control Room lease it held (`eventControl.disconnect`). Rooms go with the socket. |

---

## Adding a new event

1. **Define the role** required to emit it. If it mutates server-
   side state, gate it at the top of the handler: event-scoped
   Control Room writes through `guardControl` (`socketRequireRole`,
   then `socketCanManageEvent`, then the rate limit), anything else
   through `socketRequireRole` and an explicit role check like
   `submit_score`'s. Either way it reaches the maintenance-mode check;
   don't roll your own. Register it with the `on(name, handler)`
   wrapper, not `socket.on`, so a throw is answered instead of
   killing the process. Read-only listeners can stay anonymous.
2. **Validate the payload** before doing anything. The
   `submit_score` handler is the template — it rejects with a
   typed `score_rejected` event so the client can react instead of
   guessing why nothing happened.
3. **Add a row here**, updating both tables if the event has both
   directions.
4. **Update the integration test** at `test/integration.test.js`
   to assert the gate works for the unauthenticated case.


### Exclusive event progression and mobile suspension

`set_active_diver` checks the owning socket and, for protocol 2, its current
`control_token`, after the normal authorization gate and again after asynchronous
payload sanitization. It refuses a held event (`event_held`) or lost generation
(`control_lost`). The token is removed before broadcasting or persisting the
active diver. Claim, release, takeover, progression and HTTP event-status changes
are serialized per event in the existing single-process live-state engine.

An active lease also requires its token and owning authenticated user on
`PUT /api/events/:id/status`; a missing/expired/wrong token returns HTTP 409
`control_required`. Two devices using the same account do not share ownership.
Unclaimed manager status changes retain their normal authorization. Referee
calls, holds, judge scoring and score corrections retain their independent role
and event checks; a referee does not need to take the operator's progression.

The Control Room opens as a live observer. Take control restores the canonical
roster, active diver/history and current scores before enabling progression.
Take over asks for confirmation naming the event. Hidden pages, disconnects,
lease loss and navigation cancel automatic advancement and release ownership;
returning requires Take control again. The local clock stops and displays a dash
until the operator explicitly restarts it; this does not impose a penalty or
pretend to preserve an authoritative referee clock. Progression is never stored
in the offline outbox. Older queued cursor/status commands are rejected by the
new client rather than replayed.

Published native 1.1(2) clients use legacy socket claims and have no ownership
settings or heartbeat. They cannot overwrite another socket's lease; their HTTP
finalisation is deliberately refused while leased because it cannot identify a
socket generation. Update the native testing build for the full workflow.
No database migration is required. Release the new native build before enabling
this backend behavior during an active meet.

Authenticated sockets recheck current account/session eligibility before each handled packet, including read requests. Revoked sessions disconnect. Profile date-of-birth edits revoke tokens and disconnect that account’s sockets after the update commits; anonymous public spectators are unaffected.
