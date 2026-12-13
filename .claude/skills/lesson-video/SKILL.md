---
name: lesson-video
description: Make one day of the PROTrader Academy YouTube lesson series (landscape 1920x1080, Joel's AI presenter, live app recording, numbered checks, chapters). Use when asked to make, redo or extend a "Day NN" lesson video, or to repeat the Day 01 format.
---

# Lesson video (PROTrader Academy, Day NN)

The format is in `TEMPLATE.md` (structure learned from a long-form explainer: hook, intro,
numbered checks, rule, close with chapters). This file is the procedure and the settings that
worked for Day 01 and Day 02. Scripts are in `scripts/`, one JSON per day in `lessons/`.

## Hard rules
- **Real numbers only.** Every price on screen comes from a live recording of the app on the
  Deriv feed. Never type, edit or invent a number; graphics carry words and formulas, never prices.
- **No orders.** The recorder answers the app's `/api/**` with 404 and refuses to click Buy, Sell
  or any submit button; it only hovers them. Paper mode only. See `../live-orders/SKILL.md`.
- **Only Joel's likeness and voice**, made from his own photos and his VoiceStudio recording.
  Copy a reference video's structure, never its wording, people, set or brand.
- **Spend nothing without the owner's OK.** Higgsfield takes use the plan's unlimited allowance
  (`use_unlim: true`); anything else needs a quote first. Never buy credits.
- **Disclose the AI presenter**: say so in the description and tell the owner to tick
  "Altered or synthetic content" in YouTube Studio.
- **Show the plan before regenerating** anything the owner already approved.

## 1. Script (about 60 s)
Six takes, each one paragraph of about 3 words a second:
A hook (10 s) · B intro "Hi, it's Joel. This is Day N…" (8 s) · C check 1 (10–12 s) ·
D check 2 (10–12 s) · E the rule (10 s) · F close "Subscribe… Day N+1" (8 s).
Every chapter must be ≥ 10 s for YouTube to show chapters; merge short beats into one chapter.

## 2. Presenter takes (Higgsfield MCP, Seedance 2.5)
- `generate_video` with `model: seedance_2_5`, `mode: omni_reference`, `aspect_ratio: 9:16`,
  `duration` = words / 3 + 1, `use_unlim: true`.
- `medias`: `start_image` = studio still job `bc481bd6-a156-43c1-a49e-bfed43828566`;
  `image_references` = front photo `a212e101-b8dd-45dc-aa81-744853f6f483`;
  `audio_references` = voice sample `929ab100-c5a6-4678-9595-310044b00728`.
  (These ids belong to the owner's Higgsfield account; if they stop resolving, re-upload the
  photo and the VoiceStudio WAV with `media_upload` and remake the still.)
- Prompt: "One continuous medium shot, locked-off camera with a very slow subtle push-in. The man
  at the desk (identity exactly as the start frame and @Image1: glasses, beard, light-blue
  collarless shirt) talks straight to camera like a confident, friendly trading teacher, speaking
  in the same voice, accent and tone as @Audio1 (same speaker; these are new words). He says, in
  English: "<script>" Performance: <one gesture per key phrase>; natural blinks, eyebrow lifts and
  head nods on key words. Background stays as in the start frame with gently flickering lamp light.
  No music, no captions, no on-screen text changes, no cuts."
- One job at a time (the allowance runs one at once, 5–8 min each). Poll with `jobs_wait`, then
  download the result URL with curl. Check one frame of each take for face, hands and sign.

## 3. Screen recording (live prices)
1. `git fetch origin main && git worktree add --detach $SCRATCH/wt origin/main`
2. `python3 scripts/record.py lessons/dayNN.rec.json $SCRATCH/wt $SCRATCH/rec`
   (needs `api.derivws.com` allowed; BTC/USD `cryBTCUSD` trades 24/7, forex reads CONNECTING at
   weekends). `marks.json` gives when each beat happens and every element's box.
3. Look at frames before using them. Known app behaviour: dragging the chart shows "Market Feed
   Reconnecting…" for ~1 s at drag start and end; cut those seconds out.

## 4. Graphics and edit
- `python3 scripts/gfx.py lessons/dayNN.json $SCRATCH/gfx` renders every card (needs fonts-inter
  and ImageMagick). Layout and palette are in `TEMPLATE.md`.
- Write a short per-day cut script using `scripts/edit.py` (`configure`, `segment`, `assemble`);
  `lessons/dayNN.cut.py` is the worked example. Each section: title card (T) → zoomed screen with
  highlight box and step list (S) → presenter with the checklist ticked (L).
- Zoom crop `crop=W:H:X:Y` on the 1920×1080 recording; a highlight box at full-frame (x,y,w,h)
  lands at ((x-X)·1410/W+60, (y-Y)·1410/W+60, w·1410/W, h·1410/W) on the card.
- `fps=30` before `trim`: Playwright webm is variable frame rate.
- Cut each section as soon as its take lands: `python3 lessons/dayNN.cut.py WORKDIR C`
  rebuilds only section C; with no letters and all six takes present it builds and assembles all.
- Keep every file in the session scratchpad: the worker can restart mid-task and in-flight
  commands are lost, but files and Higgsfield jobs survive. Re-run the step, don't resubmit a take.

## 5. Check and deliver
- Transcribe the final audio (Creative Claw `transcribe`, ~2 credits, or free locally with
  sherpa-onnx + Whisper base.en) and compare it to the script **per segment, at its place in the
  timeline**. A line heard seconds early means the audio has drifted from the picture.
- `ffprobe` the final: audio and video durations must match within ~0.2 s. `edit.assemble` pads
  each segment's audio to its video length for this reason; keep that if you change it.
- Measure loudness (target −16 LUFS, peak ≤ −1.5 dBTP) and look at a frame every 2 s.
- Deliver the MP4, `YOUTUBE_DESCRIPTION.txt` (title, chapters from the real segment lengths,
  checklist, "How this was recorded" with the recording date and the AI-presenter disclosure,
  "education, not financial advice") and a note of settings that changed.
