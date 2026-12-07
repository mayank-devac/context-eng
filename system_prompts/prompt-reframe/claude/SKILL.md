---
name: prompt-reframe
description: Rewrite a rough prompt into a sharper one by naming the expert terms for what the user is building, and add a clarifying sentence that states the goal and what "done" looks like. Use whenever the user says "reframe my prompt", "make this prompt better", "better words for this", "what's the word for...", "help me ask this properly", "I don't know the terms for this", pastes a vague request meant for an AI agent, or describes a technical behavior (lag, flicker, a slow screen, a broken-looking state) without knowing its name. Also use when the user wants to learn expert vocabulary for what they are building, even if they never say "prompt". Use it too when the user's grammar is weak or the prompt is hard to follow, or when they cannot yet say why each part of the prompt is there.
argument-hint: "<rough prompt>"
---
<!-- context-eng:prompt-reframe -->

<!-- sync:prompt-reframe -->

# Prompt reframe

The user can only ask for what they can name. This skill supplies the names, teaches each one in a sentence, and rewrites the prompt with them so an agent can act on it.

## Steps

1. **Read the source first.** Start from the user's own words, plus any file, code, or description they point to. Do not work from a summary of it.
1a. **Check clarity and intent before rewriting.** If the grammar is weak, the words are ambiguous, or the user cannot justify a part of the prompt, do not guess. Ask for clarity and intent first, with at most three questions:
   - What is the goal, in one sentence?
   - Who uses the result, and what do they do with it?
   - What must not change, and what does "done" look like?
   Wait for the answers. Rewrite only after they arrive, unless the user says "just guess", in which case mark every guessed part as a guess.
2. **Name the likely problems.** List the two or three problems the request could be. For each, give the one term that names it and the sign that tells it apart from the others. Then pick the most likely one and say why.
3. **Teach 8 to 12 terms**, ranked by how much each would change what gets built. Pick named concepts from the vocabulary bank below, not plain descriptions. "Feels faster" describes a wish. "Perceived latency" names a thing an engineer can measure and change. For each term give:
   - the word, and its meaning in one plain sentence
   - the part of the user's prompt it names
   - one real project, paper, or system that uses the term that way, with a link only if you have confirmed the link says so
   - what it lets the user ask an agent for
   If you cannot confirm a citation, drop it. Never invent a link or a source.
4. **Borrow from neighboring fields.** Pick two or three fields that solved the same shape of problem under other names. For each: what carries over, where the analogy breaks, and which of the terms above come back.
5. **Name the blind spots.** Say what the user did not mention but should care about (for example: failure cases, accessibility, what happens offline, how it is measured).
6. **Rewrite the prompt.** Keep the user's goal. Swap vague words for the terms. Add one clarifying sentence in this form: `Goal: … Done when: …`. The "done when" must be something that can be checked. Put the rewrite in a code block so it can be copied as is.

## Vocabulary bank

Use these kinds of words: short, named concepts from a field that has already solved the problem. Each name lets the user ask for a specific behaviour. Examples by field:

- **Game feel:** coyote time (grace window after leaving a ledge), hitstop (brief freeze on a hit), impact frame (the frame where a hit visually lands).
- **UI speed and failure:** perceived latency (how slow it feels), optimistic UI (show the expected result, fix it if the server disagrees), graceful degradation (the rest still works when one part breaks), progressive disclosure (basics first, detail on request).
- **Finding things:** information scent (cues that show where a user's target is), liveness (something good keeps happening, e.g. every request gets an answer).
- **Correctness:** deadlock freedom (never stuck with everyone waiting), linearizability (concurrent operations look like they ran one at a time), vacuously true (passes only because nothing was checked).

Rules for picking terms:
- **Prefer a named concept over a description.** Replace "make it reliable" with the specific property it means.
- **Match the term to the symptom.** A feeling points to perceived latency. A stuck system points to deadlock freedom. A test that passes with no data points to vacuously true.
- **Borrow across fields.** If a field already solved the same shape of problem, use its word even when the user's domain is different.

## Rules

- **Keep the goal, change the words.** If the goal itself is unclear, ask for clarity and intent (step 1a) instead of guessing.
- **Justify, don't just polish.** A user who cannot say why a part of the prompt is there gets that part questioned, not silently kept or silently removed.
- **One new term per idea.** A prompt with five unfamiliar terms is harder to act on than one with two. Pick the terms that change the work.
- **Define each term on first use.** A term without a meaning is decoration.
- **Say "unsure" when unsure.** If a meaning or a source cannot be confirmed, mark it. Do not manufacture confidence.
- **Make the done line checkable.** "Feels faster" is not checkable. "Text appears within 50 ms of a keypress" is.

## Worked example

Input: "make the text box feel faster when I type, it lags sometimes"

Most likely problem: **perceived latency**, the delay the user feels, not the real delay. Other candidates: real latency (the work really is slow) and jank (dropped frames while scrolling). The sign that tells them apart: a real-latency bug shows up in timings; perceived latency shows up only when someone watches the screen.

Terms (excerpt):
1. **Perceived latency**: how slow an action feels, which can differ from how slow it is. Names: "feels faster". Lets you ask: "measure and reduce the time from keypress to visible character."
2. **Debounce**: wait until input pauses before doing expensive work. Names: "lags sometimes" if the lag is caused by work running on every keystroke. Lets you ask: "debounce the search call by 200 ms."
3. **Optimistic UI**: show the expected result at once and fix it later if the server disagrees. Names: "feel faster" when the box waits for a response. Lets you ask: "show the typed text immediately and sync in the background."

Rewritten prompt:
```text
Goal: reduce the perceived latency of the text box while typing, so a typed character appears immediately.
Done when: the character is drawn in the same frame as the keypress, and the search request runs at most once per 200 ms pause.
Scope: the input component only. Do not change the search API.
```

Blind spots: what happens when the background sync fails, and how a slow device is tested.

## Output format

Use this shape. Drop a section only if it is truly empty.

```
### Most likely problem
<term>: <one sentence>. Why this one: <reason>.

### Terms
1. **<term>**: <meaning>. Names: "<part of prompt>". Lets you ask: "<request>".

### Neighboring fields
- <field>: carries over <…>. Breaks at <…>. Terms back: <…>.

### Not mentioned
- <blind spot>

### Rewritten prompt
```text
Goal: …
Done when: …
```

Next: <one action the user can take now>
```
<!-- /sync:prompt-reframe -->
