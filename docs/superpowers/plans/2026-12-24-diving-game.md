# DivingHQ individual diving game implementation plan

**Goal** — Let a player control an elite diver through the four individual Olympic-format events on DivingHQ, then take the same game to iOS and Android if the web version proves worth playing again.

**Architecture** — A local simulation owns movement, referee decisions, simulated judges, and event progression. A lazy-loaded Vue view handles controls, replay, and presentation. The web and native builds share the same game and the existing scoring helpers.

**Tech stack** — Node 22, Vue 3, Vite 6, JavaScript modules, Vue I18n, node:test, Playwright, and later Capacitor 8. The canvas renderer projects the articulated diver from a 3D orientation for twisting dives.

**Spec** — [Four Paris 2024 dive lists, controls, YouTube motion study, and rule-by-rule tests](../specs/2026-12-24-diving-game-design.md)

## Try the practice game

With Node 22 and dependencies installed, run `npm run game` and open [the local game](http://127.0.0.1:5187/game). The preview serves an isolated guest session and needs no meet database. On the website, the `diving_game` flag enables `/game` and its links on the home page and signed-in dashboard. The game stays out of the guide and sitemap and requests no indexing. Native builds keep it off.

Select 3 m or 10 m, then select a dive code. You can also open **Dive lists** and press ▶ beside a dive to practise it. All four lists are editable for the session. The game covers 19 codes across 24 height and dive combinations, including the available substitutions.

1. Use **Watch** to see a demonstration. Drag the timeline, jump to **Drive** or **Entry**, or step frame by frame. On twisting dives, change the camera angle to inspect the arm action. Close replay to play.
2. Hold **Drive** (Space). From standing, watch the knees and release as the legs start to straighten out of the final dip. On a running approach or armstand, release in green. For an armstand, steer with the arrow keys or slide on Drive to keep the balance marker centred as the legs rise.
3. For a twisting dive, hold **Twist** at take-off and release in green. The turn slows as the arms square up. Keep holding to continue twisting until water contact.
4. Hold **Pike** or **Tuck** as soon as the pad lights up. Release in green to open and extend the arms. Keep holding and the diver stays folded into the water, even on a poor take-off.

Hold **Space** for Drive. With your right hand use **J** for Twist and **K** for the listed shape (Pike or Tuck). With your left hand use **Z** and **X**. On 5353B, add J before releasing Space, then add K before releasing J. Release K to open. In practice, pressing Space on the result resets the dive. Press it again to start. On a touchscreen, you can slide one finger from Drive to Twist to Pike and lift to open. Stay within Drive to steer an armstand.

**Same take-off** preserves the original launch so you can try a different twist or opening. In practice, the selected speed applies to flight and replay. A standing start eases into that speed during the final dip. Running approaches and armstands stay at normal speed until take-off.

The practice scorecard shows seven simulated marks, referee decisions, the DD calculation, and the replay frames behind deductions. Independent calibration, expert review of the new motions, and native builds remain outstanding.

## Play a competition

Select **Compete** (the trophy), choose an event, and pick **Final only** or **Full event**. Select the five women’s or six men’s dives in round order, or choose **Use saved list** to load your practice list or the event preset. Use the arrows to reorder them. The draw unlocks when the list is valid. A standalone final has 12 divers. The full event starts with 24 divers and requires a list for each stage. Loading the saved list in a full event fills the unconfirmed stages and preserves lists you have already confirmed.

- **Watch** shows the next rival. **Skip ahead** runs the same dives until your turn or the end of the stage. Select a name to inspect the individual dive scores.
- Select **Dive**, wait for **Go**, and use the same controls as in practice. Competition runs at normal speed without the timing guides. Once a dive is scored, **Standings** returns you to the field. A referee restart is the only way to repeat an attempt.
- The margin compares your total with the rival at the cut, or with third and first place in a final. It can change with each result. Ties at the cut advance. After qualifying, edit the next list within the 30-minute window or continue with your submitted list. Points reset when the next stage starts.
- Open the trophy again to resume after a refresh. This device saves one event at a time between turns when browser storage is available. Starting a new draw replaces that checkpoint. The game never submits a result to a live meet.

### High scores

Open **Compete → High scores** to see each event’s top ten for all time, this month, or this week. A week starts at 00:00 UTC on Monday and a month starts at 00:00 UTC on the first day. After a final, choose **Post score**, use three initials or a nickname of up to 16 characters, and avoid real names. The server filters both fields, checks the submitted list, replays the inputs, verifies the total in hundredths, and discards the replay. A submission counts in all three periods. Ties share a place.

Each browser has a random removal key per event, independent of member accounts. Only its hash is stored on the server. Each browser and label keeps an all-time best and one best for each of the latest week and month played. Only the highest total per case-insensitive label appears in each period. Under **My scores on this browser**, delete a tag’s scores across all three boards, even outside the top ten. Other browsers sharing the label retain their own entries. Anyone sharing the browser can manage these scores. Contact support if the key is lost.

Use the flag beside an entry to send it to system administrators. Under **Feature Flags → Reported game scores**, review each entry and keep or remove it. Repeated reports on one pending entry share a queue item. Reports include no free text or reporter details.

The standalone preview uses a separate SQLite file under `node_modules/.cache`. The hosted board uses PostgreSQL migrations 111 and 112. The game switch controls access to both read and write routes on the website.

## The moment to build towards

You’re the last diver in the men’s 3 m final, exactly 100 points behind. Your submitted last dive is **109C**, forward 4½ somersaults in tuck. At DD 3.8 you need three counting marks worth at least 26.5. You catch the rebound, pull into a tuck, and decide when to open. The replay shows the instant you released.

| Three counting marks | Dive points | Result |
|---|---:|---|
| 8.5, 8.5, 9 | 98.80 | Miss gold by 1.20 |
| 8.5, 9, 9 | 100.70 | Win by 0.70 |

Both scores occurred on 109C in the [Paris men’s springboard final](https://resources.fina.org/fina/document/2024/10/03/28802278-c220-48cc-996a-d4fd7200d9ce/Paris-2024-Diving-Results-Report-V2.pdf#page=11). The gap and sample marks are illustrative. Use this scenario as the end-to-end acceptance test.

## Recommended release sequence

**Prove 107B on both heights first.** The forward 3½ somersaults pike appeared in both winning women’s lists in Paris. On 3 m the player has to catch the rebound. On 10 m the edge stays still and the player has longer to open. Holding the dive number constant makes it easy to tell whether the two events actually feel different. The DD also changes from 3.1 to 3.0, which tests the scoring integration immediately.

| Phase | What a player can do at the end | Indicative effort |
|---|---|---:|
| 1 · Rules and lists | Choose an Olympic final and inspect a valid, high-DD list | 1–2 weeks |
| 2 · Playable trial | Perform 107B on both heights, repeat the take-off, and compare openings | 2–3 weeks |
| 3 · Full movement set | Perform all six groups, including twisting and armstand dives, on a phone | 4–6 weeks |
| 4 · Judging | See seven marks, the referee’s decision, and why the score changed | 2–3 weeks |
| 5 · Competition | Play all four finals or compete from the preliminary stage | 2–3 weeks |
| 6 · DivingHQ web release | Play signed out at `/game` on desktop or mobile | 2–3 weeks |
| 7 · Conditional mobile release | Play the same events inside the existing iOS and Android apps | 3–5 weeks after the web trial |

These are planning estimates for one game developer with part-time character animation, design, and diver or judge review. Allow **3–5 weeks to test the central idea** and **13–20 weeks to a web release** if the animation and judging trials pass. Re-estimate after Phase 2. Native estimates exclude store review. All thresholds below are proposed product targets.

## Global constraints

- Apply [Part Four of the repo’s February 2026 World Aquatics regulations](../../2026-02-18_World-Aquatics_CR-Final.pdf#page=123). Use the linked spec for exact articles, movements, and numerical fixtures. Version the rules, catalogue, and simulation in every replay.
- Individual 3 m springboard and 10 m platform only. Women perform five dives from five groups. Men perform six from six on platform and six across five on springboard. No repeated dive number within a stage.
- Use elite competition dives from the first attempt. Teach through slow motion and repeatable practice. Competition runs in real time with assistance switched off after the signal.
- Keep the simulated competition separate from real meets. Only an explicit high-score post sends a game result. Keep practice, fictional opponents, and live meet data off the game board. Use original art.
- Keep routes and navigation off by default. Follow [DivingHQ’s design system](../../design-system.md), translate each new string, and support both touch and keyboard from Phase 2.

## Review focus

1. A repeated number with a different letter must be rejected. A second valid springboard twisting dive for men must be accepted.
2. A dropped frame, interrupted press, or second thumb must never create a phantom take-off, extra twist, or extra attempt.
3. A tuck exit, a poor pike, and a clearly incorrect declared position must produce distinct explanations.
4. A tied cut can produce 19 semi-finalists or 13 finalists. A previous stage’s points must never decide a medal.
5. A disabled or unreachable feature flag must keep the game out of navigation and protect the loading time of meet, judging, and scoreboard pages.

## Implementation tasks

Use the repository’s Node 22 environment. For each task, write the named failing case first, run it to verify the failure, implement the change, then rerun it and commit that logical change with its tests. Keep the feature disabled outside development and staged trials until Phase 6.

### Phase 1 · Rules and dive selection

- [x] **Catalogue.** Add `test/diving-game-catalogue.test.js`. In `src/game/catalogue.js`, implement `lookupDive(height, code)` returning number, position, group, take-off direction, half-somersaults, half-twists, entry end, description, and DD. Bundle only the reviewed Appendix 9 and 11 entries in the spec. Compare with `init.sql` in tests. Avoid the authenticated, customisable directory for guests. Check 107B and 109C at both heights, 6245D as group 6, and unavailable positions and heights.
- [x] **Validation.** In `test/diving-game-lists.test.js` assert every preset’s DD total, invalid counts, 407B plus 407C, missing groups, and an armstand on springboard. In `src/game/lists.js` implement `validateList(eventId, codes)` returning per-slot errors, missing groups, and total DD. Accept both a women’s platform list without armstand and a men’s springboard list repeating forward instead of twisting.
- [x] **Selection screen.** Create `src/views/DivingGameView.vue` and `src/game/ui/ListBuilder.vue` behind a lazy `/game` route in `src/router/index.js`. Register `diving_game` in `lib/features.js` and `src/stores/features.js`. Use `meta.feature`, `meta.titleKey`, and `diveDescription` from `src/composables/useDiveLabel.js`. Keep the native entry closed. For this public route only, send disabled visitors home. Cover the flag in `test/feature-flags.test.js` and the signed-out route in `test/e2e/diving-game.spec.js` using a per-page features response. Use the existing localisation pipeline for client and service copy.
- [x] **Pass** `node --test test/diving-game-{catalogue,lists}.test.js test/feature-flags.test.js` and `npx playwright test test/e2e/diving-game.spec.js --project=chromium`. Verify that a guest can edit all four lists, see a precise error, and fix it before starting.

### Phase 2 · One controllable dive on both apparatuses

- [x] **Simulation.** Test `src/game/physics.js` with `test/diving-game-physics.test.js`. Implement `step(state, actions)` at a fixed 120 Hz. Store movement in metres, seconds, and radians. Resolve foot contact, the loaded and unloaded board, a fixed platform, take-off impulse, a ballistic centre of mass, and rotation from angular momentum and body configuration. Start with a side-on pike. Test zero platform deflection, continuing board oscillation, and no airborne steering of the centre of mass.
- [x] **Controls and replay.** Implement `src/game/input.js` and `src/game/replay.js`. Record simulation version, seed, apparatus, declaration, and tick-stamped input changes. Test keyboard, touch, pointer cancellation, focus loss, and app interruption in `test/diving-game-replay.test.js`. Pause on interruption and resume the stored state with an explicit input reset. Replay identical input at 30, 60, and 120 rendered frames per second. Require identical decisions and points, with joint positions agreeing within 1 mm.
- [x] **Playable practice.** Render an original articulated diver in `src/game/render/scene.js` and `src/views/DivingGameView.vue`. Show the hurdle, compression, release, pike, opening, arm extension, and waterline. Replay one launch and vary the opening time. Label early, vertical, and late entries. Check the mobile layout in browser emulation.
- [ ] **Device review.** Test on a physical iPhone and Android phone. Compare touch timing and motion at normal speed and in slow motion.
- [ ] **Pass** `node --test test/diving-game-{physics,replay}.test.js`. Then ask five first-time players to try both heights. At least four should be able to change an entry from short to long deliberately and explain the different take-offs. Ask two experienced divers to check the movement against the linked footage. If this fails, improve controls or motion before building the remaining dives.

### Phase 3 · Build the hardest movements first

- [x] **Twist and armstand trial.** Implement a joint hierarchy in `src/game/pose.js`, contact states in `src/game/takeoff.js`, and 3D orientation in `src/game/rotation.js`. First prove 5353B and 6245D. Track total somersault and twist progress separately from final orientation. Test one full twist missing despite matching final orientation, steady armstand, hand relocation, and feet returning to the platform in `test/diving-game-motion.test.js`.
- [x] **Complete the catalogue.** Add 109C, then the remaining preset and substitution rows. Parameterise the starting direction, hurdle, standing press, free-position transitions, and opening. Track hand, foot, and head clearance. Have `src/game/entry.js` record first contact, alignment, limb sequence, and immersion. Derive splash and bubbles from the same trace. Add a replay camera that reveals twisting without changing gameplay.
- [x] **Check the held tuck.** In `test/diving-game-motion.test.js`, sample the fully tucked reference pose for every C dive, including 109C, 207C, 305C, 307C, and 407C. On each side, check that the elbow is closer to the hip than to the knee in 3D and the hand stays on the shin. Compare the side view with the [illustrated sequence](../specs/diving-game-opening.svg). Allow the elbows to move freely during the pull-in and release. Keep this check in animation tests only.
- [ ] **Pass** `node --test test/diving-game-motion.test.js`. Save successful input traces for every selectable height and code, plus deliberately poor and failed attempts. Verify no animation jumps between poses and no automatic alignment to vertical. Ask divers to identify group, position, and rotation count in unlabelled normal-speed and slow-motion clips. Resolve misidentified movements before tuning judging.

### Phase 4 · Explainable judging

- [x] **Referee.** In `src/game/referee.js` implement `review(declaration, trace, attempt)` returning findings with article, evidence tick, restart, fail, and cap information. Use `test/diving-game-referee.test.js` to cover every applicable row of the spec, including a legal press vs a double bounce, 89° vs 90° in either direction, unsuccessful restart, and hand contact vs an unsafe verdict. Mark discretionary findings explicitly.
- [x] **Panel.** Implement `judge(trace, declaration, profile)` in `src/game/judging.js` with seven independent, repeatable profiles. Exclude DD and standings from the inputs. Test clear wrong position, partial loss of shape, normal tuck opening, and majority unsafe calls. Validate finite half-point awards in range before applying calls. Use `heldAward` for failures and caps, a separate two-point restart adjustment once per award with a zero floor, then `livePanel(rows, 7, 'individual', dd)` from `src/composables/useScoreTrim.js`.
- [x] **Results.** Create `src/game/ui/Scorecard.vue`. Show seven marks together, cross out the four discarded ones, expose the calculation and any ruling, and let the player jump to the relevant replay frame. Use integer hundredths for cumulative points. In `test/diving-game-scoring.test.js` encode the spec’s 45.00, 65.10, 102.60, 99.90, and isolated penalty examples. Assert that changing only DD leaves the panel unchanged.
- [x] **Automated checks** `node --test test/diving-game-{referee,scoring}.test.js test/score-trim.test.js`.
- [ ] **Calibration.** Confirm compound calls with a referee before freezing their precedence. Have at least three judges independently review 24 previously unseen attempts across the four events. Target a simulated panel median within one mark of the human median on at least 80% of ordinary attempts. Resolve disagreements over mandatory calls separately. Retest on fresh clips after changing the model.

### Phase 5 · Finals and full competitions

- [x] **Rounds.** Add `src/game/competition.js` and `src/game/opponents.js`. Queue one dive per athlete in start order. Give fictional opponents valid lists and seeded input traces scored by the same simulation. Simulate their turns off screen when skipped. In `test/diving-game-competition.test.js` verify that skipping produces identical results, a single final has 12 starters, and the player completes exactly five or six rounds.
- [x] **Progression.** Use 24 fictional preliminary starters as a game default. Follow the spec for draws, submitted lists, the virtual change window, ties, withdrawals, and resets. Sort totals and reuse `sharedRanks` from `src/lib/standings.js`. Test 18th and 12th place ties, tied replacements, an unneeded replacement, a tied gold medal, and edits at 30:00 and 30:01. An eliminated player can review the result or start a new event.
- [x] **Play a full event.** In `src/game/ui/Competition.vue` show the cue to start, current round, start order, competitors, points gap, and the next qualification cut. Store a versioned, local checkpoint between turns so a refresh cannot duplicate a score. Recover cleanly if storage is unavailable or a previous build’s checkpoint is incompatible.
- [x] **Pass** `node --test test/diving-game-competition.test.js test/standings-ranks.test.js`. In the browser spec finish all four events, including an elimination, a medal run, and both outcomes of the 100-point chase above. A player reaching the final performs 15 or 18 scored dives across three stages. Only the last five or six score towards the medal.

### Phase 6 · Release on DivingHQ

- [x] **Link to the web game.** Show the game in the home page and dashboard headers when the switch is on. Keep the noindex directive, leave the guide and sitemap unchanged, and keep native access off.
- [x] **Recover interrupted play.** If the canvas is unavailable, let players restore the pool without losing the current turn. Pause a held action on interruption. Exclude time in a hidden tab from the start signal. Check single-pointer steering, focus, reduced motion, and compact layouts in both writing directions.
- [x] **Test the boundary with real meets.** Run the game spec in desktop Chromium, Firefox, mobile Chrome, and mobile WebKit. Cover disabled and missing flags, a slow response, an outdated game script, rotation, and suspended tabs. Check that opening the scoreboard downloads no game assets and that playing a turn sends no score writes.
- [x] **Check rendering in a browser.** Use a lower pixel density when the display repeatedly falls below 40 fps. Keep the simulation at 120 Hz. Check the replay clock at both densities and measure a complete final on an emulated phone.
- [ ] **Verify on physical devices.** Play through a final on an iPhone and an Android phone. Check notches, home indicators, orientation, touch cancellation, and backgrounding. Record frame intervals during dives and replays, aiming for 60 fps with at least 30 fps at lower quality. Compare a saved input trace and its score across devices.
- [ ] **Stage for a club trial.** Run `npm run verify:local`, `npm test`, and `npx playwright test` against a dedicated test database. Check existing bundle ceilings. Rehearse switching the game off and back on in staging. Reload between changes, then check signed-out play and a live meet page.
- [ ] **Publish links after launch approval.** Add the flag-aware links in `src/views/HomeView.vue` and `src/views/GuideView.vue`, add the URL to `public/sitemap.xml`, and update the indexing directive and preview tests together.
- [ ] **Decide on mobile.** Over a two-week opt-in pilot, aim for at least 30 players, 70% completing a final, and 30% returning on another day. Collect session outcomes through a voluntary pilot diary, including device, control issues, and disputed calls. Proceed when the player targets, judging checks, and device performance pass and there are no unresolved scoring defects. Otherwise improve the web game and repeat the trial.

### Phase 7 · iOS and Android if the web trial passes

- [ ] **Reuse the shared app.** Follow [Native apps](../../native-apps.md) and [Native testing and releases](../../native-testing-releases.md). Enable game access for native beta builds separately from the web launch. Use the existing `ios/`, `android/`, `src/native-main.js`, and `capacitor.config.json`. Bundle assets in `dist-native/` via `VITE_NATIVE_API_ORIGIN="$STAGING_HTTPS_ORIGIN" npm run native:sync` with an explicit HTTPS staging origin. Preserve native HTTP, session handling, and disabled browser service workers.
- [ ] **Verify parity.** Reuse existing simulators and emulators. Test on physical iPhones, iPads, and Android phones for multi-touch, orientation, interruptions, heat, memory, and return from background. Play back the exact Phase 3 traces in both WebViews. Require identical calls, scores, and rankings across all three platforms.
- [ ] **Release gradually.** Use TestFlight and the Play internal track, then a staged store rollout after the beta passes. Verify the release origin, store metadata, and rollback switch on each platform. Consider a separate app only if the pilot demonstrates a distinct audience.
