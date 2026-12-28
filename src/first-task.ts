/**
 * The one question after an account's first finished task: did that solve it?
 *
 * Asked once, by the install that saw the first task, and never of somebody who
 * already used Clixad before this existed. Skipping is any way of not
 * answering, typing on included, and sends nothing. What goes out is the pick
 * and nothing about the task.
 */
export const FIRST_TASK_REASONS = [
  { value: "wrong", label: "the result was wrong or broken" },
  { value: "misunderstood", label: "it did something else than I asked" },
  { value: "stopped", label: "it stopped or hit a limit" },
  { value: "slow", label: "it took too long" },
  { value: "other", label: "something else" },
] as const;

export type FirstTaskReason = (typeof FIRST_TASK_REASONS)[number]["value"];

/** Whether the turn that just finished is the one to ask about. A greeting is not a task, so a first turn without any work waits for the second. */
export function firstTaskDue(asked: boolean | undefined, turns: number, didWork: boolean): boolean {
  return !asked && (turns === 2 || (turns === 1 && didWork));
}
