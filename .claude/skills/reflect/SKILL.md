---
name: reflect
description: End-of-task reflection that decides whether one evidence-backed lesson goes into .claude/lessons/ and whether CLAUDE.md or a skill needs an edit. Use after finishing a fix, a failed attempt, a review, or any task that surprised you.
---

# Reflect, then record at most one lesson

Adapted from Harness² (google-research/harness2): model weights stay fixed, so the
way to improve is to improve the harness — CLAUDE.md, skills, scripts, lessons —
and only where the evidence says so.

## 1. What each change did

For each approach you tried this task (an edit, a command, a hypothesis), write one
row: what you did, what you observed, and a verdict — `helped`, `hurt`,
`no observed effect`, or `confounded`. Prefer `confounded` whenever several things
changed at once or one run is all you have. An invented cause poisons every later
task.

## 2. At most one lesson

Write an entry only if the rows support it; otherwise write nothing. Format:

    cue:        the shape of situation it applies to (not this task's facts)
    lesson:     the operation to perform, naming the file, skill or check it concerns
    evidence:   the commits, test names or outputs it rests on
    confidence: high | medium | low, and why

Too generic is useless ("be careful"). Too specific never fires again ("line 5557
was wrong"). Aim between.

## 3. Where it goes

- A **verified workspace fact** (a path, a version, how a flow is wired): write the
  fact itself, dated, into the skill or CLAUDE.md line it belongs to.
- A **procedure with a trigger**: a skill. **Repeated mechanical steps**: a script.
- A **lesson**: `.claude/lessons/entries/<yyyy-mm-dd>-<slug>.md`, plus one line in
  `.claude/lessons/INDEX.md` with its cue.
- Only rules that apply to every task go in CLAUDE.md. If you add a line there,
  cut one.

## 4. Keep the library honest

- Before relying on a lesson, re-check it: an old fact is a hypothesis now.
- If a lesson turns out wrong, delete or correct it in the same commit as the fix.
- Never store trade outcomes, prices or the user's private details as lessons.
- No change is a valid outcome: a harness edit the evidence does not support only
  costs context.
