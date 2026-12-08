import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Kept for existing automation; llms.txt is curated, not generated from source.
const index = readFileSync("llms.txt", "utf8");
assert.ok(index.startsWith("# @vllnt/convex-metering\n"));
assert.ok(index.includes("[README](./README.md)"));
assert.ok(index.includes("[API Reference](./docs/API.md)"));
assert.ok(index.includes("`node_modules/@vllnt/convex-metering/docs/`"));
assert.ok(
  index.includes("[All @vllnt packages](https://oss.vllnt.com/llms.txt)"),
);
