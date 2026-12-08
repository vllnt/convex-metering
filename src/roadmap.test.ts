/// <reference types="vite/client" />
import { expect, test } from "vitest";

import packageManifest from "../package.json";
import roadmap from "../ROADMAP.md?raw";

import react from "./react/index.tsx?raw";

test("ROADMAP does not list the shipped ./react useUsage hook as planned", () => {
  expect(react).toContain("export function useUsage");
  expect(Object.keys(packageManifest.exports)).toContain("./react");
  expect(roadmap).toMatch(
    /`reactive-usage-surface\.2` — `done` — `useUsage` hook/,
  );
  expect(roadmap).not.toMatch(/Deferred to later phases[^\n]*`useUsage`/);
  expect(roadmap).not.toMatch(/## first-stable-release — `blocked`/);
});
