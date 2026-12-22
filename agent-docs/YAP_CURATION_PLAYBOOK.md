# Yap Curation & Editorial Cutting Playbook (`@orenmeetsworld` Reference Lane)

> **Strict Scope & Lane Separation (Batch Factory Section 2 — Unscripted Talking Shorts):**
> - **Applies ONLY to:** **Section 2 Yapping Shorts** (candid live-camera talking takes across Outdoor, Fitness, and Reflections — minimal/zero voiceover).
> - **Reference Anchor:** Distilled directly from David's saved `@orenmeetsworld` guide (*The Art of Yapping*, `CS0A4hJfcy4.vb`) and David's verbatim note: *"how we cut that is going to be dependent on what makes a good yap video interesting to listen to because sometimes I'm not very interesting when I'm talking."*
> - **Strictly Separate From:** Section 1 Music/Visual Reference Reels (`collaborativeLens`) and Section 3 Scripted VO Features ([SPOKEN_RECAP_PLAYBOOK.md](./SPOKEN_RECAP_PLAYBOOK.md) & [SPOKEN_SCRIPT_CALIBRATION_LEDGER.md](./SPOKEN_SCRIPT_CALIBRATION_LEDGER.md)).

---

## 1. The Keep-or-Kill Gate (5 Valid Yap Archetypes)

Never promote a talking clip into `day_audit.json -> rankedYaps` just because the audio is clean or long. ~90% of watchable yaps belong to **one of 5 concrete archetypes** (`yapArchetype`):

| `yapArchetype` | Mechanism (Why Viewers Stay) | Outdoor / Fitness Example |
|---|---|---|
| `strong_take` | Clear opinion ("best / worst / overrated") + concrete defense that invites agreement or pushback. | *"Instant coffee isn't coffee — I'm ditching it for straight caffeine pills in town."* |
| `strong_take_education` | Strong opinion hook that pivots immediately into a real breakdown or learned lesson. | *"Two merino layers is useless at 1°C wet — here's why synthetic beats down once humidity spikes."* |
| `small_epiphany` | Relatable everyday observation viewers feel instant kinship with (*"oh yeah, I do that too"*). | *"Funny how the second you take a 20 kg pack off, your legs convince you to hike 20 km on a rest day."* |
| `humor_scenario` | Dry, self-deprecating moment, absurdity, or candid reaction where the speaker is amused or humbled. | *"Staring at a 400m waterfall and all I can think about is which boulder fell off the cliff."* |
| `story_time` | Compact real mini-narrative with a setup, complication, and turn. | *"I missed the trail, followed a goat path for two hours, and somehow ended up above the cirque."* |

### Hard Kill List (Do NOT Rank)
- **Logistics / itinerary updates with no take** (*"Today I'm hiking 12 km to Gavarnie and buying groceries"* — route that data to Section 3 `@susi.ritter` Day Recaps instead).
- **Generic platitudes / motivational filler** (*"Always remember to enjoy the journey"*).
- **Low-energy monotone rambling** where David sounds tired or bored of his own sentence (Oren's rule: *if the speaker isn't engaged, the viewer feels it instantly*).
- **Unfinished thoughts** with zero landing or payoff unless a crisp 1-line `bridgeTitles` overlay cleanly frames the turn.

---

## 2. Three Cutting Shapes for Stream-of-Consciousness Takes

When auditing a 45–180s raw talking clip, look for one of Oren's 3 structures inside the transcript and cut ruthlessly to expose it:
1. **Hook → Story → 1–2 Points:** Open on the sharp claim/observation, keep the tightest concrete anecdote, land on 1–2 crisp reasons.
2. **8-Mile Objection:** State the take → keep the line where David acknowledges the obvious counterargument (*"I know people say..."*) → land on his actual reasoning.
3. **3–4 Rapid Observations:** Slice a multi-topic rant into 3–4 punchy micro-takes separated by tight ReCut splices (or short `bridgeTitles` labels).

---

## 3. Editorial Cutting Rules (Beyond Silence Removal)

Automatic ReCut silence trimming (`>0.75s` gaps) is only the baseline. Stage C should actively sculpt raw talking clips using three schema controls on `AuditedYapSchema`:

1. **Start Late / Pull the Real Hook (`keptSpans`):**
   - Oren's *"redo the start at the end"* rule: the first 5–15 seconds of an unscripted take are almost always warm-up throat-clearing (*"So, uh, yeah, I was just thinking..."*), while the sharpest hook lands mid-clip or at the end.
   - Either set `inSec` *after* the warm-up, OR pass `keptSpans: [[lateHookIn, lateHookOut], [bodyIn, bodyOut]]` to pull a 2–5s punchy late sentence to `0:00` as a cold open before the setup.
2. **Drop Meandering Middles (`dropSpans`):**
   - Cut repetitive loops, dead tangents, and qualifier stalls (`dropSpans: [[t0, t1], ...]`) — merged automatically with ReCut silence trims in `discoveryEngine.ts` while respecting word boundaries (`verify_audit_slots.py verify-speech`).
3. **Text-Overlay Narrative Bridges (`bridgeTitles`):**
   - When joining two related ideas from a take without recording voiceover, attach a crisp 2–6 word `V3_TITLES` bridge (`bridgeTitles: [{ atSpanIndex, text }]`) right at the splice so the transition reads as intentional storytelling rather than a harsh jump cut.

---

## 4. Visual Style Split (`walking_candid` vs. `visual_overlay`)

Declare `yapStyle` on every `rankedYap` so `yapMinerCompiler.ts` matches Oren's format distinction instead of throwing random scenic B-roll over every talking clip:

- **`walking_candid` (Default for moving trail/gym walks or expressive face-to-camera energy):**
  - Feels like a FaceTime call with a friend — natural background motion already holds attention.
  - Keep David on screen with crisp captions + opening hook title; use **sparse** cutaways (`~11s` spacing / hard splice cover only) so overlays never fight the candid energy.
- **`visual_overlay` (Static framing, long explanations, or describing something off-camera):**
  - Oren's *"graphic yap"* rule: give the eye concrete visual proof every `~2.5–4s` (`brollAssetIds` chosen from Stage B to show *the exact thing David is describing* — e.g., the wet sleeping bag, the waterfall rockfall, the steep switchback, the gym lift — never random unrelated scenery).

---

## 5. Optional Written-Vault Cross-Reference

If a trail or gym `small_epiphany` / `strong_take` echoes a deeper thesis David has already explored in `Personal-brand/books/` or `inputs/`, note the connection in `reason`:
- Keep the live clip as a **20–45s Section 2 Yap** if the spoken take already stands on its own.
- Escalate it to a **Section 3 Standalone Feature** (Engines A/B/C) if the raw delivery is too meandering to cut cleanly live and deserves a full scripted VO.
