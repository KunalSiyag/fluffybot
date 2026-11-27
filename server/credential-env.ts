// Credential env names and the strippers that keep them out of child processes. Lives apart from
// config.ts so the lists can grow (one name per engine) without that file growing with them.
import { currentEnvName } from "../shared/brand.ts";

/** Workspace credential env names; spawned engine CLIs must never inherit them. */
export const WORKSPACE_CREDENTIAL_ENV = [
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "FLUFFYBOT_GROQ_API_KEY",
  "FLUFFYBOT_GREENFERENCE_API_KEY",
  "FLUFFYBOT_META_API_KEY",
  "FLUFFYBOT_DEEPSEEK_API_KEY",
  "FLUFFYBOT_ANTHROPIC_API_KEY",
  "FLUFFYBOT_ANTHROPIC_API_URL",
  "FLUFFYBOT_HOSTED_MODEL_TOKEN",
  "FLUFFYBOT_HOSTED_MODELS",
  "OPENAI_COMPAT_API_KEY",
  "OPENAI_COMPAT_URL",
  "FLUFFYBOT_OPENAI_API_KEY",
  "FLUFFYBOT_OPENROUTER_API_KEY",
  "BOX_TOKEN",
  "OPENCODE_API_KEY",
  "FLUFFYBOT_TTS_KEY",
  "FLUFFYBOT_FISH_AUDIO_API_KEY",
  "FLUFFYBOT_JEV_API_KEY",
  "FLUFFYBOT_OPENROUTER_DECIDER_KEY",
  "FLUFFYBOT_WORKERS_AI_TOKEN",
  "FLUFFYBOT_OPENAI_IMAGE_KEY",
  "FLUFFYBOT_CUSTOM_IMAGE_KEY",
  "FLUFFYBOT_OPENAI_LIVE_KEY", "FLUFFYBOT_TREG_KEY", "FLUFFYBOT_AGENTMAIL_KEY", "FLUFFYBOT_POSTIZ_API_KEY",
  "COMPOSIO_API_KEY",
  "FLUFFYBOT_COMPOSIO_BROKER_TOKEN",
  "FLUFFYBOT_CLOUD_BOAT_TOKEN",
  "FLUFFYBOT_CLOUD_VOICE_TOKEN",
  "FLUFFYBOT_CLOUD_DECIDER_TOKEN",
  "FLUFFYBOT_CLOUD_AI_TOKEN", "FLUFFYBOT_CLOUD_X_TOKEN", "FLUFFYBOT_CLOUD_CONNECTED_APPS_GRANT",
  // Not credentials, but they point a shell-capable agent at app-owned state.
  "FLUFFYBOT_BROWSER_CONNECTION", "FLUFFYBOT_USER_DATA", "FLUFFYBOT_BOAT_API",
] as const;

/** Operator secrets only this process reads, plus every `FLUFFYBOT_CLOUD_` var (the underscore leaves out FLUFFYBOT_CLOUDFLARED_PATH),
 * each also under any name it had before. */
export const CONTROL_PLANE_ENV = ["FLUFFYBOT_LICENSE_KEY", "FLUFFYBOT_INSTALLATION_CREDENTIAL"] as const;
export const CONTROL_PLANE_ENV_PREFIX = "FLUFFYBOT_CLOUD_";

/** Names compare case-insensitively because Windows environments do. */
export function stripControlPlaneEnv(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) {
    const name = currentEnvName(key.toUpperCase());
    if (name !== undefined && (name.startsWith(CONTROL_PLANE_ENV_PREFIX) || (CONTROL_PLANE_ENV as readonly string[]).includes(name))) delete env[key];
  }
}

export function stripWorkspaceCredentialEnv(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) if ((WORKSPACE_CREDENTIAL_ENV as readonly string[]).includes(currentEnvName(key) ?? key)) delete env[key];
  stripControlPlaneEnv(env);
}

/** Env a provider CLI may read as its billing identity; a foreign key must never move a subscription CLI onto API billing. */
export const PROVIDER_CREDENTIAL_ENV = [
  "CLINE_API_KEY",
  "ANTHROPIC_API_KEY",
  "FACTORY_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "GROQ_API_KEY",
  "GREENFERENCE_API_KEY",
  "META_API_KEY",
  "DEEPSEEK_API_KEY",
  "CURSOR_API_KEY",
  "CURSOR_AUTH_TOKEN",
] as const;

/** Provider keys OpenCode reads from its environment (with ANTHROPIC_API_KEY set it lists Anthropic's models). */
export const OPENCODE_PROVIDER_ENV = [
  "CLINE_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
] as const;
