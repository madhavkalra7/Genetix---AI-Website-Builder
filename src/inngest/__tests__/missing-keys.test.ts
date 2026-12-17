import { afterEach, expect, it, vi } from "vitest";
import { Sandbox } from "@e2b/code-interpreter";
import { inngest } from "../client";
import "../functions";

vi.mock("server-only", () => ({}));
vi.mock("../client", () => ({ inngest: { createFunction: vi.fn() } }));
vi.mock("@e2b/code-interpreter", () => ({ Sandbox: { create: vi.fn() } }));
const { commit, pending } = vi.hoisted(() => ({ commit: vi.fn(), pending: vi.fn() }));
vi.mock("@/lib/credits", () => ({ BUILD_COST: { web: 1, app: 5 }, commitBuildReply: commit, isBuildRequestPending: pending }));

const handle = vi.mocked(inngest.createFunction).mock.calls[0][2];
const step = { run: (_name: string, work: () => unknown) => work() };

afterEach(() => {
  vi.unstubAllEnvs();
  commit.mockReset();
  pending.mockReset();
});

it.each([
  { isApp: false, openai: "configured", e2b: "", keys: ["E2B_API_KEY"] },
  { isApp: true, openai: " ", e2b: "configured", keys: ["OPENAI_API_KEY"] },
  { isApp: false, openai: "", e2b: "", keys: ["OPENAI_API_KEY", "E2B_API_KEY"] },
])("writes an actionable chat error for $keys before allocating a sandbox", async ({ isApp, openai, e2b, keys }) => {
  vi.stubEnv("OPENAI_API_KEY", openai);
  vi.stubEnv("E2B_API_KEY", e2b);
  const tx = { message: { create: vi.fn() }, appMessage: { create: vi.fn() } };
  const data = { isApp, projectId: "project", messageId: "request" };
  pending.mockResolvedValue(true);
  commit.mockImplementation(({ write }) => write(tx, new Date()));
  // Older in-flight runs can already have a memoized true result for "check-request".
  const replayStep = { run: (name: string, work: () => unknown) => name === "check-request" ? true : work() };
  await handle({ event: { data }, step: isApp ? replayStep : step } as Parameters<typeof handle>[0]);

  expect(commit).toHaveBeenCalledWith(expect.objectContaining({ ...data, creditCost: 0, outcome: "failed" }));
  const target = isApp ? tx.appMessage : tx.message;
  const { data: reply } = target.create.mock.calls[0][0];
  expect(reply).toMatchObject({ role: "ASSISTANT", type: "ERROR", [isApp ? "appProjectId" : "projectId"]: "project" });
  for (const key of keys) expect(reply.content).toContain(key);
  expect(reply.content).toContain(".env.example");
  expect(reply.content).not.toContain("configured");
  expect(Sandbox.create).not.toHaveBeenCalled();
});

it("does not answer a request that has already stopped", async () => {
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("E2B_API_KEY", "");
  pending.mockResolvedValue(false);
  await handle({ event: { data: { projectId: "project" } }, step } as Parameters<typeof handle>[0]);
  expect(commit).not.toHaveBeenCalled();
  expect(Sandbox.create).not.toHaveBeenCalled();
});

it("resumes a build whose sandbox was already created", async () => {
  vi.stubEnv("E2B_API_KEY", "");
  const nextStep = new Error("reached project data");
  const replayStep = { run: (name: string) => {
    if (name === "check-request") return true;
    if (name === "get-sandbox-id") return "existing-sandbox";
    expect(name).toBe("get-project-data");
    throw nextStep;
  } };
  await expect(handle({ event: { data: { projectId: "project" } }, step: replayStep } as Parameters<typeof handle>[0])).rejects.toBe(nextStep);
  expect(commit).not.toHaveBeenCalled();
  expect(Sandbox.create).not.toHaveBeenCalled();
});
