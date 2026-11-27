import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const EMAIL_TOOL_NAMES: ReadonlySet<string> = new Set(["email_reply"]);

export async function callEmailTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { ok, body } = await context.client.apiResponse("/api/internal/email/reply", { method: "POST", body: JSON.stringify(args) });
  return ok ? { text: String(body.text ?? "Sent.") } : { text: String(body.error ?? "The reply did not go out. Try again shortly."), isError: true };
}

export const EMAIL_TOOL_DEFINITIONS = [
  {
    name: "email_reply",
    description: "Answer an email that reached your own address. It goes only to that email's sender. Never include passwords, keys or your owner's private information.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        message_id: { type: "string", minLength: 1, description: "The Message ID shown with the email." },
        text: { type: "string", minLength: 1, maxLength: 20000, description: "The reply, plain text." },
      },
      required: ["message_id", "text"],
    },
  },
];
