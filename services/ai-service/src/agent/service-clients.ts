import { agentLimits } from "./agent.config";
import { AgentToolError, type AgentContext } from "./tools/types";

/**
 * HTTP calls the agent's tools make to the other services (Phase 5).
 *
 * User-scoped calls forward the caller's OWN Authorization header, so
 * task-, document- and workspace-service apply their usual membership and
 * visibility rules: the agent can never see more than the user. Only the
 * document text route (not exposed to users at all) uses the internal
 * service token, after ai-service has checked the user's membership.
 *
 * Errors become AgentToolError with fixed text; response bodies, URLs and
 * tokens are never put into messages the LLM or the log sees.
 */

const trimUrl = (url: string) => url.replace(/\/+$/, "");
const urls = {
  workspace: () => trimUrl(process.env.WORKSPACE_SERVICE_URL || "http://127.0.0.1:5002"),
  document: () => trimUrl(process.env.DOCUMENT_SERVICE_URL || "http://localhost:5003"),
  task: () => trimUrl(process.env.TASK_SERVICE_URL || "http://127.0.0.1:5004"),
  chat: () => trimUrl(process.env.CHAT_SERVICE_URL || "http://127.0.0.1:5007"),
};

export type ServiceName = keyof typeof urls;

const statusError = (service: ServiceName, status: number): AgentToolError => {
  if (service === "chat" && status === 404) {
    return new AgentToolError("That channel no longer exists, or the user is no longer in it.");
  }
  if (service === "chat" && status === 409) return new AgentToolError("That channel is archived; nothing can be posted there.");
  if (status === 401) return new AgentToolError("The user's session is no longer valid.");
  if (status === 403) return new AgentToolError("Access denied for this workspace or item.");
  if (status === 404 || status === 410) return new AgentToolError("Not found (it may have been deleted).");
  if (status === 400 || status === 413) return new AgentToolError("The request was rejected as invalid.");
  if (status === 409) return new AgentToolError("This change conflicts with an earlier one.");
  if (status === 429) return new AgentToolError("Too many requests right now; please try again later.");
  return new AgentToolError(`The ${service} service is unavailable right now.`);
};

const request = async (
  service: ServiceName,
  path: string,
  headers: Record<string, string>,
  ctx: Pick<AgentContext, "signal">,
  payload?: unknown
): Promise<any> => {
  let response: Response;
  try {
    response = await fetch(`${urls[service]()}${path}`, {
      method: payload === undefined ? "GET" : "POST",
      headers: payload === undefined ? headers : { ...headers, "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(agentLimits.toolTimeoutMs())]),
    });
  } catch (error) {
    if (ctx.signal.aborted) throw error; // the run itself was stopped
    throw new AgentToolError(`The ${service} service is unavailable right now.`);
  }
  if (!response.ok) throw statusError(service, response.status);
  const body = await response.json().catch(() => null);
  if (body?.success !== true) throw new AgentToolError(`The ${service} service returned an unexpected reply.`);
  return body;
};

/** GET a public route of `service` as the user (their own token). */
export const getAsUser = (service: ServiceName, path: string, ctx: AgentContext) =>
  request(service, path, { Authorization: ctx.authHeader }, ctx);

/**
 * POST to a public route of `service` as the user (their own token). Used
 * only by the approval step (agent-approval.service.ts), never in the loop.
 */
export const postAsUser = (service: ServiceName, path: string, body: unknown, ctx: AgentContext) =>
  request(service, path, { Authorization: ctx.authHeader }, ctx, body);

export interface DocumentText {
  documentId: string;
  title: string;
  fileType: string;
  embeddingStatus: string;
  totalChars: number;
  truncated: boolean;
  text: string;
}

/**
 * The extracted text of one document of `ctx.workspaceId` (internal route;
 * the caller's membership was checked when the run started).
 */
export const getDocumentText = async (documentId: string, maxChars: number, ctx: AgentContext): Promise<DocumentText> => {
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!token) throw new AgentToolError("Document reading is not configured on the server.");
  const query = new URLSearchParams({ workspaceId: ctx.workspaceId, maxChars: String(maxChars) });
  const body = await request(
    "document",
    `/internal/documents/${encodeURIComponent(documentId)}/text?${query}`,
    { "X-Internal-Token": token },
    ctx
  );
  const data = body?.data;
  if (!data || typeof data.text !== "string" || typeof data.documentId !== "string") {
    throw new AgentToolError("The document service returned an unexpected reply.");
  }
  return data as DocumentText;
};
