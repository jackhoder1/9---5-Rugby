# 9-5 Rugby

A Retro Bowl–style rugby strategy game. Play runs at full pace, then drops into
slow-mo at every breakdown. You make the call before the ref's "use it" count runs out.

> **The 9 calls the breakdown. The 5 calls the lineout.**

## Play

No build step. Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
# → http://localhost:8000
```

Controls: click/tap an option or press **1–5**. **P** pauses.

## What's in this build (offense only)

- Breakdowns with 2–5 contextual options: pick & go, pods, shift wide, blindside, box kick, clearance, 50:22, grubber, crossfield, drop goal.
- **Timing matters.** Defence and your shape both reorganise while you decide. Go quick against a scrambling D, and wait when you're the one out of shape. Run out the 5-second "use it" count and it's a scrum to them.
- Lineouts called by the 5 (read their jumpers, quick throws that expire, mauls).
- Scrums, penalties (goal % / corner / quick tap / scrum), free kicks, the mark, kick returns, kick-offs.
- Opposition possessions are simulated; defence controls come next.

See [DESIGN.md](DESIGN.md) for the laws, the strategy model and the balance numbers.

## Files

| File | |
|---|---|
| `src/engine.js` | All rules and outcomes. Pure JS, no DOM. Runs in Node. |
| `src/game.js` | Canvas rendering, slow-mo, UI. |
| `tools/sim.js` | Bot balance simulator: `node tools/sim.js 2000` |
