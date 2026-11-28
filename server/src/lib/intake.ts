import { approverId, createIdea, needsApproval } from "./mission-service";
import { prisma } from "@/lib/prisma";

type IntakePayload = Record<string, unknown>;

function textValue(value: unknown, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function allowedPriority(value: unknown) {
  const priority = textValue(value, "medium").toLowerCase();
  return ["high", "medium", "low"].includes(priority) ? priority : "medium";
}

function payloadsFrom(body: IntakePayload, singular: string, plural: string) {
  const entries = [];
  const single = body[singular];
  const many = body[plural];

  if (single && typeof single === "object" && !Array.isArray(single)) {
    entries.push(single as IntakePayload);
  }
  if (Array.isArray(many)) {
    entries.push(...many.filter((item): item is IntakePayload => Boolean(item) && typeof item === "object" && !Array.isArray(item)));
  }

  return entries;
}

export async function createMissionFromPayload(payload: IntakePayload, fallbackAgentId?: string) {
  const title = textValue(payload.title);
  if (!title) return null;

  await approverId(prisma); // warm the owner and harness caches needsApproval() reads
  return prisma.mission.create({
    data: {
      title,
      description: textValue(payload.description),
      priority: allowedPriority(payload.priority),
      status: "pending",
      agentId: textValue(payload.agentId, fallbackAgentId || "") || null,
      createdBy: "intake",
      approval: needsApproval(textValue(payload.agentId, fallbackAgentId || "") || null, "intake") ? "needed" : null,
    },
  });
}

// Ideas are missions with status "idea", unassigned until the owner approves them (MC task 9b986038).
export async function createIdeaFromPayload(payload: IntakePayload, fallbackSource?: string) {
  const title = textValue(payload.title);
  if (!title) return null;

  return createIdea(prisma, {
    title,
    description: textValue(payload.description),
    label: textValue(payload.category) || textValue(payload.label) || null,
    priority: allowedPriority(payload.priority),
    createdBy: textValue(payload.source, fallbackSource || "") || "intake",
  });
}

export async function captureAgentIntake(body: IntakePayload, agentId: string) {
  const missionPayloads = payloadsFrom(body, "mission", "missions");
  const ideaPayloads = [
    ...payloadsFrom(body, "idea", "ideas"),
    ...payloadsFrom(body, "suggestion", "suggestions"),
  ];

  const missions = await Promise.all(missionPayloads.map((payload) => createMissionFromPayload(payload, agentId)));
  const ideas = await Promise.all(ideaPayloads.map((payload) => createIdeaFromPayload(payload, agentId)));

  return {
    missions: missions.filter(Boolean),
    ideas: ideas.filter(Boolean),
  };
}
