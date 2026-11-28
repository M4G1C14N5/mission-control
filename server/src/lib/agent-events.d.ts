export interface EventsQuery {
  since: number | null;
  agents: string[] | null;
  exclude: string[];
  perAgent: number;
  limit: number;
}

export interface WireAgentEvent {
  id: string;
  agentId: string;
  ts: string;
  runtime: string;
  kind: string;
  severity: string;
  detail: string | null;
  tool: string | null;
  model: string | null;
}

export function parseEventsQuery(params: URLSearchParams | Record<string, string | undefined>): EventsQuery | { error: string };
export function toWire(e: {
  id: string; agentId: string; ts: Date | string; runtime: string; kind: string; severity: string;
  detail?: string | null; tool?: string | null; model?: string | null;
}): WireAgentEvent;
export function sortEvents(events: WireAgentEvent[]): WireAgentEvent[];
export const DEFAULT_EXCLUDE: string[];
export const PER_AGENT_MAX: number;
export const LIMIT_MAX: number;
