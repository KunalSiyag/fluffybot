export const BOT_NOTIFICATIONS_STORAGE_KEY = "dotbox.bot-notifications.v1";

export function notificationKey(botId: string): string {
  return `${BOT_NOTIFICATIONS_STORAGE_KEY}.${botId}`;
}
