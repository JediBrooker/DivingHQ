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

**Standing starts.** Watch the final knee bend. The strongest push starts anywhere from the deepest bend through the first half of the time left before toe-off. This window follows each dive’s leg motion. Standing starts omit the Drive meter. In practice, the camera holds the edge steady during the dip and pulls back after toe-off, unless reduced motion is on. Slow practice speeds take effect during the dip. Competition stays at full speed.

| Player action | Touch / keyboard proposal | What changes on screen |
|---|---|---|
| Take off | Press and release **Drive** / Space. Time the hurdle on a run, or the dip from standing. | At 3 m, time leg extension to the moving tip. At 10 m, use the diver’s leg drive against a fixed edge. A weak launch costs airtime or clearance. |
| Balance an armstand | Hold **Drive**, steer left or right within the pad / arrow keys, release to push. | Hands stay planted, legs rise through a fold, then settle vertically. A wobble and a hand relocation have different consequences. |
| Control shape | On non-twisting dives, hold **K** or **X** for the listed pike or tuck after take-off. Release to open. | Hips, knees, hands, and toes move through a finite transition. An early opening can leave rotation short. A late one can carry the feet past vertical. |
| Twist | Hold **Twist** / J or Z to start twisting. Release to square up and pike automatically. Tap **Open** or press **K**, **X**, or **Space** to open for entry. | Tilt and arm position redirect rotation. Timing determines how much twist remains as the hands reach the water. |
| Enter | Release the shape control. The hands leave the legs and the arms extend automatically past the ears. | The arms take time to align. The body keeps rotating, and the water responds to the actual contact sequence. |

**Changing controls.** Only the next action in the sequence can be prepared. The player can hold the next key or button, then release the current one to transfer control on the same simulation tick. Releasing the next key first cancels it. Crossing into the next button with one finger also transfers control. Pausing or losing focus clears physical presses. Holding Twist or the final shape still carries it into the water.

During a twist release, allow the arms to clear the chest before gripping the legs. The simulation uses eight of the twelve ticks it takes to square up. Releasing Twist records square and pike on the same tick. If the player slides from Twist to Open or holds Open before releasing Twist, releasing Open finishes the gesture. Otherwise, one tap opens the pike. Without that input the diver stays piked through impact.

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

At 120 Hz, `takeoff.js` plants the feet on the board profile. `physics.js` builds angular momentum from the off-centre support reaction over the last 20 ticks of contact on springboard and 14 on platform. The hands continue the swing through toe-off. Take-off speeds, lever arms, and board deflection are game parameters. [Heck et al., sections 2.4 and 4–5](https://pure.uva.nl/ws/files/218263160/Splashing_physics_of_springboard_diving.pdf#page=15) informed the segment model. Their measured 107B was under-rotated, so its entry angle is unsuitable as a target. In flight, `pose.js` recomputes the common centre and moment of inertia from eight segments. Moving a limb causes a reaction in the rest of the body. The player can change rotation speed while the whole-body centre follows the same ballistic arc. Releasing the control starts the final opening or squares the arms. Holding through entry keeps the shape or twist until water contact. A late release can leave too little time to extend. The timing cue projects the result of opening now and leaves the actual rotation untouched.

**Water entry.** The hands flatten and the arms lock in line with the trunk. The legs finish opening as the shoulders submerge. The judges observe the hands, trunk, and twist at first contact, then follow the hips, feet, and surface disturbance through immersion. The underwater recovery cannot change the result. The game carries forward the ballistic velocity and residual rotation, then applies drag according to speed, the fraction of the body below the surface, and the impact angle. The [rip entry experiments](https://elizabethgregorio.com/projects/physics-of-the-rip-entry/) informed the change in shape during the underwater roll and the closing air cavity. This is a simplified side-view model.

### Phase 3 take-off comparisons

For these 2021 Chinese National Games side views, align the game and broadcast at the last visible hand or toe contact. Step both by the same elapsed time. The broadcast times are visual estimates with about one frame of uncertainty. The game times are the first water contact in each recorded demonstration at 120 Hz.

| Dive and reference | Last contact | Broadcast flight | Game flight | What to check |
|---|---|---|---|---|
| [6245D · 10 m · Cao Yuan](https://www.youtube.com/watch?v=yMSxteFYh9U&t=2408s) | 40:10.58 | 1.42 s | 1.425 s | The hips tip out over planted hands. The knees bend deeply about 0.16 s before release, then the legs extend over the pool before the hands leave. |
| [5353B · 3 m · Xie Siyi](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=1295s) | 21:39.37 | 1.59 s | 1.592 s | The chest moves back over the rising board. The legs finish straightening after release, the arms separate for twist, then the hands come under the calves in pike. |
| [109C · 3 m · Xie Siyi](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=4375s) | 1:12:59.10 | 1.56 s | 1.558 s | The arms sweep down during recoil. The trunk is already well forwards at toe-off. |
| [109C · 10 m · Lian Junjie](https://www.youtube.com/watch?v=yMSxteFYh9U&t=2959s) | 49:21.70 | 1.70 s | 1.700 s | The two-foot plant is brief. The hands are still out in front at release and the tuck closes later. |
| [207C · 3 m · Xie Siyi](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=2032s) | 34:27.23 | 1.47 s | 1.467 s | The arms stay high as the knees come up. Check the gap between wrists and shins 0.12 s after take-off. |
| [207C · 10 m · Lian Junjie](https://www.youtube.com/watch?v=yMSxteFYh9U&t=1471s) | 24:40.53 | 1.77 s | 1.767 s | The knees are still bent as the chest tips back. The arms wrap after the thighs rise. |
| [307C · 3 m · Wang Zongyuan](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=2608s) | 44:00.69 | 1.59 s | 1.592 s | The high hurdle leads into a two-foot catch about half a second before release. The shoulders move back during recoil. |
| [307C · 10 m · Lian Junjie](https://www.youtube.com/watch?v=yMSxteFYh9U&t=2182s) | 36:47.27 | 1.72 s | 1.717 s | From standing, the arms sweep behind the hips during the dip and pass the thighs on their way overhead. |
| [407C · 3 m · Peng Jianfeng](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=2745s) | 46:06.70 | 1.41 s | 1.408 s | Follow the hands down as the board rises. At toe-off the trunk is nearly horizontal, the knees are straight, and the hands are below the shoulders. |
| [407C · 10 m · Cao Yuan](https://www.youtube.com/watch?v=yMSxteFYh9U&t=965s) | 16:11.57 | 1.64 s | 1.642 s | The shorter dip leads to a higher chest and hands still reaching forward at toe-off. The knees straighten before the hips during opening. |
| [205B · 3 m · Chen Yiwen](https://www.youtube.com/watch?v=NxrM68c-ktE&t=1340s) | 22:42.50 | 1.43 s | 1.433 s | The shoulders move back off the tip. The legs stay long before the fold and are still approaching vertical as the hands enter. |
| [305B · 3 m · Chen Yiwen](https://www.youtube.com/watch?v=NxrM68c-ktE&t=2112s) | 35:28.01 | 1.54 s | 1.542 s | Watch the two-foot catch, the throw over the rising board, and the straight legs projecting forwards as the hands release the pike. |
| [405B · 3 m · Chen Yiwen](https://www.youtube.com/watch?v=NxrM68c-ktE&t=606s) | 10:26.22 | 1.34 s | 1.342 s | The hands reach down over straight knees as the tip rises. The arm sweep comes later than on 407B. |
| [407B · 3 m · Xie Siyi](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=3572s) | 1:00:05.94 | 1.38 s | 1.383 s | Look for the deeper hip fold at toe-off and earlier grip compared with 405B. The arms reach out as the legs finish the last half turn. |
| [5152B · 3 m · Chen Yiwen](https://www.youtube.com/watch?v=NxrM68c-ktE&t=3640s) | 1:00:53.08 | 1.50 s | 1.500 s | The longest initial pike of the three forward twisters precedes extension for a single twist and a second pike. |
| [5154B · 3 m · Xie Siyi](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=514s) | 08:58.13 | 1.60 s | 1.600 s | Follow the arms through toe-off and the first pike. The second pike follows the shoulders squaring after two twists. |
| [5156B · 3 m · Wang Zongyuan](https://www.youtube.com/watch?v=h_UhEZMsLHA&t=1830s) | 31:03.60 | 1.63 s | 1.633 s | The first pike is brief. The diver lengthens early for three twists, leaving a short window for the final pike. |
| [207B · 10 m · Cao Yuan](https://www.youtube.com/watch?v=yMSxteFYh9U&t=1743s) | 29:11.12 | 1.75 s | 1.750 s | The knees straighten through the drive. The straight legs rise into pike and the arms spread on release. |
| [305C · 10 m · Chen Yeyuan](https://www.youtube.com/watch?v=SLu7y-jRdPQ&t=4663s) | 1:17:55.54 | 1.64 s | 1.642 s | The standing backswing leads into the throw. The knees lead the hands into tuck and the hands leave the shins before the legs extend. |
| [5253B · 10 m · Quan Hongchan](https://www.youtube.com/watch?v=9JkaEM4A904&t=3740s) | 1:02:38.00 | 1.73 s | 1.733 s | The longer set delays arm closure. After the last half twist the diver holds a distinct pike before reaching. |
| [5255B · 10 m · Cao Yuan](https://www.youtube.com/watch?v=yMSxteFYh9U&t=4117s) | 1:08:45.34 | 1.71 s | 1.733 s | Watch for earlier arm separation, a longer twist phase, and a shorter final pike than on 5253B. |
| [5255B · 10 m · Cao Yuan, Paris 2024](https://www.youtube.com/watch?v=iCuZuTxqY1Y&t=5453s) | 1:31:11.11 | ≈1.76 s | 1.733 s | The legs are nearly straight as the toes leave the edge. Look for the long twisting line through 0.8 s, a tight pike by 1.1 s, and the hands leading the feet into line. |
| [6243D · 10 m · Huang Zixuan](https://www.youtube.com/watch?v=9JkaEM4A904&t=1476s) | 25:07.79 | 1.30 s | 1.300 s | With both hands still planted the knees bend, then the legs whip out to near horizontal at release. Compare the higher release on 6245D. |

In Xie’s 5353B above, compare the arms about 0.20 s after toe-off. One is still overhead while the other reaches the hip. The diver is long through 0.56 s, partway into pike at 0.80 s, and tight around the legs by 1.00 s. At about 1.32 s the hips are opening and the arms are moving towards entry.

**Twist release assistance.** The green zone covers a projected finish within 35° either side of the declared twist. On release, the diver slows to square over the next 0.10 s if the target is still ahead. Holding Twist continues the turn. Larger errors follow the ordinary arm sweep. The player still times the opening for entry. This is a game control aid. Judges see the resulting dive, and the leaderboard replays the same inputs.

For the six 207C, 307C, and 407C comparisons, check the direction of the legs when the knees first straighten. Back and reverse divers project their legs forwards. Their hands travel beside the thighs, the elbows fold to bring the hands close to the chest and face, and the arms extend past the ears. Inwards retain more hip flexion as the hands reach for the water. The supported poses and launch impulses are fitted to the side views. All six share a correction to the moment of inertia in a compact tuck, estimated from the observed rotation through opening. The airborne angle follows the momentum at release and the changes in shape. These are game parameters, with no measured joint or force data from the athletes.

**Back and reverse entries.** In the slow-motion replays of [Chen Yiwen’s 205B](https://www.youtube.com/watch?v=NxrM68c-ktE&t=1379s) and [Lian Junjie’s 207C](https://www.youtube.com/watch?v=yMSxteFYh9U&t=1496s), follow the wrists relative to the shoulder as the knees and hips extend. The elbows stay bent through the chest pass. The hands flatten late. In the game, the arms straighten just behind the head before the hands touch the water. The shoulders hold that reach until they submerge and the underwater pull begins. The game models a slight arch at hand contact on untwisted entries, about 12–17° of extension between the trunk and legs in the reference runs. This is a side-view approximation. An odd half twist reverses the facing direction, so the hands reach the entry line earlier while the hips finish opening. Article 10.6.1 still describes a straight, vertical entry as the ideal. The arch earns no bonus.

On 5152B, 5154B, and 5156B, check the initial pike about 0.32 s after toe-off. This fold is part of the take-off sequence. The player still controls when to stop twisting, take the final pike, and open for entry.

On a clean forward or inward entry, the diver folds at the hips underwater. Once both feet clear the surface, the path curves with the roll and the hips extend into a glide. The [pike save experiments](https://meetings-archive.aps.org/dfd/2021/a16/1/) informed the choice of movement. The turn rate, drag coefficients, and extension timing are game settings. They still need comparison with underwater footage.

On a clean backwards-rotating entry, the game continues the turn in the same direction through the water. The submerged shoulders start the pull. For an untwisted entry, the chin lifts slightly and the legs stay long until the feet submerge. The knees then bend and extend into the glide. An odd number of half twists reverses the facing, so the diver folds at the hips instead. The game uses the actual orientation at contact. A missed dive keeps its impact angle.

Bubbles and camera cuts obscure the start of the underwater turn. The two recoveries are modelled from entry orientation and technique examples. Compare the [back knee save](https://www.youtube.com/shorts/Xderr4-9WmE) with the [inward pike save](https://www.youtube.com/shorts/eL0fCziGxJY). See also the [underwater save guide](https://www.swimoutlet.com/blogs/guides/how-to-do-an-underwater-save-in-diving) and [BC Diving's rip entry notes](https://www.bcdiving.ca/wp-content/uploads/2016/11/How-to-rip-a-dive.pdf).

To check control on a missed dive, release Drive early and hold Tuck, Pike, or Twist through impact. Only the player can release a hold. The projected hands-first entry time guides the meter. The actual contact time depends on which body part reaches the surface first. Replay should show the held position at that instant, and **Same take-off** should start with fresh controls.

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

**Practice panel, version 1.** The observer records the launch, held shape, clearance, and entry. The game supplies a legal start, hurdle on running approaches, and simultaneous two-foot release on foot take-offs. Tests supply separate traces for faults the controls cannot produce. A lost armstand can be stopped during play. The model uses 150° of somersault error to recognise a clearly different dive. This threshold is a judgement call. The 90° twist threshold comes from Article 8.6.5.5.

Seven repeatable profiles vary in their assessment of support, form, entry line, splash, and unsafe clearance. Each judge uses the stronger of line and splash evidence for the same entry fault. DD affects the total only after judging. For compound calls the game applies caps before deducting two points per award once for a restart, with a floor of zero. Confirm this order with a referee. The scorecard stores points in hundredths, shows which marks count, and links findings to replay frames. Independent judging of the blind review set is still outstanding.

For example, declare 107B and replay three attempts with similar entries. A brief knee bend in a recognisable pike can cost execution marks. A sustained tuck through the rotations can trigger the 2-point cap. Performing 2½ instead of 3½ somersaults is a different number and fails when clearly established. The result should show the relevant flight frames and distinguish all three outcomes.

## Competition implementation

The game uses 24 preliminary starters as a design choice. The standalone final uses a generated semi-final ranking. A seeded draw breaks ties for start order only. Each rival has a valid list and a repeatable variation in drive, twist release, and opening time. Watching and skipping use the same run. The timing spread and weighting towards each event’s preset are game parameters.

The signal follows the dive announcement by 750 ms. The game issues a delay warning after 30 seconds of visible waiting. The additional minute follows Article 8.5.5. The change window uses elapsed time from the stage’s final result, including time away from the game. The first submitted list remains available if an edit expires.

Checkpoints contain the seed, submitted lists, stage order, scores in hundredths, earlier stages, and any pending armstand restart. During the final, they also hold the replay version and the player’s input sequence for each round. The next turn follows from the number of completed scores. On reload, reconstruct the draw and qualification to verify the saved stage and discard incompatible data. Reopen the trophy to continue. A new draw replaces the previous local event.

## Arcade high scores

Open **Compete → High scores** to see each event’s top ten for all time, this month, or this week. A week starts at 00:00 UTC on Monday and a month starts at 00:00 UTC on the first day. After a final, choose **Post score**, use three initials or a nickname of up to 16 characters, and avoid real names. The server filters both fields, checks the submitted list, replays the inputs, verifies the total in hundredths, and discards the replay. A submission counts in all three periods. Ties share a place.

Each browser has a random removal key per event, independent of member accounts. Only its hash is stored on the server. Each browser and label keeps an all-time best and one best for each of the latest week and month played. Only the highest total per case-insensitive label appears in each period. Under **My scores on this browser**, delete a tag’s scores across all three boards, even outside the top ten. Other browsers sharing the label retain their own entries. Anyone sharing the browser can manage these scores. Contact support if the key is lost.

Use the flag beside an entry to send it to system administrators. Under **Feature Flags → Reported game scores**, review each entry and keep or remove it. Repeated reports on one pending entry share a queue item. Reports include no free text or reporter details.

## Checkable results

| Input | Expected result |
|---|---|
| [Official examples, p. 138](../../2026-02-18_World-Aquatics_CR-Final.pdf#page=138), DD 2.0, 8 and 7 around five 7.5s or three 7.5s | Both panels retain 22.5 and score 45.00. Arithmetic tests only. |
| [World Aquatics 107B score at 08:36](https://www.youtube.com/watch?v=mrkh8nPVzb4&t=516s), marks 7, 7, 7, 6.5, 6.5, 7, 7.5 | Retain three 7s. 21 × 3.1 = 65.10. |
| [Paris results report, pp. 11–12](https://resources.fina.org/fina/document/2024/10/03/28802278-c220-48cc-996a-d4fd7200d9ce/Paris-2024-Diving-Results-Report-V2.pdf#page=11), 109C with 27 retained points | 3 m final yields 102.60. 10 m preliminary yields 99.90. Same code, different height. |
| Seven 8s, 107B on 3 m, each case in isolation | Clean 74.40, restart 55.80, clearly wrong position 18.60, arms below head 41.85, or failed 0.00. |
