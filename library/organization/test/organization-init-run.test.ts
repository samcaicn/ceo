/**
 * The CEO initialization run's second chance: creation time dispatches it once (and records
 * the fact), but a dispatch skipped then — the desk unopenable, its model without a key — is
 * offered again on the first human message to that desk. These tests pin the contract:
 * recorded means done; only the CEO's own desk qualifies; a skip is not a record, so the
 * next message may still fire the run.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeOrgHarness, type OrgHarness } from "./org-harness.js";

const P = "p1";
const ORG = "acme";
const CEO = "acme_ceo";

let h: OrgHarness | null = null;

afterEach(async () => {
  await h?.cleanup();
  h = null;
});

async function createOrg(): Promise<void> {
  h = await makeOrgHarness({ nowMs: Date.parse("2026-09-01T01:00:00Z") });
  await h.service.create(P, { orgId: ORG, mission: "Build it", ceoBudget: 25 }, "alice");
}

/** The CEO desk's current Session id, as the ledger records it. */
async function ceoDeskSessionId(harness: OrgHarness): Promise<string> {
  const dir = harness.store.dir(P, ORG);
  const desks = await harness.store.readDesks(dir);
  const desk = desks.parsed.ok ? desks.parsed.value[CEO] : undefined;
  if (desk === undefined) throw new Error("CEO desk missing");
  return desk.sessionId;
}

const startedRuns = (harness: OrgHarness): string[] => harness.started.map((t) => t.text);

describe("ensureCeoInitRun", () => {
  it("records the run at creation and is a no-op afterwards", async () => {
    await createOrg();
    const dir = h!.store.dir(P, ORG);
    expect(await h!.store.readInitState(dir)).not.toBeNull();
    const before = h!.started.length;
    await h!.service.ensureCeoInitRun(await ceoDeskSessionId(h!));
    expect(h!.started.length).toBe(before);
  });

  it("offers a skipped run once to a messaged desk, then records it", async () => {
    await createOrg();
    const dir = h!.store.dir(P, ORG);
    // Simulate creation time's dispatch having been skipped: no record on disk.
    await fs.rm(path.join(dir, "state", "init.json"), { force: true });
    expect(await h!.store.readInitState(dir)).toBeNull();

    const before = h!.started.length;
    await h!.service.ensureCeoInitRun(await ceoDeskSessionId(h!));
    const fired = h!.started.slice(before);
    expect(fired).toHaveLength(1);
    expect(fired[0]!.text).toContain("initialization run");
    expect(await h!.store.readInitState(dir)).not.toBeNull();

    // A second message must not re-offer it.
    await h!.service.ensureCeoInitRun(await ceoDeskSessionId(h!));
    expect(h!.started.length).toBe(before + 1);
  });

  it("a skip leaves no record, so the next message may fire the run", async () => {
    await createOrg();
    const dir = h!.store.dir(P, ORG);
    await fs.rm(path.join(dir, "state", "init.json"), { force: true });
    // The CEO Agent gone: every ensureDesk fails, so the offer is skipped, not recorded.
    h!.agents.delete(CEO);
    const before = h!.started.length;
    await h!.service.ensureCeoInitRun(await ceoDeskSessionId(h!));
    expect(h!.started.length).toBe(before);
    expect(await h!.store.readInitState(dir)).toBeNull();

    // The desk becomes reachable again (the Agent restored, as hiring it anew would): the
    // very same session now fires the run and records it.
    h!.agents.add(CEO);
    await h!.service.ensureCeoInitRun(await ceoDeskSessionId(h!));
    expect(h!.started.length).toBe(before + 1);
    expect(startedRuns(h!)[before]).toContain("initialization run");
    expect(await h!.store.readInitState(dir)).not.toBeNull();
  });

  it("ignores anything but the CEO's own desk", async () => {
    await createOrg();
    const before = h!.started.length;
    // A ticket session of another employee, and a session of no organization at all.
    h!.cache.addTicketSession(P, ORG, "T-1", "session-ticket-1", "acme_hr");
    await h!.service.ensureCeoInitRun("session-ticket-1");
    await h!.service.ensureCeoInitRun("session-unknown");
    expect(h!.started.length).toBe(before);
  });

  it("fires when the platform reports a person's message to the desk (the message itself is the trigger)", async () => {
    await createOrg();
    const dir = h!.store.dir(P, ORG);
    await fs.rm(path.join(dir, "state", "init.json"), { force: true });
    const before = h!.started.length;
    // The server's organization module subscribes like this; the harness binds the same seam.
    const offer = (sessionId: string) =>
      h!.service.ensureCeoInitRun(sessionId).catch((err: unknown) =>
        h!.errors.push({
          source: "organization",
          err,
          code: "org_init_dispatch_failed",
          ctx: { sessionId },
        }),
      );
    h!.humanInputListeners.add(offer);
    // What SessionManager dispatches when a person messages an org-owned Session
    // (library/platform session-manager.ts), in the shape OrgRuns.onHumanInput carries.
    for (const listener of h!.humanInputListeners) listener(await ceoDeskSessionId(h!));
    for (let i = 0; i < 100 && h!.started.length < before + 1; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(h!.started.slice(before)).toHaveLength(1);
    expect(h!.started[before]!.text).toContain("initialization run");
    expect(await h!.store.readInitState(dir)).not.toBeNull();
  });
});
