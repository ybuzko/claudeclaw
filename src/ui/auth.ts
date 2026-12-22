import { readFile, writeFile, chmod } from "fs/promises";
import { existsSync } from "fs";
import { randomBytes, timingSafeEqual } from "crypto";
import { join } from "path";

const TOKEN_FILE = join(process.cwd(), ".claude", "claudeclaw", "web.token");

export async function getOrCreateWebToken(): Promise<string> {
  if (existsSync(TOKEN_FILE)) {
    return (await readFile(TOKEN_FILE, "utf-8")).trim();
  }
  const token = randomBytes(32).toString("base64url");
  await writeFile(TOKEN_FILE, token + "\n", { mode: 0o600 });
  await chmod(TOKEN_FILE, 0o600); // belt-and-suspenders for systems where mode arg is ignored
  return token;
}

function headerToken(req: Request): string | undefined {
  return (req.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
}

export function checkToken(req: Request, expected: string): boolean {
  return matches(headerToken(req) ?? new URL(req.url).searchParams.get("token") ?? "", expected);
}

/** Like checkToken, but a token in the URL does not count. */
export function checkHeaderToken(req: Request, expected: string): boolean {
  return matches(headerToken(req) ?? "", expected);
}

function matches(provided: string, expected: string): boolean {
  if (!provided) return false;
  // Compare byte lengths (not JS character lengths) so non-ASCII input never causes timingSafeEqual to throw.
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}
