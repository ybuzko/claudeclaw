export function isAllowed<T>(userId: T | undefined, allowedUserIds: T[]): boolean {
  return userId !== undefined && allowedUserIds.length > 0 && allowedUserIds.includes(userId);
}

/**
 * Discord authorization check: the global allowlist grants access everywhere (DMs + all
 * guild channels). A channel-scoped allowlist entry only grants access to guild messages
 * in that specific channel — it never applies to DMs, even for the same user ID.
 */
export function isDiscordAuthorized(
  userId: string | undefined,
  isGuild: boolean,
  channelId: string,
  allowedUserIds: string[],
  channelAllowedUserIds: Record<string, string[]> | undefined,
): boolean {
  if (isAllowed(userId, allowedUserIds)) return true;
  if (isGuild && isAllowed(userId, channelAllowedUserIds?.[channelId] ?? [])) return true;
  return false;
}

/** "owner": allowed everywhere. "member": allowed in this one group. null: a stranger here. */
export type TelegramRole = "owner" | "member" | null;

/**
 * Telegram authorization, for messages, button presses and everything else that comes in.
 * An entry in `chatAllowedUserIds` counts in that group only, never in a private chat,
 * even when the private chat's id is listed.
 */
export function telegramRole(
  userId: number | undefined,
  chat: { id: number; type: string } | undefined,
  config: { allowedUserIds: number[]; chatAllowedUserIds: Record<string, number[]> },
): TelegramRole {
  if (isAllowed(userId, config.allowedUserIds)) return "owner";
  const isGroup = chat?.type === "group" || chat?.type === "supergroup";
  if (isGroup && isAllowed(userId, config.chatAllowedUserIds[String(chat.id)] ?? [])) return "member";
  return null;
}
