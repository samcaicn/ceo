/**
 * The composer's switches: POST /api/sessions/:id/tasks with `promptHooks`.
 *
 * - Each named hook package answers on the user's own words, and its context follows the user's
 *   message, stamped `sender: "harness"`, in the order named.
 * - A message queued behind a running Task waits with its contexts, while its queue line and its
 *   recall stay the user's own; a steered message takes none.
 * - A package the Agent does not have is a 409, and so is a hook that fails (with its reason):
 *   nothing starts or queues. A goal refuses the field.
 *
 * Upstream also runs an end-to-end case against its shipped `plan` plugin; CEOBuddy ships no
 * hook-contributing plugin, so that case has no subject here and was removed with the plugin.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalDecision, assistantText, toolCall, userText } from "@prismshadow/penguin-core";
import type { ApproveFn, AmspRecord } from "@prismshadow/penguin-core";
import { adoptSession, fakeSession, uniqueSessionId } from "./fixtures/session.js";
import { apiClient, createTestApp, provisionUser, waitFor } from "./helpers.js";
import type { TestApp } from "./helpers.js";

const PROJECT = "switcher-default_project";

/** An input as its texts, each harness-injected one prefixed with its sender. */
const texts = (input: AmspRecord[]): string[] =>
  input.map((m) => {
    const p = m.payload as { text?: string; sender?: string };
    return p.sender === undefined ? (p.text ?? "") : `${p.sender}: ${p.text ?? ""}`;
  });

describe("the composer's switches on a Task", () => {
  let t: TestApp;
  let api: ReturnType<typeof apiClient>;
  let SID: string;
  /** Each run's input texts, in start order. */
  let runs: string[][];
  /** Every hook package the Session was asked to run, with the prompt it was given. */
  let asked: Array<[string, string]>;
  let steered: AmspRecord[][];

  beforeAll(async () => {
    t = await createTestApp();
    api = apiClient(t.app, (await provisionUser(t.app, "switcher")).cookie);
  });
  afterAll(async () => {
    await t.cleanup();
  });

  // A Session with two working hook packages (`plan`, `style`), one that fails, and none other;
  // every run parks on one approval, so it stays busy until the test decides.
  beforeEach(() => {
    SID = uniqueSessionId();
    runs = [];
    asked = [];
    steered = [];
    const session = fakeSession(SID, {
      runUserPromptHook: async (name: string, prompt: string) => {
        asked.push([name, prompt]);
        if (name === "failing") throw new Error("the script exited with code 1");
        return name === "plan" || name === "style" ? { context: `${name} on: ${prompt}` } : null;
      },
      steer: (input: AmspRecord[]) => {
        steered.push(input);
        return true;
      },
      async *run(input: AmspRecord[], opts: { approve: ApproveFn; signal: AbortSignal }) {
        runs.push(texts(input));
        const tc = toolCall({ name: "exec_command", arguments: "{}", toolCallId: "tc-sw" });
        yield tc;
        yield approvalDecision(await opts.approve(tc), "tc-sw");
        if (!opts.signal.aborted) yield assistantText("done");
      },
    });
    adoptSession(t.deps, session, { projectId: PROJECT, approvalMode: "always-ask" });
  });

  const post = (text: string, extra: Record<string, unknown> = {}) =>
    api.post(`/api/sessions/${SID}/tasks`, { input: [{ type: "text", text }], ...extra });

  /** Lets the run in flight finish; the next queued message, if any, starts after it. */
  async function allow(): Promise<void> {
    await waitFor(() => t.deps.manager.pendingApprovalCount(SID) === 1);
    t.deps.manager.decideApproval(SID, "tc-sw", "allow");
  }

  it("sends each switch's context behind the user's message, in the order named", async () => {
    const res = await post("Design the preview.", { promptHooks: ["style", "plan"] });
    expect(res.status).toBe(202);
    await waitFor(() => runs.length === 1);
    expect(runs[0]).toEqual([
      "Design the preview.",
      "harness: style on: Design the preview.",
      "harness: plan on: Design the preview.",
    ]);
    await allow();
    await waitFor(() => t.deps.manager.statusOf(SID) === "idle");

    // Turned off, the next message goes out alone.
    await post("Now the tests.");
    await waitFor(() => runs.length === 2);
    expect(runs[1]).toEqual(["Now the tests."]);
    await allow();
  });

  it("keeps a queued message's contexts with it, while its queue line stays the user's own", async () => {
    await post("task 1");
    await waitFor(() => t.deps.manager.pendingApprovalCount(SID) === 1);

    await post("next", { queueIfBusy: true, promptHooks: ["plan"] });
    expect(t.deps.manager.pendingFollowUpsOf(SID)).toMatchObject([{ text: "next" }]);

    await allow();
    await waitFor(() => runs.length === 2);
    expect(runs[1]).toEqual(["next", "harness: plan on: next"]);
    await allow();
  });

  it("gives a steered message no context", async () => {
    await post("task 1");
    await waitFor(() => t.deps.manager.pendingApprovalCount(SID) === 1);

    const res = await post("also this", { steerIfBusy: true, promptHooks: ["plan"] });
    expect(await res.json()).toMatchObject({ steered: true });
    expect(steered.map(texts)).toEqual([["also this"]]);
    expect(asked).toEqual([]);
    await allow();
  });

  it("refuses a switch the Agent does not have, and starts nothing", async () => {
    const res = await post("Design the preview.", { promptHooks: ["plan", "missing"] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "prompt_hook_not_installed",
    );
    expect(runs).toEqual([]);
    expect(t.deps.manager.statusOf(SID)).toBe("idle");
  });

  it("refuses a switch whose hook fails, naming the reason", async () => {
    const res = await post("Design the preview.", { promptHooks: ["failing"] });
    expect(res.status).toBe(409);
    const { error } = (await res.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe("prompt_hook_failed");
    expect(error.message).toContain("the script exited with code 1");
    expect(runs).toEqual([]);
  });

  it("cannot be combined with goal", async () => {
    const res = await post("Ship it.", { goal: { budget: -1 }, promptHooks: ["plan"] });
    expect(res.status).toBe(400);
    expect(asked).toEqual([]);
    expect(runs).toEqual([]);
  });
});
