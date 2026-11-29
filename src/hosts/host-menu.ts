import type { HostId } from "./specs.js";

// The checkbox menu `init` shows to pick hosts: a pure key -> state step, plus a
// thin raw-mode terminal shell around it.

export interface HarnessChoice { ids: HostId[]; cursor: number; selected: boolean[] }
type ChoiceStep = { state: "editing" | "done"; choice: HarnessChoice } | { state: "aborted" };

export function initialHarnessChoice(ids: readonly HostId[]): HarnessChoice {
  return { ids: [...ids], cursor: 0, selected: ids.map(() => true) };
}

export function applyHarnessChoiceKey(choice: HarnessChoice, key: string): ChoiceStep {
  const edit = (next: Partial<HarnessChoice>): ChoiceStep => ({ state: "editing", choice: { ...choice, ...next } });
  const move = (by: number) => edit({ cursor: (choice.cursor + by + choice.ids.length) % choice.ids.length });
  switch (key) {
    case "\u0003": return { state: "aborted" };
    case "\r": case "\n": return { state: "done", choice };
    case " ": return edit({ selected: choice.selected.map((on, at) => (at === choice.cursor ? !on : on)) });
    case "\u001b[A": case "k": return move(-1);
    case "\u001b[B": case "j": return move(1);
    default: return edit({});
  }
}

export function chosenHarnessIds(choice: HarnessChoice): HostId[] {
  return choice.ids.filter((_, index) => choice.selected[index] === true);
}

function renderHarnessChoice(choice: HarnessChoice): string {
  return ["Select harnesses. Space toggles, Enter confirms. All start selected.", ...choice.ids.map((id, index) =>
    `${index === choice.cursor ? ">" : " "} [${choice.selected[index] === true ? "x" : " "}] ${id}`)].join("\n");
}

/** One key from the front of `pending`: an arrow escape sequence or one character; null while a sequence is incomplete. */
function takeKey(pending: string): string | null {
  if (pending === "" || pending === "\u001b" || pending === "\u001b[") return null;
  return pending.startsWith("\u001b[") ? pending.slice(0, 3) : pending.slice(0, 1);
}

/** The checkbox menu init shows on a terminal; without one every host is chosen. */
export function promptHarnessChoice(ids: readonly HostId[]): Promise<HostId[]> {
  const { stdin: input, stdout: output } = process;
  if (ids.length === 0) return Promise.resolve([]);
  if (!input.isTTY || typeof input.setRawMode !== "function") return Promise.resolve([...ids]);
  return new Promise((resolve, reject) => {
    let choice = initialHarnessChoice(ids);
    let drawn = 0;
    let pending = "";
    const paint = () => {
      const text = renderHarnessChoice(choice);
      if (drawn > 0) output.write(`\x1b[${drawn}A\x1b[J`);
      output.write(`${text}\n`);
      drawn = text.split("\n").length;
    };
    const finish = (settle: () => void) => {
      input.setRawMode(false);
      input.pause();
      input.off("data", onData);
      settle();
    };
    const onData = (chunk: Buffer | string) => {
      pending += chunk.toString();
      for (let key = takeKey(pending); key !== null; key = takeKey(pending)) {
        pending = pending.slice(key.length);
        const step = applyHarnessChoiceKey(choice, key);
        if (step.state === "aborted") return finish(() => reject(new Error("Harness prompt aborted")));
        choice = step.choice;
        if (step.state === "done") return finish(() => resolve(chosenHarnessIds(choice)));
        paint();
      }
    };
    paint();
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}
