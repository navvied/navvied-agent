import { describe, expect, test } from "bun:test";
import { agentFormOf, agentSaveOf, effortChoices, mentionAt, modelChoices, withModel, type AgentInfo } from "../src/index.ts";

const rio: AgentInfo = { id: "1", name: "Rio", soul: "Leads.", role: "Reviewer", picture: "k2-9a", skills: ["release-notes"], team: "web", leader: true, model: "m1", effort: "high", folder: "/w", reply: "forward:Mia", plan: true, on: true, busy: false };
const models = [{ id: "m1", name: "Model one", efforts: ["low" as const, "high" as const] }, { id: "m2", name: "Model two" }];

describe("the agent form", () => {
  test("a saved agent comes back unchanged, and the picture stamp is never sent back", () => {
    expect(agentSaveOf(agentFormOf(rio), rio)).toEqual({ cmd: "agent.save", id: "1", name: "Rio", soul: "Leads.", role: "Reviewer", skills: ["release-notes"], team: "web", leader: true, model: "m1", effort: "high", folder: "/w", reply: "forward:Mia", plan: true });
  });

  test("every field the form shows is set, and an empty one is left out", () => {
    const form = { ...agentFormOf(), name: " Mia ", soul: " Checks pages. ", role: " Tester ", model: "m2", effort: "low" as const, plan: true, reply: "silent", skills: ["check-pages"] };
    expect(agentSaveOf(form)).toEqual({ cmd: "agent.save", name: "Mia", soul: "Checks pages.", role: "Tester", skills: ["check-pages"], model: "m2", effort: "low", reply: "silent", plan: true });
  });

  test("leaving the team drops leading it, and clearing a field removes it", () => {
    expect(agentSaveOf({ ...agentFormOf(rio), team: "", role: "", model: "", effort: "", plan: false, skills: [] }, rio)).toEqual({ cmd: "agent.save", id: "1", name: "Rio", soul: "Leads.", folder: "/w", reply: "forward:Mia" });
  });

  test("the model is Auto or one the agent's computer lists, and a model it no longer lists is kept as it is", () => {
    expect(modelChoices(models, "")).toEqual([["", "Auto"], ["m1", "Model one"], ["m2", "Model two"]]);
    expect(modelChoices(models, "gone")).toEqual([["", "Auto"], ["m1", "Model one"], ["m2", "Model two"], ["gone", "gone"]]);
  });

  test("effort offers only what the chosen model supports, every level under Auto, and keeps a level it no longer lists", () => {
    expect(effortChoices(models, "m1", "")).toEqual(["low", "high"]);
    expect(effortChoices(models, "m2", "")).toEqual([]);
    expect(effortChoices(models, "", "")).toEqual(["minimal", "low", "medium", "high", "xhigh", "max"]);
    expect(effortChoices(models, "m1", "max")).toEqual(["low", "high", "max"]);
  });

  test("choosing a model that cannot take the effort drops it to Auto", () => {
    expect(withModel({ ...agentFormOf(rio) }, models, "m2")).toMatchObject({ model: "m2", effort: "" });
    expect(withModel({ ...agentFormOf(rio), effort: "low" }, models, "m1")).toMatchObject({ model: "m1", effort: "low" });
  });

  test("an @name being typed at the end is found, so a member can be picked for it", () => {
    expect(mentionAt("look @Mi")).toBe("Mi");
    expect(mentionAt("@")).toBe("");
    expect(mentionAt("look @Mia done")).toBeUndefined();
    expect(mentionAt("mail me@x")).toBeUndefined();
  });
});
