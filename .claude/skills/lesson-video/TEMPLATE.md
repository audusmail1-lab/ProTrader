# PROTrader lesson video template

Extracted from the structure of one reference video (16:55, landscape, 1015 s). I studied the full
video: 127 frames sampled every 8 s, 2 s samples around every section change, and 87 hard cuts
detected automatically. I did not transcribe the speech, so the wording and voice pacing are not
covered here. The template covers structure only. It uses no content, look, wording or person
from the reference. Colours and type come from PROTrader's own app.

## 1. Running order (what he does, measured)

| Block | Reference timing | Share | What happens |
|---|---|---|---|
| Cold open | 0:00–0:30 | 3 % | Presenter inside a framed screen, then quick proof clips and quotes, then the promise. |
| Preview of the first result | 0:30–1:10 | 4 % | "First test" card, then 3 fast result cards (title, small list, picture). |
| Proof of honesty | 1:20 | — | One card: "Every prompt, word for word, link in description". |
| Context | 1:28–3:20 | 11 % | Presenter on camera, plus timeline and price graphics that explain why it matters now. |
| The scorecard | 3:25 | — | A grid of 8 numbered claims, each with an empty checkbox, next to the presenter in a framed card. |
| Numbered sections | 3:30–14:40 | 66 % | 9 sections. Each one opens with a title card and closes by ticking a box on the scorecard. |
| Verdict | 14:42–15:30 | 5 % | Scorecard filled in, a "Not sponsored" tag, a comparison table, a big number, then the 3 best results side by side. |
| Recap and close | 16:00–16:55 | 5 % | Numbered chapter list next to the presenter, a "How I ran these" method card, a subscribe tag, a next-video card, then an end screen. |

## 2. Every numbered section uses the same five beats

1. **Title card.** A large two-line title on the dark background: the first word grey, the key
   words white. Under it, progress dots and "N of 9", with a small card on the right naming which
   scorecard claim the section tests.
2. **Presenter.** 5–15 s on camera, saying what is being tried and why.
3. **Step tracker and evidence.** On the left, a list of 3–6 pill steps that light up one at a time.
   On the right, a screen recording or result in a rounded card. The text in the recording carries
   a blue highlight on the exact phrase being spoken.
4. **Result.** Before and after, or side by side, each labelled.
5. **Scorecard tick.** Back to the presenter in a framed card beside the scorecard, and the box for
   that claim ticks.

## 3. Layout rules

- **Canvas:** 16:9. Dark navy background with a soft light-blue glow at the top. Nothing sits edge
  to edge except the full-frame shots of the presenter.
- **Presenter, two positions only:**
  - (a) full frame at the desk, for opinion and transitions;
  - (b) a rounded framed card, roughly portrait 4:5, on the right third with a 2 px blue outline,
    always beside the scorecard or chapter list.
- **Screen recordings:**
  - always inside a rounded dark card, about 75–90 % of the width, never full bleed;
  - zoom in on the part being talked about;
  - mark the key phrase with a blue highlight box;
  - scroll slowly down documents.
- **Text:**
  - no word-for-word captions over the speaker; on-screen text is short titles and labels only
    (2–5 words);
  - one clean sans-serif typeface, with weight and grey vs white showing what matters.
- **Badges:** small pills for status ("Low confidence", "Not sponsored", "1 of 9").
- **Data:** one fact per card, for example one big number, two bars, or a timeline.

## 4. Pacing (measured)

- A hard cut every 11.7 s on average (87 cuts in 1015 s). Inside a shot, something animates every
  2–4 s: a step lights up, a box ticks, a highlight moves, or the picture zooms.
- Full-frame presenter shots are about 1 in 5 of the samples. All the rest is cards and screen
  recordings, sometimes with the presenter in his framed card.
- Transitions are straight cuts. Cards slide or fade in over about 0.3 s. There are no flashy
  wipes.

## 5. Titles, chapters and description

- Short noun-phrase section titles that work on their own ("The bad idea", "The trap").
- The same numbered list appears three times: the scorecard at the start, a title card per
  section, and the chapter list at the end. That repetition is what makes it feel organised.
- Description: the promise in one line, chapters with timestamps (the first at 0:00, each at
  least 10 s long, at least 3 chapters), then a method note and a "not sponsored" note.

## 6. Applying it to a PROTrader lesson

| Block | PROTrader version |
|---|---|
| Cold open | Joel in the studio asks the lesson question. Ends on the promise. |
| Scorecard | A "Before every trade" checklist with numbered boxes, one per check in the lesson. |
| Sections | `N of M` title card → Joel → step tracker plus the real app recording, zoomed and highlighted → result → tick. |
| Verdict | Checklist all ticked, then the one rule to remember, in big type. |
| Close | Chapter list beside Joel, a "How this was recorded" note (data source, paper account), and the next lesson. |

Palette from `protrader_mobile.html`:
- Background: `#070B14` and `#0D1320`
- Cards: `#131B2B`, with `#28344A` borders
- Accent blue: `#4F8CFF`; green tick: `#2FBF9B`
- Text: `#EEF2F7`, with grey `#7D8CA3`
- Typeface: Inter

## 7. Rules for numbers on screen

- Only show prices, spreads and balances exactly as they appear in the frame of the recording
  they come from. Never type or invent one.
- Every recording states its data source on screen: "Live Deriv feed, recorded <date time>", or
  "Recorded replay data".
- No real orders. Paper account only. Buy and Sell are hovered, never clicked.
