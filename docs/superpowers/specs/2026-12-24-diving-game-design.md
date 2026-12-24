# DivingHQ individual diving game

[Development plan](../plans/2026-12-24-diving-game.md) · [World Aquatics Competition Regulations, February 2026, Part Four](../../2026-02-18_World-Aquatics_CR-Final.pdf#page=123)

**The player makes two decisions that matter.** Before the event, pick a list you can land under pressure. On the board, decide when to commit, how tightly to rotate, and when to open. A clean, slightly easier dive can beat a rushed harder one. At 3 m, three retained 8.5s on 5152B earn **76.50**. Three 7s on 5154B earn **71.40**, despite the extra twist.

## The four events

Each stage uses a complete list. Select a preset, reorder it, or swap dives from the event’s elite catalogue. Show every group covered, any missing group, and an explanation alongside an invalid selection. Everyone can play any event. There are no synchronised, team, 1 m, or lower-platform events.

| Event | Dives per stage | Required groups | Part Four, pp. 123–127 |
|---|---:|---|---|
| Women’s 3 m springboard | 5 | Forward, back, reverse, inward, and twisting once each | Arts 1.4, 5.2.1, 5.2.2, 5.2.3.1 |
| Men’s 3 m springboard | 6 | All five springboard groups, plus one more dive from any of them | Arts 1.4, 5.1.1, 5.1.2, 5.1.3.1 |
| Women’s 10 m platform | 5 | Any five of six. Armstand is optional | Arts 1.4, 5.2.1, 5.2.2, 5.2.4.1–5.2.4.2 |
| Men’s 10 m platform | 6 | All six, including armstand | Arts 1.4, 5.1.1, 5.1.2, 5.1.4.1–5.1.4.2 |

**Men’s springboard is the one exception to six different groups.** A list can contain both 5154B and 5353B. Both count as twisting. Repeating 407 as 407B and 407C is illegal in any one list. A new stage may use the same list again. The above events have no prescribed DD limit. The high degree of difficulty (DD) is a game content choice.

## Four ready-to-play lists from Paris 2024

These are the winning sequences in round order. Each number in brackets is the DD at that height. The final column gives the historical score as a check on the reference data. Play starts at zero with fictional divers. A preset never guarantees a mark.

| Final and round data | Dives in order | Sum of DD | Paris score |
|---|---|---:|---:|
| [Women’s 3 m](https://www.olympedia.org/results/2010690) | 405B (3.0) · 205B (3.0) · 305B (3.0) · 107B (3.1) · 5152B (3.0) | 15.1 | 376.00 |
| [Men’s 3 m](https://www.olympedia.org/results/2010600) | 5154B (3.4) · 5353B (3.3) · 207C (3.6) · 307C (3.5) · 407B (3.7) · 109C (3.8) | 21.3 | 543.60 |
| [Women’s 10 m](https://www.olympedia.org/results/2010718) | 107B (3.0) · 407C (3.2) · 6243D (3.2) · 207C (3.3) · 5253B (3.2) | 15.9 | 425.60 |
| [Men’s 10 m](https://www.olympedia.org/results/2010634) | 307C (3.4) · 407C (3.2) · 207B (3.6) · 6245D (3.6) · 109C (3.7) · 5255B (3.6) | 21.1 | 547.50 |

**How to verify the choices.** On each Olympedia page open the final’s *Parts* menu and select each dive. I reviewed all 22 round tables across the four finals, 12 competitors per round. I used the winning rows for the presets and counted common codes across the field. Use the [World Aquatics Paris report, pp. 11–12](https://resources.fina.org/fina/document/2024/10/03/28802278-c220-48cc-996a-d4fd7200d9ce/Paris-2024-Diving-Results-Report-V2.pdf#page=11) to check standout performances. It reports selected dives. Use the repo regulations to assign DD.

| Evidence from those finals | What to offer beyond the preset |
|---|---|
| All 12 women on 3 m performed 107B and 205B. Eleven used 5152B, one used 5154B. | Offer the extra twist on 5154B (3.4). No universal 3.5 minimum. |
| All 12 men on 3 m performed 307C. Eleven used 109C, ten used 407C, and seven used 5156B. | Offer 407C (3.4) in place of 407B, and 5156B (3.9) in a twisting slot. Also allow 107B (3.1) alongside 109C if a twisting slot is removed. |
| All 12 women on 10 m performed 107B. Eleven used 407C, and nine included an armstand. | Allow a reverse dive in place of armstand or another group. Offer 305C (2.8), used by seven finalists, and the harder 307C (3.4) from the men’s platform final. |
| All 12 men on 10 m performed 307C. Eleven used 407C, and ten used 109C. | Offer 207C (3.3), 6243D (3.2), and 5253B (3.2) as alternatives already modelled for 10 m. |

These selections give **24 combinations of height and dive code** for launch, 13 on springboard and 11 on platform. Men’s and women’s presets and recommendations differ. Both fields can select from the same apparatus catalogue. Keep a clear distinction between an unavailable game dive and an illegal list. The 21 combinations in the presets come first, followed by 407C and 5156B on 3 m and 305C on 10 m.

**Reading the codes.** Under Arts 2.1–2.5, the first digit selects forward (1), back (2), reverse (3), inward (4), twisting (5), or armstand (6). Store take-off direction separately. For instance, 5353B is a reverse take-off, 2½ somersaults, and 1½ twists in pike. 6245D is armstand back, 2 somersaults, and 2½ twists in free position. It fills group 6. The diver starts inverted, so that whole number of somersaults still finishes head first.

Use the [3 m column of Appendix 9](../../2026-02-18_World-Aquatics_CR-Final.pdf#page=164) and [10 m column of Appendix 11](../../2026-02-18_World-Aquatics_CR-Final.pdf#page=169). Arts 3.2–3.5 govern the formula and position restrictions. Support only reviewed rows with numeric DD. Reject an invented position, unlisted combination, or wrong height before play. Store number and position separately. A 2½-somersault twisting dive uses B or C, while the two-somersault twisting armstands here use D. Review exceptions against the tables before extending the parser, particularly three-digit non-twisting armstands in Appendix 11.

## What it feels like to play

1. **Practise** any competition dive immediately. Slow time, scrub a replay, then retry from the same take-off with a different opening time. Teach the difficult dive in parts. Keep all practice scores separate.
2. **Play a final** against 11 simulated opponents for a short session. A generated semi-final ranking sets the order. The player gets exactly five or six attempts, subject to referee calls. Label this shortcut clearly.
3. **Compete through qualifying** from a preliminary draw. Watch rivals or advance to your next turn. After each dive show the panel, counted marks, score, place, and gap to the cut or podium. Explain one thing the player can change and link a rule where appropriate. No retries for a poor result.

| Player action | Touch / keyboard proposal | What changes on screen |
|---|---|---|
| Take off | Press and release **Drive** / Space. Time the hurdle on a run, or the dip from standing. | At 3 m, time leg extension to the moving tip. At 10 m, use the diver’s leg drive against a fixed edge. A weak launch costs airtime or clearance. |
| Balance an armstand | Hold **Drive**, steer left or right within the pad / arrow keys, release to push. | Hands stay planted, legs rise through a fold, then settle vertically. A wobble and a hand relocation have different consequences. |
| Control shape | Hold **Pike** / P or **Tuck** / T after take-off. Release to open. | Hips, knees, hands, and toes move through a finite transition. An early opening can leave rotation short. A late one can carry the feet past vertical. |
| Twist | Hold **Twist** / Shift with the other thumb to initiate arm asymmetry, release to square up. | Tilt and arm position redirect rotation. Timing determines how much twist remains as the hands reach the water. |
| Enter | Release the shape control. The hands leave the legs and the arms extend automatically past the ears. | The arms take time to align. The body keeps rotating, and the water responds to the actual contact sequence. |

Keep a stable side view during play with the edge, diver, and water readable. Use a second angle in replay for twisting and lateral drift. Make control areas large, reversible for handedness, and labelled with text. Offer a single-pointer alternative for simultaneous actions. Leave the active diver unobscured. Remove camera shake, rapid cuts, and automatic replays with reduced motion. Show help before the signal and feedback between competition dives.

## YouTube motion study

I stepped through these sequences using the player. Times locate useful shots and are approximate. Broadcast cuts, perspective, and slow motion limit timing estimates. Use them for movement order and silhouette. Measure simulated time independently. Build an original rig, pool, and graphics, and keep video, audio, logos, and athlete likenesses out of the game.

| Footage | What is visible | Test in the game |
|---|---|---|
| [World Aquatics men’s 3 m, 07:57–08:21](https://www.youtube.com/watch?v=mrkh8nPVzb4&t=477s) | 107B card. Around 08:18 the hurdle lands, the tip dips, and the board springs back. The legs stay straight in a deep fold over the apex. The board keeps moving after release. | Record foot contact, tip displacement, take-off, peak, opening, and first water contact. Changing the press timing changes launch velocity. |
| [Rio women’s 3 m, 02:06 card](https://www.youtube.com/watch?v=JU5j3dgk2WE&t=126s) and [02:24–02:28](https://www.youtube.com/watch?v=JU5j3dgk2WE&t=144s) | 405B. Facing the board, knees bend, arms swing, and the body moves out over the water while the head turns towards the board. A straight-legged fold opens into a reach. | Track horizontal travel separately from rotation. Verify clearance for the head as well as the hips. |
| [London men’s 3 m, 31:43–31:51](https://www.youtube.com/watch?v=Bb0ZiYVNtDs&t=1903s) and [34:21–34:30](https://www.youtube.com/watch?v=Bb0ZiYVNtDs&t=2061s) | 305B runs facing out and turns back towards the board. 205B starts facing the board, rises on the toes, presses, and launches backwards. | A viewer should distinguish reverse from back before seeing the scorecard. Count a bounce using foot contacts. |
| [London men’s 3 m, 32:31–32:41](https://www.youtube.com/watch?v=Bb0ZiYVNtDs&t=1951s) and [35:10–35:21](https://www.youtube.com/watch?v=Bb0ZiYVNtDs&t=2110s) | 5353B has a narrow twisting phase with asymmetric arms and a recognisable pike before entry. The 109C shows a compact, knees-in rotation. | Retain both axes of rotation. Freeze replay at maximum fold and compare the two shapes. |
| [Paris women’s 10 m, 00:00–00:15](https://www.youtube.com/watch?v=oFK8eVtRX3Q&t=0s) and [00:49–00:54](https://www.youtube.com/watch?v=oFK8eVtRX3Q&t=49s) | First shot shows hands fixed at the lip and joined legs lifting through horizontal towards vertical. A later slow-motion shot shows a tight tuck, knee extension, and a brief folded shape. | Keep the platform still. Score the sustained position separately from the transition out of tuck. |
| [London men’s 10 m, 1:11:11–1:11:22](https://www.youtube.com/watch?v=Y4ARBzok9aU&t=4271s) | 207B. An arm spread precedes the backward drive. The body lengthens away from the edge, folds tightly, and is still rotating as it straightens. | Opening reduces angular speed. Never freeze rotation or turn the diver upright automatically. |
| [London men’s 3 m overhead, 11:04–11:06](https://www.youtube.com/watch?v=Bb0ZiYVNtDs&t=664s) | Joined feet disappear through a small patch. Bubbles spread after the body has gone under. | Distinguish the disturbance during entry from the later underwater plume. |
| [The Diver Guy, 103C demonstration, 06:00–06:06](https://www.youtube.com/watch?v=ZxICCowmdO0&t=360s) | The knees straighten while the hips are still closed, then the body reaches a long line. | Use only to study the tuck exit. The 103C is outside the playable catalogue. |

**Held tuck.** Compare the [Paris side view at 00:50–00:51](https://www.youtube.com/watch?v=oFK8eVtRX3Q&t=50s) with the [London 109C replay at 35:35–35:37](https://www.youtube.com/watch?v=Bb0ZiYVNtDs&t=2135s). Bring the knees close to the chest. Draw the upper arms back alongside the torso so the elbows sit nearer the hips than the knees. The forearms wrap across the outside of the legs to grip the shins. As the hands release, let the elbows move away from the torso and the knees straighten. Use this as a reference pose for animation. Elbow distance carries no automatic deduction in the game.

![In the held tuck the orange dot marks the elbow close to the hip. The hands release the shins, the knees straighten, and the hips open into entry.](diving-game-opening.svg)

**Physics to validate.** Start with a loaded springboard model, a rigid platform, and a jointed diver. Use a 4.88 m by 0.50 m board and a 10 m platform at least 3 m wide and 6 m long as scene references (Arts 15.3.2–15.3.3 and 15.4.2–15.4.3). Start with one fulcrum setting. [Miller and colleagues](https://pubmed.ncbi.nlm.nih.gov/9756261/) measured two peaks on the board’s first upward excursion during the hurdle. Check the model against visible tip movement before adding adjustments.

Take the centre of mass through a ballistic arc, conserve angular momentum in flight, and change rotation speed through body shape. [Splashing physics of springboard diving](https://pure.uva.nl/ws/files/218263160/Splashing_physics_of_springboard_diving.pdf#page=6) provides a reference for modelling body segments and rotation. The simplified simulation needs review by experienced divers.

### 107B reference and implementation

The [World Cup study of women’s 3 m hurdles](https://pubmed.ncbi.nlm.nih.gov/11235008/) informed what to check at landing. Compare the [3 m side views](https://www.youtube.com/watch?v=-pbnlJ42mtQ&t=8s) with the [World Aquatics springboard sequence](https://www.youtube.com/watch?v=mrkh8nPVzb4&t=498s). The lead knee lifts as the arms come up. Both feet meet the tip, the knees flex, and the arms travel back and then forward as the board rebounds. On [10 m](https://www.youtube.com/watch?v=RWzcaLZRxV0&t=5s) the platform stays fixed and the diver folds over a shorter push. In the [slow platform replay](https://www.youtube.com/watch?v=NzlDRIyyLxc&t=75s), look at the hands moving past the thighs and the arms extending while the legs are still coming into line.

The timing references are the individual 107Bs in the 2021 Chinese National Games finals. Zero is the last visible toe contact. Use these side views for the order of joint movements and approximate timing. Camera angle, frame cadence, and partial occlusion limit precision. The footage stays outside the game.

| Demonstration | Last contact in broadcast | Hurdle | Two-foot contact | Release of pike after take-off | Hands reach water after take-off |
|---|---|---|---|---|---|
| [3 m · Chen Yiwen](https://www.youtube.com/watch?v=NxrM68c-ktE&t=2844s) | ~47:28.34 | 0.77 s | 0.59 s | 1.11 s | 1.46 s |
| [10 m · Chen Yuxi](https://www.youtube.com/watch?v=9JkaEM4A904&t=430s) | ~7:13.33 | 0.43 s | 0.21 s | 1.24 s | 1.63 s |

**3 m springboard.** Low steps and a small bounce precede the single-foot plant and high lead knee. The legs gather near the apex. The arms circle as both feet load the tip, reach overhead, then sweep down during recoil. At toe-off the trunk is close to horizontal and the hands are below the shoulders. The supplied 59.94 fps clip provides another view of this sequence.

**10 m platform.** The final running strides lead into a lower travelling skip. The free knee stays high briefly before both feet plant. The hips continue forwards during support. The hands are still reaching forwards as the toes leave. Compare the alternative approach in [Maycey Vieta’s Budapest 107B](https://www.youtube.com/watch?v=MnI19rcdEKw&t=89s).

At 120 Hz, `takeoff.js` plants the feet on the board profile. `physics.js` builds angular momentum from the off-centre support reaction over the last 20 ticks of contact on springboard and 14 on platform. The hands continue the swing through toe-off. Take-off speeds, lever arms, and board deflection are game parameters. [Heck et al., sections 2.4 and 4–5](https://pure.uva.nl/ws/files/218263160/Splashing_physics_of_springboard_diving.pdf#page=15) informed the segment model. Their measured 107B was under-rotated, so its entry angle is unsuitable as a target. In flight, `pose.js` recomputes the common centre and moment of inertia from eight segments. Moving a limb causes a reaction in the rest of the body. The player can change rotation speed while the whole-body centre follows the same ballistic arc. Releasing late can still over-rotate even though the arms extend automatically. The timing cue projects the result of opening now and leaves the actual rotation untouched.

**Water entry.** The hands flatten and the arms lock in line with the trunk. The legs finish opening as the shoulders submerge. The practice estimate samples trunk alignment at first contact and penalises remaining hip flexion. The underwater motion cannot change the result. The game carries forward the ballistic velocity and residual rotation, then applies drag according to speed, the fraction of the body below the surface, and the impact angle. The [rip entry experiments](https://elizabethgregorio.com/projects/physics-of-the-rip-entry/) informed the change in shape during the underwater roll and the closing air cavity. This is a simplified side-view model.

## Competition and judging contract

All citations below refer to the pinned Part Four. Each row should become an automated scenario. Distinguish the rule, the observable movement, and any judgement made by the simulation in the result explanation.

| Situation | Expected outcome | Articles |
|---|---|---|
| Full event | Draw the preliminary order. One dive per competitor per round. Top 18 reach the semi-final, then top 12 reach the final. Reset points each stage, reverse prior ranking, and draw within ties. All tied at the cut advance. Highest final total wins, with equal places shared. | 4.1.2.3, 4.1.3, 4.1.5–4.1.6, 4.1.8, 4.1.10, 4.1.13, 4.3.1.1–4.3.1.2 |
| Qualifier withdraws | If the field falls below the prescribed size before a stage, promote the next eligible rank, including everyone tied there. | 4.1.12 |
| List submission | Submit all stages up front with number, position, height, DD, and order. The statement prevails. Simulate on-time filing. Allow changes before the next stage and within 30 virtual minutes of the last stage ending. Otherwise retain the original list. | 6.1.1, 6.3–6.5.1.4, 6.7.3 |
| Start | Display the code and wait for the signal. Back and inward take-offs proceed to the edge only after it. A delay can draw a warning. One minute without diving after that warning fails. Lock out early input and in-dive coaching in competition. | 7.9.1, 8.5.2–8.5.6, 8.7 |
| Take-off | On springboard, forward and reverse may run or stand. On platform only forward may run. Back and inward stand. Apply the underlying direction to twists. A run ends with a one-foot hurdle before simultaneous two-foot take-off. Armstands use the hands and require steady vertical balance. | 2.4.2, 8.6.5.3–8.6.5.4, 10.2.3–10.2.5, 10.3.1, 10.4.1–10.4.3 |
| Restart | Stopping after a running step or after starting the standing press requires a restart. A hand moving after balance loss or feet returning on armstand can prompt one. Deduct two from each award once on the restarted dive. An unsuccessful restart fails. | 8.6.1–8.6.5.1 |
| Failed dive | Zero for a clearly different number from the correct announcement, a double bounce, a two-foot hurdle, non-simultaneous foot take-off except armstand, the wrong end entering first, or a twist error of **90° or more** either way. A double bounce requires two consecutive two-foot jumps with both feet leaving. | 8.4.6, 8.6.5.2–8.6.6 |
| Award limits | Correct number but clearly wrong position caps each judge at 2. A partial shape error is discretionary. One or both arms below the head on a head-first entry caps each at 4.5. | 8.4.7, 8.6.7.2, 10.1.4–10.1.6, 10.6.3 |
| Flight and safety | Clear twist while still supported costs 0.5–2 from each judge. Hand or foot contact in flight is discretionary. Model the panel option for unsafe dives. Each judge calling unsafe caps at 2, a majority caps everyone at 2. An alternative approved review process exists. | 10.4.7, 10.5.1–10.5.5 |
| Judgement | Seven independent awards from 0 to 10 in half-points. Consider start, approach, take-off, flight, and entry through complete submersion. Exclude difficulty, preparation before the start, and underwater movement. Evaluate line, twist, feet, toes, and surface disturbance. | 7.2.1, 7.9.4, 10.1.1–10.1.3, 10.6.1–10.6.7 |
| Arithmetic | Apply calls per award, cancel two highest and two lowest even with ties, sum three, then multiply by DD. Show each cancelled mark. Five judges are the regulatory fallback if seven are unavailable. The game supplies seven. | 7.2.1, 9.1.5.1–9.1.5.2, 9.1.5.5 |

**Where human review matters.** Each judge forms an overall impression. The rules prescribe some deduction ranges and leave other calls to judgement. They supply no universal angle-to-score curve or minimum clearance in centimetres for these calls. Record the actual trace, make simulated judgement thresholds configurable and versioned, and test borderline cases with judges. Keep rule outcomes and practice advice visually separate. Avoid double-counting the same fault.

For example, declare 107B and replay three attempts with similar entries. A brief knee bend in a recognisable pike can cost execution marks. A sustained tuck through the rotations can trigger the 2-point cap. Performing 2½ instead of 3½ somersaults is a different number and fails when clearly established. The result should show the relevant flight frames and distinguish all three outcomes.

## Checkable results

| Input | Expected result |
|---|---|
| [Official examples, p. 138](../../2026-02-18_World-Aquatics_CR-Final.pdf#page=138), DD 2.0, 8 and 7 around five 7.5s or three 7.5s | Both panels retain 22.5 and score 45.00. Arithmetic tests only. |
| [World Aquatics 107B score at 08:36](https://www.youtube.com/watch?v=mrkh8nPVzb4&t=516s), marks 7, 7, 7, 6.5, 6.5, 7, 7.5 | Retain three 7s. 21 × 3.1 = 65.10. |
| [Paris results report, pp. 11–12](https://resources.fina.org/fina/document/2024/10/03/28802278-c220-48cc-996a-d4fd7200d9ce/Paris-2024-Diving-Results-Report-V2.pdf#page=11), 109C with 27 retained points | 3 m final yields 102.60. 10 m preliminary yields 99.90. Same code, different height. |
| Seven 8s, 107B on 3 m, each case in isolation | Clean 74.40, restart 55.80, clearly wrong position 18.60, arms below head 41.85, or failed 0.00. |
