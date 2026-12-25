import { test, expect } from "bun:test";
import { isAllowed, isDiscordAuthorized } from "../src/allowlist";
import { parseSettings } from "../src/config";

test("empty allowlist denies everything", () => {
  expect(isAllowed(123, [])).toBe(false);
});
test("missing userId denied", () => {
  expect(isAllowed(undefined, [123])).toBe(false);
});
test("allowlisted user permitted", () => {
  expect(isAllowed(123, [123, 456])).toBe(true);
});

// --- isDiscordAuthorized ---

test("global allowlist grants access in DMs", () => {
  expect(isDiscordAuthorized("u1", false, "chan1", ["u1"], undefined)).toBe(true);
});
test("global allowlist grants access in any guild channel", () => {
  expect(isDiscordAuthorized("u1", true, "chan1", ["u1"], { chan2: ["u1"] })).toBe(true);
});
test("channel-scoped user is authorized in their listed channel", () => {
  expect(isDiscordAuthorized("u2", true, "chan1", [], { chan1: ["u2"] })).toBe(true);
});
test("channel-scoped user is NOT authorized in a different channel", () => {
  expect(isDiscordAuthorized("u2", true, "chan2", [], { chan1: ["u2"] })).toBe(false);
});
test("channel-scoped user is NOT authorized via DM even for their allowed channel's ID", () => {
  expect(isDiscordAuthorized("u2", false, "chan1", [], { chan1: ["u2"] })).toBe(false);
});
test("unlisted user is denied everywhere", () => {
  expect(isDiscordAuthorized("u3", true, "chan1", ["u1"], { chan1: ["u2"] })).toBe(false);
  expect(isDiscordAuthorized("u3", false, "chan1", ["u1"], { chan1: ["u2"] })).toBe(false);
});
test("missing channelAllowedUserIds config does not throw", () => {
  expect(isDiscordAuthorized("u1", true, "chan1", [], undefined)).toBe(false);
});

// --- telegram.chatAllowedUserIds ---

test("chatAllowedUserIds: empty by default, malformed entries grant nothing", () => {
  const parse = (chatAllowedUserIds?: unknown) => parseSettings({ telegram: { chatAllowedUserIds } }).telegram.chatAllowedUserIds;
  expect(parse()).toEqual({});
  for (const bad of [null, 5, "x", [[1]], true]) expect(parse(bad)).toEqual({});
  expect(parse({ "-100": [5, 6], "-200": 5, "-300": "5", "-400": { 0: 5 }, "-500": null, group: [5], "": [5] })).toEqual({ "-100": [5, 6] });
  expect(parse({ "-100": ["5", 5.5, -5, 0, null, [5], true, 2 ** 60, 7] })).toEqual({ "-100": [7] });
});
