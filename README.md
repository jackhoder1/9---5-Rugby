# Boxkick Rugby

A Retro Bowl–style rugby strategy game that plays like chess. Play runs live on a full
pitch. Every time the ball reaches one of your players, the game slows to a crawl and
you make the call from a fixed bar of buttons.

> **Read the defence. Make the call.**

## Play

No build step. Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
# → http://localhost:8000
```

Best in landscape. On a phone, upright: the pitch on top (attack going up) and buttons below, pass left stacked far left and pass right far right (pop at the bottom), the rest in the middle. Sideways: thumb buttons either side of the pitch. Pick **Thinking time → Chess** on the title screen to freeze the game completely while you decide.

## Controls

| | |
|---|---|
| **Q / A / Z** | Pass left — pop / mid / wide |
| **W** | Run — slows again just before contact so you can pass, offload or step |
| **Hold Space** | Wait: play on at full speed while your men get back into shape (the ruck "use it" clock keeps running). Let go to make your call |
| **X** | Run to contact — straight into the tackle for a secure ruck, no pause |
| **E / D / C** | Pass right — pop / mid / wide |
| **1 / 2** | Pick & go left / right (at a ruck) |
| **3 / 4** | Kick pass left / right |
| **G** grubber · **B** box kick · **F** 50-22 · **R** drop goal · **T** kick to touch · **M** mark |
| **Shift/J** burst · **O** offload · **K** kick · **H** chip | |
| **S** | Set play: run a playbook move, or drag players to draw their runs |
| **N** / Shift+N | Formation: your attacking shape (1-3-3-1, 2-4-2, 3-3-2, 1-3-2-2, Tight) or, on defence, your system (Drift, Blitz, Rush & fold, Umbrella, Up & in). Stays until you change it |
| **P** | Pause |

Faded buttons aren't available right now. Buttons stay live while your carrier runs, and pressing one while a pass is in the air queues the receiver's move.

**Defence:** always runs at full speed. You steer the whole line as one unit: hold **→** push up (driving tackles, shoot up on passes, charge down kicks) · hold **←** sit back (safe tackles) · **↑/↓** shift the line. **Space**: tap while their pass is in the air = go for the intercept · tap as their carrier hits your man = big hit · mash at a ruck = jackal / counter-ruck · hold = intensity (faster legs only, burns gas fast). The bar is your defence's gas: running, tackles and rucks all burn it, and it comes back slowly. Their defence tires the same way, so long attacks wear them down. Q/W/E passive/balanced/aggressive (also sets the tackle: chop / chop / smash, and whether you call the mark) · A/S compete/fan · C/V 1 or 2 deep. Hover a button to preview the pass or kick on the pitch.

**Goal kicking:** slide along the conversion line (mouse / ↑↓ / wheel), then three presses (click or Space): start the run-up, stop the **power** bar in the gold band, stop the **accuracy** marker on the gold sweet spot (the wind moves it). **Shift+L** or the full-time screen saves a match log.

## What's in this build

- 30-player live simulation. The defence is a connected wall: guards at the ruck, matched numbers each side, fold round the back, two deep, drift or rush line speed. Only the nearest defenders tackle. See [DESIGN.md](DESIGN.md) for the research behind it.
- Rucks with real support arrival, jackal threats and offside defenders who have to retreat (advantage played).
- Kick-offs and drop-outs played live: pick short, high to the 22 or long, left or right (hover to see where it lands); when they kick, pick your receiving set-up. Law 12 applies: 10 metres, out on the full, dead in-goal.
- Lineouts called by the 5 (read their jumpers), mauls, scrums, penalties (goal % / corner / tap / scrum), free kicks, the mark, kick returns, 50:22s, grubbers, crossfield kicks, drop goals.
- Playbook with 6 moves plus your own drawn plays, saved in your browser.
- Defence mode: their AI attacks, you make the line call at every ruck and pick the tackle as their carrier arrives. Contest their lineouts and scrums.

## Files

| File | |
|---|---|
| `src/sim.js` | Pitch simulation: players, ball, defence and attack AI, tackles, rucks, kicks. Pure JS, runs in Node. |
| `src/match.js` | Match flow: score, clock, set-piece and penalty calls, simulated opposition. |
| `src/plays.js` | The playbook. |
| `src/game.js` | Rendering, slow-mo time control, button bar, set-play editor. |
| `tools/sim.js` | Headless balance check: `node tools/sim.js 10` |
