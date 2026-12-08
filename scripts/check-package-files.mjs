import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import process from "node:process";

/**
 * Fail when the npm tarball is missing a file coding agents read from
 * `node_modules/@vllnt/convex-metering/`, ships a contributor-only file, or when a
 * shipped Markdown file links to a file that is not inside the tarball. `llms.txt`
 * links shipped files as `./path`, never by repository URL. Runs from `pnpm lint`,
 * so CI checks it on every pull request.
 */

const REPO_BLOB = "https://github.com/vllnt/convex-metering/blob/main/";
const DOCS = existsSync("docs")
  ? readdirSync("docs")
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`)
  : [];
const REQUIRED = [
  "package.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "llms.txt",
  ...DOCS,
];
const FORBIDDEN = [
  /^AGENTS\.md$/,
  /^ROADMAP\.md$/,
  /^CONTRIBUTING\.md$/,
  /^example\//,
  /^scripts\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
];

/** @type {unknown} */
const pack = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }),
);
/**
 * The packed file list of `npm pack --json` output, or undefined for any other shape.
 *
 * @param {unknown} output
 * @returns {{ path: string }[] | undefined}
 */
function packedFiles(output) {
  /** @type {unknown[]} */
  const results = Array.isArray(output) ? output : [];
  const [first] = results;
  const files =
    typeof first === "object" && first !== null && "files" in first
      ? first.files
      : undefined;
  return Array.isArray(output) && Array.isArray(files) ? files : undefined;
}
const files = packedFiles(pack);
if (files === undefined) throw new Error("unexpected `npm pack --json` output");
/** @type {Set<string>} */
const packed = new Set(files.map((f) => f.path));

/**
 * Problems with one shipped Markdown link.
 *
 * @param {string} file
 * @param {string} target
 * @returns {string[]}
 */
function linkProblems(file, target) {
  const path = target.split("#")[0] ?? "";
  const absolute =
    target.startsWith(REPO_BLOB) && packed.has(path.slice(REPO_BLOB.length))
      ? [`${file}: link shipped files relatively: ${target}`]
      : [];
  if (/^[a-z]+:/i.test(target) || path === "") return absolute;
  if (file === "llms.txt" && !target.startsWith("./"))
    return [...absolute, `${file}: relative links start with ./: ${target}`];
  return packed.has(posix.join(posix.dirname(file), path))
    ? absolute
    : [
        ...absolute,
        `${file}: link does not resolve inside the tarball: ${target}`,
      ];
}

/** @type {string[]} */
const errors = [
  ...(DOCS.length === 0 ? ["no docs/*.md found"] : []),
  ...REQUIRED.filter((path) => !packed.has(path)).map(
    (path) => `missing from tarball: ${path}`,
  ),
  ...[...packed]
    .filter((path) => FORBIDDEN.some((re) => re.test(path)))
    .map((path) => `must not ship: ${path}`),
  ...["llms.txt", "README.md", "CHANGELOG.md", ...DOCS]
    .filter((f) => packed.has(f))
    .flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/\]\(([^)\s]+)\)/g)].flatMap(
        ([, target = ""]) => linkProblems(file, target),
      ),
    ),
];

if (errors.length > 0) {
  errors.forEach((error) => {
    console.error(`FAIL  ${error}`);
  });
  process.exitCode = 1;
} else {
  console.info(
    `OK    package files: ${String(REQUIRED.length)} required file(s) packed, shipped links resolve`,
  );
}
