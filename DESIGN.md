# Boxkick Rugby — Design Notes

A Retro Bowl–style rugby union strategy game that plays more like chess than an
arcade game. Play runs live on a full pitch with 30 players. Whenever the ball reaches
one of your players, the game **slows to a crawl** (or freezes, in Chess mode) and you
make the call from a **fixed bar of buttons**.

- **The 9 calls the breakdown.** At every ruck the 9 is at the base with the ball.
- **The 5 calls the lineout.** When the ball goes into touch, your lock calls the throw.
- **The captain calls the penalty.** Goal, corner, tap, or scrum.

You play **both ways**: you call the attack when you have the ball and the defence when they do.

---

## 1. How it plays (v2)

| | v1 (first draft) | v2 (now) |
|---|---|---|
| Flow | Cut to a freeze-frame at each breakdown | Continuous play. Time eases into slow-mo at every decision and back out once you choose |
| Buttons | 2–5 different options each time | **Fixed bar.** Same buttons in the same place every time, faded when unavailable |
| Outcomes | Dice rolls on a stat model | **Positional.** Real players, real gaps, real tackles. What you see is what happens |
| Timing | A 5-second timer decided a lot | Mostly chess. In "Chess" mode the game freezes. Timing matters only through how quick the ruck ball is |
| Set plays | — | **S** at the base: run a playbook move, or drag players to draw your own runs |

### The fixed button bar

| Button | Keys | Available when |
|---|---|---|
| Pass Left — Pop / Mid / Wide | Q / A / Z | A team-mate is level or behind on that side. Pop = nearest man (≤9m). Mid = first receiver, usually the 10 or nearest back (5–15m). Wide = long pass to the man in the most space (12–27m) |
| Run | W / Space | You have the ball. The carrier picks the biggest gap in front of him. Just before a defender reaches him (~4.5m), the game slows again: pass, offload, burst, run to contact, or keep running. If he beats the tackle, you're asked again at the next defender |
| Run to Contact | X | Straight and low into the nearest defender, no pause. Secure ruck: jackal steal chance halved, +0.3m in the tackle |
| Pass Right — Pop / Mid / Wide | E / D / C | As above |
| Pick & Go — Left / Right | 1 / 2 | At a ruck only. A forward picks and goes round the guard |
| Kick Pass — Left / Right | 3 / 4 | A back has the ball and a winger is 13m+ wide on that side |
| Grubber | G | A back with 6m+ to the line. Takes real hops as it rolls (see *Bounce*) |
| Box Kick | B | The 9 at the base of a ruck or set piece |
| 50-22 | F | Ball in your own half |
| Drop Goal (shows %) | R | A back in range (≥15%) |
| Kick to Touch / Kick Dead | T | In your own 22 (direct to touch keeps the ground), or when the clock is red to end the half |
| Mark | M | Clean catch from their kick inside your 22 |
| Burst | Shift / J | Once per carry: +18% pace for 1.6s and a step (tackle −15%, −8% for forwards) |
| Offload | O | Carry with the ball free: if he's tackled (not dominantly) with support within 4m, 62% (backs) / 50% (forwards) he gets it away; 15% of the failures go to ground |
| Kick | K | Always on. Press it, then **aim with the cursor** and click (range 52m, 32m for a forward; the dashed circle shows it). K again = auto-kick into the channel furthest from their defenders. Esc / right-click cancels |
| Chip | H | Short kick over the line; the kicker chases his own kick. It scatters a few metres, he has to get round the man he kicked over, and three defenders turn to chase it |
| Set Play | S | At the base of a ruck, scrum or lineout |

**You don't have to wait for slow-mo.** While your carrier is running, every pass/kick/Burst/Offload button stays live at full speed. While a pass is in the air, press a button to **queue** the receiver's move. It fires the instant he catches, with no slowdown, which is how you get the ball through hands fast enough to beat a rush.

Hovering a button draws its preview on the pitch: who the pass goes to, or where the kick lands.

Left means the attacker's left. You attack left-to-right on screen, so left is **up** and right is **down**.

### Decision points

The game slows when:

1. **The ball is available at a ruck** and your 9 (or an acting half-back) is at the base.
2. **A player catches a pass** (except passes inside a called play).
3. **A line break** is on and a cover defender is closing in.
3b. **Just before contact** after you chose Run (not Run to Contact).
4. **You regather** a kick or loose ball, or field a kick-off or kick return.

While you think, the world keeps creeping at about 4% speed in Slow-mo crawl mode, or stops completely in Chess mode. A tackler 5m away needs about 15 real seconds to arrive in crawl mode, so there is a little pressure but not a reflex test.

### Set plays (S)

- **Playbook**: Crash Ball 12, 10 Loop, Switch 13, Miss 12, Out the Back, Blindside Wrap. **Hovering** a play previews its runner lines (blue) and pass chain (gold) on the pitch; click to select, Enter or double-click to run. Run it and the passes happen automatically; the last receiver gets your next decision.
- **Draw it up**: drag any blue player to draw his run. The runs start the moment the ball leaves the base, and then you choose the pass or kick yourself. **Save to playbook** stores the drawn play in your browser, relative to the ruck and the open side, so it works anywhere on the pitch.

### Continuous play and kick offside

- **Turnovers in open play don't stop the game.** A caught kick, an interception, a loose-ball scoop or a jackal steal flips possession on the spot and play carries on, with everyone where they were. The game only resets when the ball is dead: try, touch, knock-on scrum, penalty, held up, "use it".
- **Offside at kicks (Law 10).** When anyone kicks, team-mates in front of the kicker are offside. They stand and ease back, and can't chase, contest or pick up the ball until the kicker or an onside team-mate runs past them. The quickest onside player behind them **sprints through to play them onside**, then joins the chase. A kick pass can only go to a team-mate level with or behind the kicker.
- **Running through.** Receivers run onto the ball and carriers keep their speed while you decide. Kick chasers follow the actual ball, not a fixed spot.

### Defence mode (you defend)

When they have the ball, the bar switches to defensive calls. Their attack is run by an AI that reads overlaps (attackers vs defenders on each side), picks and goes near the line, and kicks from deep. The view is mirrored so **your try line is always on the left**.

**Strategy calls — stay on until you change them**

| Call | Keys | Effect |
|---|---|---|
| Aggression: Passive / Balanced / Aggressive | Q / W / E | **Also sets your tackle type.** Passive = hold line (1.8 m/s), chop tackles, +3% tackle, fewer dominant hits, **calls the mark** on kicks caught in your 22. Balanced = drift (3.0 m/s), chop tackles, calls the mark. Aggressive = rush (5.6 m/s, edges shoot up), **smash** tackles (−7%, ≥35% dominant, 6% high-tackle penalty), 1.5× dominant, −4% tackle, 5% offside penalty per ruck, plays on instead of calling the mark |
| At the ruck: Compete / Fan out | A / S | Compete sends a jackal (36% steal if he beats their support; 14% of failed contests = hands-in-ruck penalty). Fan out puts everyone in the line |
| Backfield: 1 deep / 2 deep | C / V | Override the default (2 in your half, 1 in theirs, 0 near your line) |

**Space — tap, mash or hold**

| Input | When | Effect |
|---|---|---|
| **Tap** | Just as their carrier runs into your tackler (within 0.45s) | **Big hit**: +6% tackle, ≥60% dominant. Optional: no tap = a normal tackle |
| **Mash** (6 presses) | While their ruck ball isn't out yet | **Compete** set = jackal (win = holding-on penalty to you); **Fan out** = counter-ruck (win = live turnover). Early (before their second support man binds) 13% + 5% if you mashed it inside 1.2s, otherwise slows their ball 1.2s. Late: 4%, and men out of your line. 6% off-feet penalty |
| **Hold** (over 0.2s) | Any time | **Intensity** (below) |

**Automatic now:** shoot up = hold → while a pass is in the air · charge down = hold → as their 9/10 kicks (20% chance, from a man within 5m) · call mark = decided by your aggression.

**Goal kicking** is two presses. **Power:** stop the bar inside the gold band for the distance; short of it the kick drops short, and well past it the accuracy window shrinks. **Accuracy:** stop the marker on the gold sweet spot. The wind moves the spot (shown on the card), and it narrows with distance and angle. Timing error decides it: an average player lands about 64% from in front and about 31% from 5m in from touch; a sharp one about 94% and 54%.

**50:22** lands within a few metres of where it was aimed, not exactly on it, and half the time the bounce takes over (it can sit up in field or hop away from touch). Tried at every chance, it comes off about 31% of the time.

**Match log.** After the final whistle (or Shift+L at any time), *Save match log* downloads a JSON file. It holds every event, every decision by you and the opposition with all 30 player positions at that moment, and every goal kick's power and accuracy, so a game can be reviewed later.

**Player profiles.** Every shirt number has its own top speed, acceleration and skills (0–1). Forwards are bigger and slower; within each unit the jobs differ.

| # | Position | Speed m/s | Power | Evade | Tackle | Hands | Kick | Jackal |
|---|---|---|---|---|---|---|---|---|
| 1 / 3 | Props | 6.0–6.1 | 0.85–0.88 | 0.1 | 0.66 | 0.42–0.45 | 0.1 | 0.3 |
| 2 | Hooker | 6.6 | 0.78 | 0.22 | 0.72 | 0.60 | 0.12 | 0.70 |
| 4 / 5 | Locks | 6.5 | 0.80 | 0.15 | 0.72 | 0.55 | 0.1 | 0.35 |
| 6 | Blindside | 6.9 | 0.75 | 0.30 | 0.86 | 0.58 | 0.15 | 0.70 |
| 7 | Openside | 7.1 | 0.65 | 0.35 | 0.86 | 0.62 | 0.15 | 0.92 |
| 8 | No. 8 | 7.0 | 0.85 | 0.35 | 0.76 | 0.62 | 0.15 | 0.55 |
| 9 | Scrum-half | 8.0 | 0.30 | 0.70 | 0.60 | 0.95 | 0.78 | 0.40 |
| 10 | Fly-half | 8.2 | 0.38 | 0.70 | 0.58 | 0.95 | 0.95 | 0.20 |
| 11 / 14 | Wings | 9.1 | 0.50 | 0.85 | 0.62 | 0.70 | 0.40 | 0.20 |
| 12 | Inside centre | 8.3 | 0.72 | 0.50 | 0.82 | 0.80 | 0.60 | 0.40 |
| 13 | Outside centre | 8.6 | 0.60 | 0.72 | 0.76 | 0.80 | 0.45 | 0.30 |
| 15 | Fullback | 8.8 | 0.50 | 0.75 | 0.66 | 0.82 | 0.86 | 0.20 |

Where they count:
- **Tackles:** the tackler's tackle skill. In space, the runner's evasion and the speed gap between them. Size both ways: a big carrier on a small tackler gets extra metres and fewer dominant hits against him. Square on at a jog, a 15 stops a hooker about 80% of the time; a wing at full pace gets past a prop about a third of the time, and a prop chasing a wing from behind gets him 37% of the time.
- **Ruck gain:** a heavier carrier falls further forward in the tackle.
- **Passing and catching:** a prop's wide pass goes to ground about 8% of the time, a 9 or 10's about 2%; receivers with poor hands drop more.
- **Kicking:** range (a 10 about 54m, a hooker 26m), accuracy and shank chance (2% for a 10, 26% for a hooker). A forward's grubber sprays off line, and drop goals depend on the kicker.
- **Jackal:** the best poacher near the ruck goes for it (your 7 beats a prop), and success scales with his jackal skill. Counter-rucks scale with power.
- **Offloads:** good hands plus strength.

**Bounce.** A kick that lands with nobody under it, and every grubber as it rolls, takes real oval-ball hops: about 35% sit up for the chaser, 40% skid on roughly straight, and 25% are wicked bounces anywhere from sideways to straight back. That is the risk in kicking. In testing, chipping every single time got the ball back about 30% of the time, and grubbering every time inside their half about 21%. Pick your moment: a rushing line or an empty backfield.

**Attacking depth.** The attacking line is a backward diagonal: every pod and back further from the ruck stands deeper than the man inside him, about 1.5m deeper for every 5m across. At a ruck the first pod is about 4m deep, the second about 7m, the 10 about 8m, the 12 10m, the 13 12m and the wing about 14m. In open play the same diagonal holds behind the ball (backs 3.5m plus 0.3m per metre across, up to 10m). The line holds its depth until the 9 passes, then runs onto the ball. A pass can't go through a defender: if he's in its path at body height and doesn't take it, it hits him and goes loose. Set plays: Crash Ball 12, 10 Loop, Switch 13, Miss 12, Out the Back, Blindside Wrap, Fullback Strike, Dummy Switch, Double Miss, 13 Hard Line, Pod Tip-On, 10 Inside Ball (keys 1–9, 0, -, = in the book).

**Their defence learns you.** Every call you make is filed as a habit: your wide game, blind-side play, pick-and-go and pods, chips and grubbers, 50:22s, set plays. Calls in a possession that ends in a line break count extra, and a try counts double. How well they've read a habit grows with how often you use it, how often it works, how long the match has gone, and how good the rivals are. Once they've read one, the feed says so ("THEY'VE READ YOUR BLIND-SIDE PLAY…") and they counter it:
- their nearest man shoots up on that kind of pass;
- an extra man, then two, covers the short side;
- they switch to Up & in against your wide game, or Rush & fold against your pods;
- they keep two men back against kicks in behind, and a wing drops into the corner against 50:22s.

So mix it up. In testing, the scrum blind-side move went from about 31% tries in the first half to about 14% in the second.

**Set-piece defence.** Backs mark backs man for man on the inside shoulder (a bug used to leave the blind wing unmarked). At a scrum their 9 and back row break off the instant the ball is out, and the 9 and blind-side flanker cover the short side for the first few seconds. A defender marking the receiver never drifts past him, tacklers come from the inside shoulder, and the touchline is an extra defender: a tackler on the inside of a man within 7m of touch gets up to +16%, and inside 3m sometimes bundles him out. On a line break both back men and anyone within 30m across take chasing angles at the carrier.

**Intercepts.** Tap **Space** while their pass is in the air: the defender who can get to the ball's flight soonest goes for it. About 15% of attempts are picked off; a miss leaves him out of your line.

**Stamina** works the way fatigue does in a real match. In Super Rugby, forwards rest about 4 seconds for every 1 second of hard work, and backs about 6 ([World Rugby Passport](https://passport.world.rugby/conditioning-for-rugby/introduction-to-conditioning-adult/game-demands/game-demands/work-to-rest-ratio)). The quick muscle fuel (phosphocreatine) is about 65% back 90 seconds after a hard effort and about 85% after 6 minutes ([Bogdanis et al.](https://pubmed.ncbi.nlm.nih.gov/7714837/)). Each player has two numbers:
- **Short-term stamina:** sprinting and contact burn it (defenders also pay the team's effort: pushing up, shifting, intensity; forwards pay 15% more). Walking or jogging gets it back (time constant 45s). **At every stoppage** it recovers for as long as that stoppage really lasts (time constant 70s): about 35s for a lineout, 45s for a penalty, 60s for a scrum, 95s for a try and conversion. A lineout gives back about 40% of what's missing, a try about 75%.
- **Match fatigue (cap):** hard work slowly wears down the ceiling that stamina can recover to. By full time it sits around 86%, and half-time gives back half of what was lost.

A tired player is slower (down to 88% speed) and misses more tackles (up to −12%). Players under 70% show a bar beneath them, and the GAS bar is your team's average.

**50:22** needs a back with a real boot (kicking skill of 0.55 or more), in his own half, with no defender within 4m. It goes down the near touchline to land inside their 22, and is only available when that's within his range (the 10 from about his own 31m line, the 9 from about 36m). Tried at every chance, it comes off about 23% of the time.

**Formations.** You pick one for each side of the ball; it stays until you change it (**N** / Shift+N, or click the FORMATION chip) and is remembered between matches. It takes effect at the next breakdown.

| Attack | Shape | Strength | Weakness |
|---|---|---|---|
| **1-3-3-1** | A pod of three either side of the ruck, one forward on each edge | Balanced: carries both ways, an edge threat | Needs the pack to re-form every phase |
| **2-4-2** | One pod of four (three plus a decoy) off the ruck, two forwards on each edge; 10 and 12 link | Gets it wide fast, fewer rucks | The pack takes 3–4 phases to re-form after a set piece; the lone middle forward can be isolated |
| **3-3-2** | Two pods of three and a pair on the open edge | Compact, quick to re-form, a lot of carriers to the open side | Little blind-side threat |
| **1-3-2-2** | A lone blind-side forward, a pod of three, two pairs going wide | Threatens both sides | Thin at each point |
| **Tight** | All the forwards in close pods either side of the ruck | Pick-and-go, short carries and cleanouts near the line | No width from the forwards |

| Defence | How the line moves | Beaten by |
|---|---|---|
| **Drift** | Slides out with the ball, the touchline as an extra man | Direct runners winning the gain line |
| **Blitz** | The whole line shoots up on the pass | Inside balls, decoys, kicks in behind; one man out of sync |
| **Rush & fold** | Inside men rush the first receivers, outside men drift | Quick hands past the rushers |
| **Umbrella** | The edges come up first, outside-in | Inside passes and switches |
| **Up & in** | Outside men shoot in on the man one in from the edge | Width beyond them: the skip to the wing, the cross-kick |

Your Aggression call is now line speed (Passive ×0.65, Balanced ×1, Aggressive ×1.3) plus your tackle type. The opposition picks an attacking shape and a defensive system for the match and may change them at half-time; their pack goes Tight within 8m of your line. In testing, every formation was viable and none dominated: 3.9–5.0 tries a match in attack, 4.7–5.9 conceded in defence. Sources: [Sportplan: 1-3-3-1 pods](https://www.sportplan.net/drills/Rugby/trends/attacking-shape-1-3-3-1-pods-2025-05.jsp), [rugby365: secrets of the 2-4-2](https://rugby365.com/tournaments/super-rugby/news-super-rugby/revealed-secrets-of-the-2-4-2-system/), [The Rugby Site: modern shapes](https://www.therugbysite.com/blog_posts/how-to-get-into-shape-on-attack-and-use-your-spares-the-modern-way), [Sportplan: drift vs blitz](https://www.sportplan.net/drills/Rugby/trends/defensive-systems-drift-blitz-2025-01.jsp), [Wikipedia: blitz defence](https://en.wikipedia.org/wiki/Blitz_defence).

**Their attack** follows the modern 1-3-3-1 pattern. A pod carries close to fix defenders, the 10 pulls it back on the next phase, then they hit the edge. They change direction when they run out of width (or after four phases), and they go wherever the numbers are. Off a set piece they sometimes run a called play (around 40% of real Test tries are first-phase). On top of the pattern they read your defence: offside men still retreating, a rushing line (short balls inside it, or chips and grubbers behind it), a gassed line (move it wide), an empty backfield (kick into it), and support at the tackle (offload). Stronger rivals make the good read more often. Sources: modern Test rugby averages about 3 phases per possession and 82 rucks per team ([The Analyst](https://theanalyst.com/2023/09/how-rugby-has-evolved)); 1-3-3-1 pod roles ([Sportplan](https://www.sportplan.net/drills/Rugby/trends/attacking-shape-1-3-3-1-pods-2025-05.jsp)); try sources and phases ([Rugby World](https://www.rugbyworld.com/countries/england-countries/analysis-mapping-46-tries-england-scored-2016-75258)); attack principles ([Human Kinetics](https://us.humankinetics.com/blogs/excerpt/rugbys-four-principles-of-play-test)).

**Defence always runs at full speed. The bar is your defence's gas.** Every metre your line runs costs gas (sprinting costs far more than jogging), and so does every tackle (0.6), every Space mash at a ruck (0.5), every ruck (1.2, rising to 2.7 deep into a set: phase after phase wears a defence down) and every counter-ruck (2). Holding → costs extra (0.35/s), shifting with ↑/↓ a little (0.15/s). Gas comes back slowly: 0.45/s while that side is attacking, +4 at each stoppage, and a full tank at half-time. A gassed defence is slower (down to 88% speed) and misses more (up to −10% tackle success). **Both sides tire the same way**, so long multi-phase attacks are a real way to break the AI's defence: watch the THEIR D chip (FRESH / BLOWING / GASSED). Hold **Space** for **intensity**: your team runs 14% faster, and nothing else, but it burns 5 gas a second on top. **You steer the defence as one unit** with the arrow keys: the AI keeps the wall's shape and the arrows change how the whole line plays. ↑ / ↓ replace the old Numbers buttons.

| Key (hold) | The line | Effect |
|---|---|---|
| → | **Pushes up**: line speed ×1.6, tacklers close faster | **Driving tackles**: in testing about half were dominant, but 30% were missed. If a pass is in the air, the man nearest the receiver **shoots up** to try to steal it |
| ← | **Sits back**: line speed ×0.4, stands 4m off the ball | **Safe tackles**: 17% missed, few dominant hits |
| ↑ / ↓ | **Shifts** up or down the screen, up to 7m | Covers the side they're attacking |

Strategy calls can be changed any time.

"Their attack: Simulated" on the title screen brings back the one-line summaries if you only want to attack.

---

## 2. Defence research → the defensive AI

### What real defences do

- **Defend space, not men.** Defenders stack tight near the ball and spread wider further from it. Planet Rugby: "the threat is not the man but the ball."
- **Ruck roles.** Rugby Coach Weekly: the *guard* (1) sits beside the ruck and stops pick-and-go; the *bodyguard* (2) covers the 9 sniping or a short pass; the third man connects to the rest of the line. With ruck ball of about 3 seconds or more, a defence can set three either side. Quicker ball means it can't fully set.
- **Fold or hold.** When the ball leaves, the guard on the side the ball didn't go to either **folds** round the back of the ruck towards the ball (most common) or holds.
- **Backfield.** Modern teams usually keep **two deep** (often the 10 and the full-back). Wingers drop back when the attack is in an obvious kicking position.
- **Drift.** Defenders slide outward on the inside shoulder of their man and use the touchline as an extra defender. Tackles are side-on. It gives up width rather than depth. **Beaten by** an inside pass or a switch that catches a defender sliding, or by getting the ball wide with time on it.
- **Rush / blitz.** The line shoots up together on a trigger (the pass leaving the 9's hands) and puts the receiver under pressure before he can act. **Beaten by** chips and grubbers into the space behind, a wide pass that gets outside the rush, or one defender being out of sync.
- **Tackling.** Across levels, about 7 in 10 tackles succeed; the elite are higher. Only around 10% of made tackles are dominant.
- **Offside at the ruck (Law 15).** Players on the wrong side must retreat before they can rejoin. Quick ball catches them out.

### How the AI does it

| Behaviour | Implementation (`src/sim.js`) |
|---|---|
| **A wall, not a swarm** | Each defender has a slot in the line. Only the nearest one or two, plus anyone square in the carrier's channel, go for the tackle. Everyone else holds his spacing. |
| Ruck roles | Closest slots either side of the ruck are the **guards** (1.5m out). Spacing then widens with distance (power curve, max ~11m gaps). The last defender sits ~5m in from touch. |
| Number matching | Attackers each side of the ruck are counted, and defenders are split in the same proportion (min 2 on a blind side wider than 7m). |
| Fold | A defender who has to cross the ruck runs **behind** it (offside line +3m) before going across. Never through it. |
| Backfield | 2 deep in your half (full-back + blind wing), 1 between the halfway and their 22, 0 on their goal line. |
| Offside & retreat | Defenders on the wrong side of the offside line at a ruck are flagged (light red) and must retreat before they can tackle. If the ball is played while one is close by, the ref may play **advantage**, then come back for the penalty if you gain under 10m. |
| Line speed | On "ball played" the line advances together. **Drift** 3.0 m/s, sliding 55% with the ball, sitting on the inside shoulder. **Rush** 5.6 m/s, edge defenders shoot 2.5m further up. Club sides drift more; Test sides rush more. |
| Touchline | Slots never slide past 3m from touch. The touchline is the extra defender. |
| Tacklers | Run an **interception course** (aim at where the carrier will be), not a chase. |
| Beaten defenders | Turn and chase if close to the carrier. Otherwise they scramble back behind the ball in their lane. |
| Tackle | Base success: Club 0.82, Provincial 0.86, Test 0.91. +0.08 with a second defender close, −0.25 chasing from behind, −0.05 for a fast carrier, −0.06 for a back against a forward, −0.3/m of reach beyond 1.1m. Dominant tackles (~5–10%) drive the carrier back and slow the ruck. |
| Jackal | The nearest defender within 4m goes for the ball. If he's on it for 1.2s before your first support arrives, it's a turnover or holding-on penalty (Club 0.2, Test 0.31). **Support your carriers.** |

### What beats what

| Defence look | Try |
|---|---|
| Light-red (offside) defenders still retreating | Go now. Quick ball, pick & go, or pop off 9 |
| Narrow defence after several tight carries | Wide pass / Miss 12 / kick pass |
| Rush defence | Grubber, kick pass, Miss 12 (get outside the rush) |
| Drift defence sliding early | Switch 13, 10 Loop, inside pops |
| Blind side 2v1 after a fold | Blindside Wrap / pass to the blind side |
| Empty backfield (wing up in the line) | 50-22 from your half, grubber near their line |

---

## 2b. Goal kicking (conversions & penalty goals)

- **Where (Law 8):** a conversion is taken from anywhere on a line through the spot where the try was grounded, parallel to the touchline. A penalty kick at goal is taken from the mark or anywhere behind it on a line through the mark.
- **Shot clock:** 60 seconds for both (conversion: from the try being awarded; penalty: from indicating a kick at goal). Run out = kick disallowed (penalty: scrum to them).
- **Charge:** conversion defenders stand behind their try line and may charge once the kicker starts his run-up. A short conversion (5m back) is charged down 12% of the time, and the risk drops to 0 by 15m back.
- **Success model:** depends on the **angle the posts make from the spot** (5.6m apart) and the distance: `logit = −1.3 + 0.42·angle° − 0.03·distance`.
  - Under the posts: 97%.
  - 15m line: 42% right on the try line, 78% at the best spot (18m back).
  - 5m from touch: 19% on the line, 44% at best (24m back).
  - Penalties in front: 97% from 22m, 70% from 40m, 47% from 50m.
- **Strike meter:** a marker sweeps across a gold sweet spot (faster for longer kicks). Your chance is multiplied by 1.15 for a perfect strike, down to 0.25 at the edge of the meter.
- Opposition conversions use the same model from their best spot.

**Set-piece defence:** at scrums and lineouts the packs guard the set piece, so the defending backs don't stand as ruck guards. They spread across and match the attacking backs man for man, winger on winger.

## 3. The laws the game uses

| Law | In the game |
|---|---|
| 15.17 "Use it" — 5 seconds once the ball is available | "USE IT" countdown chip at the ruck (game time). Run out = scrum to them |
| 15 Offside at the ruck | Offside line drawn red at the ruck; offside defenders must retreat |
| Advantage | Ref plays on after defensive offside. Penalty if no real gain |
| 18 Lineout, quick throw | 5 calls front/middle/back/maul. Quick throw only available before the lineout forms |
| 18 Kicks to touch | Direct to touch only from your own 22 |
| 50:22 | Kick from your own half that bounces out in their 22 → your throw |
| 20 Penalty options | Goal (with %), corner (your throw), quick tap (they're still retreating 10m), scrum |
| Free kicks | Tap or kick; no goal, no scrum (2024 change) |
| 17 Mark | Clean catch from their kick in your 22 |
| Maul "use it" | Maul that stops must be used → ruck |
| 21 Goal-line drop-out | Held up / grounded by defence in-goal → drop-out to you |
| 8 Scoring | Try 5, conversion 2, penalty goal 3, drop goal 3, penalty try 7 |

---

## 4. Balance check

`node tools/sim.js 10` plays full Standard matches headless with simple bots (no human reading the game):

| Bot | Score | Tries | Line breaks | Rucks | Avg ruck | Knock-ons |
|---|---|---|---|---|---|---|
| Random buttons | ~6 – 25 | 0.5 | 1 | 30 | 2.3s | 3.6 |
| Simple "smart" | ~10 – 30 | 1.6 | 3 | 37 | 2.4s | 6.8 |

The bots can't read the wall, so these are a floor. A human picking gaps should do much better. Numbers to tune next: opposition scoring, jackal rate and pass-error rate.

## 5. Roadmap

1. Smarter opposition attack (set plays, reading your line speed).
2. Player ratings and squads (pace, handling, tackle, kicking).
3. Offloads in the tackle, chip-and-chase, a switch-pass button.
4. Season mode / Retro Bowl-style franchise.
5. Portrait layout for phones (rotate the pitch).

## Sources

- World Rugby Laws — [Law 15 Ruck](https://passport.world.rugby/laws-of-the-game/laws-by-number/15-ruck/), [Law 18 Touch & lineout](https://passport.world.rugby/laws-of-the-game/laws-by-number/18-touch-quick-throw-and-lineout/), [Law 20 Penalty & free-kick](https://passport.world.rugby/laws-of-the-game/laws-by-number/20-penalty-and-free-kick/)
- [Clarification 2-2026 on "use it"](https://passport.world.rugby/laws-of-the-game/law-clarifications/2026/clarification-2-2026/)
- Planet Rugby — [To blitz or not to blitz? How the best teams defend](https://www.planetrugby.com/news/to-blitz-or-not-to-blitz-how-the-best-teams-in-the-world-defend-in-the-golden-age-of-rugby)
- Sportplan — [Defensive systems: drift vs blitz](https://www.sportplan.net/drills/Rugby/trends/defensive-systems-drift-blitz-2025-01.jsp), [Defence line at the ruck](https://www.sportplan.net/s/Rugby/defence-line-at-the-ruck.jsp)
- The Rugby Magazine — [Defensive systems: blitz or drift](https://therugbymagazine.com/tactics-handbook/defensive-systems-blitz-or-drift)
- Rugby Coach Weekly — [Defence systems: roles at the ruck, fold or hold](https://rugbycoachweekly.net/rugby-coaching/defence-systems-heads)
- World Rugby Passport — [Back line defence key factors](https://passport.world.rugby/coaching/key-factor-analysis/unit-skills/back-line-defence/)
- Frame Sports — [Rugby tackle and collision stats](https://framesports.ai/blog/rugby-tackle-and-collision-stats/), [How quick is quick ball?](https://framesports.ai/blog/how-quick-is-quick-ball/)
- The Analyst — [Breaking it down: the ruck](https://theanalyst.com/articles/breaking-it-down-the-ruck)
- arXiv — [Kicking for Goal or Touch? An Expected Points Framework](https://arxiv.org/html/2512.00312v2)


## Kick-offs and restarts (Law 12), played live

Every kick-off and drop-out is now played out on the pitch. You see both teams line up, pick the kick (or, when they kick, your receiving set-up), and watch the chase and the catch.

**The law** ([World Rugby Law 12](https://passport.world.rugby/laws-of-the-game/laws-by-number/12-kick-off-and-restart-kicks/)):
- All restarts are drop kicks. A kick-off is from the centre of halfway; after a score, the team that conceded restarts.
- The kicker's team must be behind the ball; the receivers stand on or behind their 10m line.
- It must reach the 10m line (a 22 drop-out must cross the 22, a goal-line drop-out the 5m line). If not, the receivers choose a retake or a scrum.
- Straight into touch on the full: they choose a retake, a scrum or a lineout.
- Into their in-goal untouched and grounded straight away: a retake or a scrum.
- No mark can be called from a restart.

**How teams use it** ([Rugby World: kick-offs as the third set-piece](https://www.rugbyworld.com/takingpart/rugby-explained-kick-offs-120112), [The42 on restarts](https://the42.ie/1380240)):
- The chase line is seven forwards split either side of the kicker, the wings on the edges and the centres split between them; two stay back.
- Teams rarely kick to the middle. They go left or right: high to the 10m area or high to the 22, where wings and centres contest, or long and deep to pin the receivers in and make them kick it back (the most common, lowest-risk choice).
- A short restart that drops just past the 10m is hard to land and well defended; Test sides win only a small share back.
- The receivers set up in pods (a jumper with a lifter each side) with the back three deep.

**In the game**

| Your restart | Lands | Hang | Your chance when both sides are under it |
|---|---|---|---|
| Short (left / right) | just past their 10m | 3.3s | about 30% |
| High to the 22 (left / right) | on their 22 | 4.3s | about 20% |
| Long (left / right) | deep, near the corner | 3.7s | no contest: they field it |

Their set-up shifts those odds: a stacked front cuts the short kick's chance to about 18%; sitting deep raises it to about 42%. The kicker's own skill can still shank it out on the full or short of the line. A receiver can spill it (about 8% with a chaser on him, 2.5% without, less for good hands): scrum to the kicking team.

When they kick to you, pick **Standard**, **Back three deep** or **Stack the front** first. They mostly go long or high to the 22, sometimes short, and stronger rivals read your set-up (deep invites the short one, a stacked front the long one). Hover a kick option to see where it lands. A bad restart from them gives you the choice: scrum, re-kick, or (out on the full) your lineout.
