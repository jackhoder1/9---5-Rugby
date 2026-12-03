# 9-5 Rugby — Design Notes

A Retro Bowl–style rugby union strategy game. No twitch controls: play runs at full
pace, freezes into slow-mo at every breakdown or set piece, you make the call, and it
plays out. The game is about **strategy, timing and knowing the laws**.

- **The 9 calls the breakdown.** Every ruck gives 2–5 options.
- **The 5 calls the lineout.** When the ball goes into touch, your lock calls the throw.
- **The captain calls the penalty.** Goal, corner, tap, or scrum.

This build is **offense only**. The opposition's possessions are simulated in one line
("RIVALS kick long. You field it at the 31."). Defence controls come next.

---

## 1. The laws the game uses

All law numbers are World Rugby *Laws of the Game*.

| Law | What it says | In the game |
|---|---|---|
| 15.17 "Use it" | Once the ball is won and available at a ruck, the ref calls "use it" and it must be played within **5 seconds**. Sanction: scrum. | Breakdown decision window is 5s. Time out = **scrum to them**. |
| 15.11 / 15.16 ruck offences | Hands in the ruck, not releasing, not rolling away = penalty. | A jackal penalty against you gets more likely each second you sit on a **poor ruck**. Quick play draws defensive offences (offside, hands in) = penalties for you. |
| 18.12 lineout shot clock | Lineout must form within 30s. Sanction: free kick. | Lineout/scrum window (compressed). Time out = **free kick to them**. |
| 18.3–18.5 quick throw | A quick throw is allowed only before the lineout forms. | The Quick Throw option **disappears after 2s**. |
| 18.8 kicks to touch | Inside your own 22 you can kick directly into touch and keep the ground gained. Outside it, a kick on the full goes back to where it was kicked. | "Clear to Touch" only appears inside your 22. |
| 50:22 | Kick from your own half that bounces into touch inside their 22 → **your** lineout. | "Kick for 50:22" succeeds far more often when their backfield is empty. |
| 18.8c penalty to touch | Penalty kicked into touch → the kicking team throws in. | "Kick to the Corner" gives you the lineout. |
| 20.3 | A team awarded a penalty may choose a scrum. | "Take the Scrum" option. |
| 20.5 | A penalty must be taken without delay. Sanction: scrum. | Penalty window 10s; time out = scrum to them. |
| 20.12–20.14 | Defenders must retreat 10m. If you tap quickly, they can't be penalised for not being back, but they're out of the game until they retreat. | "Quick Tap" within ~2.5s hits a retreating defence; later it hits a set line. Read chip shows "THEIR D RETREAT x/10M". |
| Free kicks | No shot at goal. The 2024 change also removed the scrum option from free kicks. | Free kick = tap or kick only. |
| 17 Mark | Clean catch from an opposition kick inside your own 22 → free kick. | "Call a Mark" on kick returns in your 22. |
| Maul "use it" (2024) | A maul that stops once must be used. | Maul drives, stops once, then becomes a breakdown. |
| 8 Scoring | Try 5, conversion 2, penalty goal 3, drop goal 3, penalty try 7. | Same. |
| Restarts | After a score, the team that conceded kicks off. | You score → they kick off to you. They score → you choose a short or long kick-off. |
| Goal-line drop-out | Ball held up in-goal, or kicked dead in-goal by attackers → defending team drops out from its goal line. | Held up / grubber dead → drop-out → your kick return near their 35. |

## 2. The core timing model

The headline idea: **while you think, both teams reorganise.**

```
your shape    a(t) = a0 + (1 - a0) * min(1, t / 2.2s)
their defence d(t) = d0 + (1 - d0) * min(1, t / 3.2s)
```

- `a0` and `d0` come from what just happened. A line break leaves the defence at
  `d0 ≈ 0.1` (scrambling) and your support scattered (`a0 ≈ 0.25`). A wide shift
  leaves your forwards stranded (`a0 ≈ 0.2`). A pick-and-go keeps your pods close (`a0 ≈ 0.65`).
- The defence resets in about 3 seconds. Analysts treat **under 3 seconds as "quick
  ball"**, and more than half of elite rucks are recycled that fast.
- Every option has a **structure need**. Its effectiveness is:
  `edge = 0.9·(1 − d) − 1.2·need·(1 − a)`.
  - Pick & go: need 0.1. Fast is almost always good.
  - Pod off 9: need 0.35.
  - Pod off 10: need 0.55.
  - Shift wide: need 0.8. Fast **and** scattered = knock-ons, intercepts and an isolated carrier.

So the skill is reading which clock matters more right now:

| Situation | Best timing |
|---|---|
| Defence scrambling, your pods close | **Go now**, tight or blindside |
| Defence scrambling, your backs scattered | Go tight now, or give it ~1s then shift |
| Defence already set, you're scattered | Waiting costs nothing. Let your shape form |
| Poor ruck (jackal on the ball) | **Go now.** Each second adds roughly 6% jackal-penalty risk |
| Clock near 5s | Anything beats a scrum to them |

## 3. Strategy → effect

| Option | What it does | Strong when | Weak when | Side effects |
|---|---|---|---|---|
| Pick & Go | Forward picks from the base | Within 5m of the line; defence scrambling | Forwards gassed | Narrows the D (+overlap wide), tires forwards |
| Pod off 9 | 9 → 3-man forward pod | Pods set; gain-line ball | Pods not there | Narrows the D, tires forwards |
| Pod off 10 | 10 tips on to forward runner | Shifting the point of attack | Scattered shape | Some narrowing |
| Shift It Wide | Spin to the backs | **Narrow** D + scrambling + your shape set → overlaps | Rush defence (intercepts), scattered shape | Resets D width, forwards rest, next ruck often poor |
| Attack Blindside | 9 + wing on the short side | D folded to the open side (2v1 or 2v0) | Blind side covered | Touch risk |
| Box Kick | 9 kicks high to contest | Exiting your half; chasers organised | Poor ruck (charge-down risk) | Resets everything |
| Clear to Touch | Kick out from your 22 | Under pressure in your 22 | — | Their lineout |
| Kick for 50:22 | Bounce it out in their 22 | Empty backfield (wing in the line, fullback up) | 2 deep in the backfield | Fail = their ball deep |
| Grubber | Kick through the line | Rush D / empty backfield, inside 28m | Deep cover | Dead in-goal = drop-out back to you |
| Crossfield Kick | 10 to the far wing | Narrow D, rush D | 2 deep | Wingers own the air |
| Drop Goal | 3 points | Quick clean ball, central, ≤40m | Set D (charge-down), poor ruck | |

**Fatigue:** each forward carry adds fatigue. Gassed forwards gain less, knock on more,
and lose quick-ball speed. Wide play and kicks let them recover.

**Narrowness:** tight carries pull defenders in toward the ruck. The overlap shown in
the read panel grows as they narrow. Shifting wide spreads them back out. This is
the classic "earn the right to go wide" loop.

## 4. Set pieces

**Lineout (the 5 calls it).** Front (95%), Middle (90%), Back (82%), plus Quick Throw
(97%, expires) and Maul (inside 25m). If you throw to where their jumpers are stacked,
the win rate drops 20%. The read chip shows where they are stacked; it is right about 75%
of the time.

- Maul inside 5m: can drive over, or win a penalty / penalty try if they collapse it.
- Back ball: a strike move against backs held 10m away. It has the best break chance of any first phase.

**Scrum.** No. 8 pick-up (power, great near the line), 9-10 strike (backs 5m back),
blindside wing move, or drive for a penalty (risky: you can be penalised too, depending on their pack).

## 5. Penalties

Kick at goal shows the **success %**, based on distance and angle. Kick to the corner
gains 18–36m and gives you the lineout. Tap & go is deadly if taken before they retreat
and ordinary after. Taking a scrum gives your backs space.

Analytics research on rugby penalties finds that **a lineout near the line is worth
roughly 3 expected points**. So kicking to the corner beats a long or wide goal kick,
and a goal is the better choice when it's close and central. The game's numbers follow
that trade-off.

## 6. Opposition (simulated for now)

When you lose the ball, the rivals' possession resolves in a line. Their chance to score
rises steeply the closer to your line they get the ball (≈5% from deep, ≈45% from
your 10m). Possessions that don't score usually end with them kicking to touch (your
lineout), kicking long (your kick return) or you turning them over. That last one gives
you a scrambled defence. Rivals' strength (Club / Provincial / Test) scales this.

## 7. Clock

Two 40-minute halves. Match length compresses time: Quick ×4, Standard ×2, Full ×1.
When the clock goes red, play continues until the ball is dead, as in real rugby. If
it's the first half or you're level or ahead, the 9 gets a **Kick It Dead** option.

## 8. Balance check (`node tools/sim.js 2000`)

Bots playing Standard length vs Provincial rivals:

| Bot | Avg score | Win % |
|---|---|---|
| Random choices | 7.3 – 14.8 | 23% |
| Always option 1, instant | 7.4 – 15.4 | 19% |
| Never decides (always "use it" timeout) | 0 – 39.6 | 0% |
| "Smart" (reads defence, timing, cues) | 15.4 – 10.6 | 63% |

Reading the game is worth more than 2.5 tries a match over random play.

## 9. Roadmap

1. **Defence mode**: their breakdowns. Choose to compete (jackal), fan out, or rush,
   with offside/penalty risk on timing.
2. Squads and player ratings (a fast 13, a heavy pack, a goal-kicking 10).
3. Season mode / Retro Bowl-style franchise (coaching credits, upgrades).
4. Advantage played visibly (keep attacking with a free play).
5. Cards (yellow/20-min red) from repeated infringements.

## Sources

- World Rugby Laws — [Law 15 Ruck](https://passport.world.rugby/laws-of-the-game/laws-by-number/15-ruck/), [Law 18 Touch & lineout](https://passport.world.rugby/laws-of-the-game/laws-by-number/18-touch-quick-throw-and-lineout/), [Law 20 Penalty & free-kick](https://passport.world.rugby/laws-of-the-game/laws-by-number/20-penalty-and-free-kick/), [Law 8 Scoring](https://passport.world.rugby/laws-of-the-game/laws-by-number/8-scoring/)
- World Rugby — [Shape of the Game law changes (use it earlier, scrum-half protection)](https://www.world.rugby/media-zone/advisory/916218), [2024 law changes & trials](https://www.world.rugby/media-zone/advisory/927372)
- [Clarification 2-2026 on "use it"](https://passport.world.rugby/laws-of-the-game/law-clarifications/2026/clarification-2-2026/)
- Frame Sports — [How quick is "quick ball"?](https://framesports.ai/blog/how-quick-is-quick-ball/)
- The Analyst — [Breaking it down: the ruck](https://theanalyst.com/articles/breaking-it-down-the-ruck)
- arXiv — [Kicking for Goal or Touch? An Expected Points Framework](https://arxiv.org/html/2512.00312v2)
- Sportplan — [Pick and go / low-volatility rugby](https://www.sportplan.net/drills/Rugby/trends/pick-and-go-low-volatility-rugby-2025-03.jsp), [Kicking for territory](https://www.sportplan.net/drills/Rugby/trends/kicking-territory-strategy-2025-05.jsp)
- Rugby World — [When to kick and when to run](https://www.rugbyworld.com/featured/rugby-explained-when-to-kick-and-when-to-run-121108)
- World Rugby — [Pods explained](https://www.world.rugby/news/483679)
