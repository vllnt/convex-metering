import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

import ts from "typescript";

// Agent-first docs check, run by `pnpm check:docs` (CI Build job, after
// `pnpm build`). Fails when the README loses a required section or its order,
// the install command or first example moves below line 40, a code block has no
// or a non-allowlisted language tag or a `...` gap, a relative link or anchor
// breaks, a public export lacks TSDoc, a README API row or a docs/API.md
// heading, a `throw` in src/ is not documented in "Errors and fixes" (and its
// code in docs/API.md "Error codes"), a README or docs/API.md TypeScript example
// stops type-checking against the built package (dist/), or the shared vllnt blocks
// (README Links and footer, llms.txt Ecosystem) drift. It also fails when a
// shipped or tracked file mentions the retired vllnt domain.

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
/** @param {string} file */
const read = (file) => readFileSync(join(ROOT, file), "utf8");
/** @type {string[]} */
const errors = [];
/** @param {string} message */
const fail = (message) => errors.push(message);

/**
 * @typedef {object} PackageJson
 * @property {string} name
 * @property {unknown} [description]
 * @property {unknown} [keywords]
 * @property {{ url?: unknown }} [repository]
 * @property {Record<string, string>} [dependencies]
 * @property {Record<string, string>} [peerDependencies]
 * @property {Record<string, unknown>} exports
 */
/** @type {PackageJson} */
const package_ = JSON.parse(read("package.json"));
const NAME = package_.name.replace(/^@[^/]+\//, "");
const REPO = String(package_.repository?.url ?? "")
  .replace(/^git\+/, "")
  .replace(/\.git$/, "");
const OSS = "https://oss.vllnt.com";
const DOCS = ["README.md", "docs/API.md", "llms.txt", "CHANGELOG.md"];
const README = read("README.md");
const API = read("docs/API.md");
const LLMS = read("llms.txt");
const readmeLines = README.split("\n");

// ── Markdown helpers ─────────────────────────────────────────────────────────
// Fenced code blocks as Markdown renders them: an opening fence is 3+ backticks
// or tildes indented 0-3 spaces; it closes at a line with the same character,
// at least as long, indented 0-3 spaces; an unclosed fence runs to the end.
// Every check uses these fences, so no fence shape can hide a block or a
// heading. The block checks below then reject every shape except ``` at column 0.
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/**
 * @typedef {object} Block
 * @property {boolean} closed
 * @property {string} code
 * @property {boolean} exact
 * @property {number[]} fenced
 * @property {string | undefined} file
 * @property {string} lang
 * @property {number} line
 * @property {number} last
 * @property {string} [path]
 */

/**
 * The fenced block that opens at `lines[index]`.
 *
 * @param {string[]} lines
 * @param {number} index
 * @param {string | undefined} file
 * @returns {Block}
 */
function blockAt(lines, index, file) {
  const [, indent, marker, info] = /** @type {string[]} */ (
    FENCE.exec(lines[index] ?? "")
  );
  const end = lines.findIndex((l, at) => {
    const close = at > index && FENCE.exec(l);
    return (
      close &&
      close[2][0] === marker[0] &&
      close[2].length >= marker.length &&
      close[3].trim() === ""
    );
  });
  const last = end === -1 ? lines.length : end;
  return {
    closed: end !== -1,
    code: lines.slice(index + 1, last).join("\n"),
    exact:
      indent === "" && marker === "```" && (end === -1 || lines[end] === "```"),
    fenced: lines.slice(index, last + 1).map((_, k) => index + k + 1),
    file,
    lang: info.trim(),
    last,
    line: index + 1,
  };
}

/**
 * @param {string} markdown
 * @param {string} [file]
 * @returns {Block[]}
 */
function codeBlocks(markdown, file) {
  const lines = markdown.split("\n");
  /**
   * @param {number} from
   * @returns {Block[]}
   */
  const scan = (from) => {
    const index = lines.findIndex((l, at) => at >= from && FENCE.test(l));
    if (index === -1) return [];
    const block = blockAt(lines, index, file);
    return [block, ...scan(block.last + 1)];
  };
  return scan(0);
}

/**
 * @param {string} markdown
 * @returns {{ level: number; line: number; text: string }[]}
 */
function headings(markdown) {
  const inFence = new Set(codeBlocks(markdown).flatMap((b) => b.fenced));
  return markdown.split("\n").flatMap((line, index) => {
    const match = !inFence.has(index + 1) && /^(#{1,6}) (.+)$/.exec(line);
    return match
      ? [{ level: match[1].length, line: index + 1, text: match[2].trim() }]
      : [];
  });
}

/** @param {string} text */
const slug = (text) =>
  text
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N} _-]/gu, "")
    .replaceAll(" ", "-");

/** @param {string} file */
function anchors(file) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  return new Set(
    headings(read(file)).map(({ text }) => {
      const base = slug(text);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}-${String(count)}`;
    }),
  );
}

/**
 * @param {string} markdown
 * @param {string} name
 */
function section(markdown, name) {
  const lines = markdown.split("\n");
  const at = headings(markdown).find((h) => h.level === 2 && h.text === name);
  if (!at) return "";
  const next = headings(markdown).find((h) => h.level <= 2 && h.line > at.line);
  return lines.slice(at.line, next ? next.line - 1 : undefined).join("\n");
}

/** @param {string} text */
const tableRows = (text) => text.split("\n").filter((l) => l.startsWith("|"));

/** @param {string} text */
const escapeRe = (text) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// ── README structure ─────────────────────────────────────────────────────────
const SECTIONS = [
  "For coding agents",
  "When to use",
  "Install",
  "Quick start",
  "API",
  "Common tasks",
  "Errors and fixes",
  "Limits and gotchas",
  "Compatibility",
  "Testing",
  "Security",
  "Related packages",
  "Contributing",
  "Links",
  "License",
];
const readmeHeadings = headings(README);

function checkSections() {
  if (readmeLines[0] !== `# ${package_.name}`)
    fail(`README line 1 must be "# ${package_.name}"`);
  const h2 = readmeHeadings.filter((h) => h.level === 2).map((h) => h.text);
  if (JSON.stringify(h2) !== JSON.stringify(SECTIONS))
    fail(
      `README "##" sections must be exactly, in order: ${SECTIONS.join(" > ")}; found ${h2.join(" > ")}`,
    );
  SECTIONS.filter(
    (name) => h2.includes(name) && section(README, name).trim() === "",
  ).forEach((name) => {
    fail(`README "## ${name}" is empty; say in one line why it does not apply`);
  });
  const agentsNote = section(README, "For coding agents").trim().split("\n");
  if (agentsNote.length > 3)
    fail(
      `README "For coding agents" must be 3 lines at most (has ${String(agentsNote.length)})`,
    );
}

function checkWhenToUse() {
  const whenToUse = section(README, "When to use");
  const useBullets = (whenToUse.match(/^- Use it when /gm) ?? []).length;
  const avoidBullets = (whenToUse.match(/^- Do not use it when /gm) ?? [])
    .length;
  if (useBullets < 2 || useBullets > 4)
    fail(
      `README "When to use" needs 2 to 4 "- Use it when" bullets (has ${String(useBullets)})`,
    );
  if (avoidBullets < 1 || avoidBullets > 3)
    fail(
      `README "When to use" needs 1 to 3 "- Do not use it when" bullets (has ${String(avoidBullets)})`,
    );
}

function checkQuickStart() {
  // The package name must end the token (optionally `@<version>`), so
  // `pnpm add @vllnt/convex-metering-foo` does not count.
  const installPattern = new RegExp(
    `^(npm|pnpm|yarn|bun) (install|add) ${escapeRe(package_.name)}(@[\\w.-]+)?$`,
  );
  const installLine = readmeLines.findIndex((l) => installPattern.test(l)) + 1;
  if (installLine === 0 || installLine > 40)
    fail(
      `README install command must be within lines 1-40 (line ${String(installLine || "none")})`,
    );
  const quickStart = readmeHeadings.find((h) => h.text === "Quick start");
  const firstExample = quickStart
    ? codeBlocks(README, "README.md").find((b) => b.line > quickStart.line)
    : undefined;
  if (!firstExample || firstExample.line > 40)
    fail(
      `README first Quick start example must start within lines 1-40 (line ${String(firstExample?.line ?? "none")})`,
    );
  readmeLines.forEach((l, index) => {
    if (
      /img\.shields\.io|badge\.svg/.test(l) &&
      (!quickStart || index + 1 < quickStart.line)
    )
      fail(`README:${String(index + 1)} badges must sit below the Quick start`);
    if (l.includes("![]("))
      fail(`README:${String(index + 1)} image has no alt text`);
  });
}

// ── Identity: description, keywords, shared blocks ───────────────────────────
const description = String(package_.description ?? "");

function checkPackageJson() {
  if (
    description.length === 0 ||
    description.length > 160 ||
    !description.endsWith(".") ||
    description.includes(". ")
  )
    fail(
      "package.json description must be one sentence of at most 160 characters",
    );
  /** @type {unknown[]} */
  const keywords = Array.isArray(package_.keywords) ? package_.keywords : [];
  if (
    !Array.isArray(package_.keywords) ||
    new Set(keywords).size !== keywords.length ||
    keywords.length < 8 ||
    keywords.length > 12
  )
    fail("package.json keywords must be 8 to 12 unique entries");
}

function checkIdentity() {
  if (
    readmeLines[1] !== "" ||
    readmeLines[2] !== description ||
    readmeLines[3] !== ""
  )
    fail(
      "README line 3 (under the title) must be the package.json description",
    );
  const llmsLines = LLMS.split("\n");
  if (
    llmsLines[0] !== `# ${package_.name}` ||
    llmsLines[2] !== `> ${description}`
  )
    fail(
      'llms.txt must start with "# <name>", then "> <package.json description>"',
    );
}

const LINKS = [
  "",
  `- Docs and changelog: [oss.vllnt.com/packages/${NAME}](${OSS}/packages/${NAME}) · [release feed](${OSS}/packages/${NAME}/rss.xml)`,
  `- All @vllnt packages: [oss.vllnt.com](${OSS}) · [search packages and docs on index.vllnt.com](https://index.vllnt.com)`,
  `- Source and issues: [GitHub](${REPO}) · [issues](${REPO}/issues) · [npm](https://www.npmjs.com/package/${package_.name})`,
  "- Questions and updates: [Discord](https://bntvllnt.com/discord) · [X @bntvllnt](https://x.com/bntvllnt)",
  "- Company and author: [vllnt.com](https://vllnt.com) · [bntvllnt.com](https://bntvllnt.com) · [GitHub @bntvllnt](https://github.com/bntvllnt) · [LinkedIn](https://linkedin.com/in/bntvllnt)",
  "- Sponsor: [GitHub Sponsors](https://github.com/sponsors/bntvllnt)",
  "",
].join("\n");
const FOOTER = `---\n\nPart of [vllnt open source](${OSS}) · [Package page](${OSS}/packages/${NAME}) · [vllnt.com](https://vllnt.com) · Built by [bntvllnt](https://bntvllnt.com)\n`;
const ECOSYSTEM = [
  "## Ecosystem",
  "",
  `- [Package page](${OSS}/packages/${NAME})`,
  `- [Release feed](${OSS}/packages/${NAME}/rss.xml)`,
  `- [All @vllnt packages](${OSS}/llms.txt)`,
  "- [Search vllnt packages and docs](https://index.vllnt.com)",
  "- [vllnt](https://vllnt.com/llms.txt)",
  "- [Author](https://bntvllnt.com)",
  "",
].join("\n");

function checkSharedBlocks() {
  if (section(README, "Links") !== LINKS)
    fail('README "## Links" must be exactly the shared vllnt Links list');
  if (!README.endsWith(FOOTER))
    fail(
      'README must end with the vllnt footer ("---" then "Part of [vllnt open source]...")',
    );
  if (!LLMS.endsWith(ECOSYSTEM))
    fail("llms.txt must end with the vllnt Ecosystem block");
  ["\n## When to use\n", "](./docs/API.md)", "](./docs/API.md#error-codes)"]
    .filter((needle) => !LLMS.includes(needle))
    .forEach((needle) => {
      fail(`llms.txt must contain ${JSON.stringify(needle)}`);
    });
}

const tracked = execFileSync("git", ["ls-files"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean);

// Related packages: only @vllnt packages used in code (dependency or import).
/** The @vllnt packages used in code: dependencies first, then imports in src/ and example/. */
function usedPackages() {
  const imported = tracked
    .filter((f) => /^(src|example)\/.*\.[cm]?[jt]sx?$/.test(f))
    .flatMap((file) =>
      [...read(file).matchAll(/\bfrom\s+["'](@vllnt\/[a-z0-9-]+)/g)].map(
        (match) => match[1] ?? "",
      ),
    );
  const used = new Set([
    ...Object.keys({
      ...package_.dependencies,
      ...package_.peerDependencies,
    }).filter((n) => n.startsWith("@vllnt/")),
    ...imported,
  ]);
  used.delete(package_.name);
  return used;
}

function checkRelatedPackages() {
  const used = usedPackages();
  const related = section(README, "Related packages").trim();
  if (used.size === 0 && !/^None\.[^\n]*$/.test(related))
    fail(
      'README "## Related packages" must be one "None. ..." line: no @vllnt package is used in code',
    );
  [...used]
    .filter(
      (name) =>
        !related.includes(`[\`${name}\`](${OSS}/packages/${name.slice(7)})`),
    )
    .forEach((name) => {
      fail(
        `README "## Related packages" must link ${name} to its package page`,
      );
    });
}

// ── Code blocks ──────────────────────────────────────────────────────────────
// The allowed tags. `ts` and `tsx` blocks are type-checked below, so
// any other TypeScript spelling (`typescript`, `mts`, ...) is rejected rather
// than skipped without a word.
const LANGUAGES = new Set(["bash", "ts", "tsx", "json", "text"]);
const allBlocks = DOCS.flatMap((file) => codeBlocks(read(file), file));
const examples = allBlocks.filter(
  (b) =>
    (b.file === "README.md" || b.file === "docs/API.md") &&
    /^tsx?$/.test(b.lang),
);
/** @param {Block} block */
const at = (block) => `${String(block.file)}:${String(block.line)}`;

function checkFences() {
  allBlocks.forEach((block) => {
    if (!block.exact)
      fail(
        `${at(block)} code fence must be \`\`\` at column 0 (open and close)`,
      );
    if (!block.closed) fail(`${at(block)} code block is not closed`);
    if (!block.lang) fail(`${at(block)} code block has no language tag`);
    else if (!LANGUAGES.has(block.lang))
      fail(
        `${at(block)} code block tag "${block.lang}" is not allowed; use one of ${[...LANGUAGES].join(", ")}`,
      );
  });
}

// A TypeScript example tagged anything but `ts`/`tsx` (e.g. `text`) would skip
// the type-check, so a block that looks like TypeScript must carry one of them.
/** @param {string} code */
const looksLikeTypeScript = (code) =>
  /^\/\/ \S+\.(ts|tsx|mts)$/.test(code.split("\n")[0] ?? "") ||
  /^\s*import\b[^\n]*\bfrom\s+["']/m.test(code) ||
  /^\s*export\s+(const|function|default)\b/m.test(code);
/** @param {string} code */
const typeScriptGap = (code) =>
  /\.\.\.(?![\w$({[])/.test(code) || /(\/\/|\/\*).*(\.\.\.|…)/.test(code);

function checkBlockContents() {
  allBlocks
    .filter(
      (block) => !/^tsx?$/.test(block.lang) && looksLikeTypeScript(block.code),
    )
    .forEach((block) => {
      fail(
        `${at(block)} code block looks like TypeScript but is tagged "${block.lang}"; tag it ts or tsx so it is type-checked`,
      );
    });
  // Blocks that are not type-checked examples, in all four docs: a TypeScript
  // block may spread (`...rest`), any other block may not contain "..." at all.
  allBlocks
    .filter((b) => !examples.includes(b))
    .filter((block) =>
      /^tsx?$/.test(block.lang)
        ? typeScriptGap(block.code)
        : /\.\.\.|…/.test(block.code),
    )
    .forEach((block) => {
      fail(`${at(block)} code block has a "..." gap`);
    });
  examples.forEach((block) => {
    if (typeScriptGap(block.code))
      fail(`${at(block)} code block has a "..." gap`);
    block.path = /^\/\/ (\S+\.tsx?)$/m.exec(
      block.code.split("\n")[0] ?? "",
    )?.[1];
    if (!block.path)
      fail(`${at(block)} must start with a "// <path>.ts" comment`);
  });
}

// ── Relative links and anchors ───────────────────────────────────────────────
/**
 * @param {string} file
 * @param {string} target
 */
function checkLink(file, target) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return;
  const [path, hash] = target.split("#");
  const destination = path ? join(dirname(file), path) : file;
  if (!existsSync(join(ROOT, destination)))
    fail(`${file}: link ${target} does not resolve`);
  else if (hash !== undefined && !anchors(destination).has(hash))
    fail(`${file}: link ${target} has no heading #${hash}`);
}

function checkLinks() {
  DOCS.forEach((file) => {
    const markdown = read(file);
    const inFence = new Set(codeBlocks(markdown).flatMap((b) => b.fenced));
    const text = markdown
      .split("\n")
      .filter((_, index) => !inFence.has(index + 1))
      .join("\n");
    [...text.matchAll(/\]\(([^)\s]+)\)/g)].forEach(([, target]) => {
      checkLink(file, target);
    });
  });
}

// ── Exports: TSDoc, README API table, docs/API.md heading ────────────────────
const apiTable = tableRows(section(README, "API"));
const apiAnchors = anchors("docs/API.md");
const ENTRIES = Object.keys(package_.exports).filter(
  (key) => key !== "./package.json" && !key.endsWith(".js"),
);
/** @type {ts.CompilerOptions} */
const COMPILER = {
  // Consumers may compile with this on; every example must still type-check.
  exactOptionalPropertyTypes: true,
  isolatedModules: true,
  jsx: ts.JsxEmit.ReactJSX,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  // NodeNext is the strictest resolution a consumer may use: relative imports in
  // examples need their `.js` suffix, which also resolves under Bundler.
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  noEmit: true,
  skipLibCheck: true,
  strict: true,
  target: ts.ScriptTarget.ES2022,
  types: ["vite/client"],
};

/**
 * Every directory between `file` and ROOT (both excluded).
 *
 * @param {string} file
 * @returns {string[]}
 */
const parentsOf = (file) => {
  const directory = dirname(file);
  return directory.startsWith(ROOT) && directory !== ROOT
    ? [directory, ...parentsOf(directory)]
    : [];
};

/**
 * A compiler host over real files plus `virtual` (absolute path → text).
 *
 * @param {Map<string, string>} virtual
 */
function programOf(virtual) {
  const host = ts.createCompilerHost(COMPILER);
  const { directoryExists, fileExists, getSourceFile, readFile } = host;
  const directories = new Set([...virtual.keys()].flatMap(parentsOf));
  host.fileExists = (f) => virtual.has(f) || fileExists.call(host, f);
  host.readFile = (f) => virtual.get(f) ?? readFile.call(host, f);
  host.directoryExists = (d) =>
    directories.has(d) || Boolean(directoryExists?.call(host, d));
  host.getSourceFile = (f, lang, ...rest) => {
    const text = virtual.get(f);
    return text === undefined
      ? getSourceFile.call(host, f, lang, ...rest)
      : ts.createSourceFile(f, text, lang);
  };
  return ts.createProgram([...virtual.keys()], COMPILER, host);
}

// The probe sits inside the package, so `@vllnt/<name>` resolves through the
// package.json `exports` self-reference: dist/ types (and src/test.ts for ./test).
const VIRTUAL = join(ROOT, ".docs-check");

/**
 * @typedef {object} Probe
 * @property {ts.TypeChecker} checker
 * @property {ts.ImportDeclaration[]} imports
 * @property {Set<string>} methodSlugs
 */

/** @returns {Probe} */
function probeExports() {
  const probeFile = join(VIRTUAL, "probe.ts");
  const probe = programOf(
    new Map([
      [
        probeFile,
        ENTRIES.map(
          (key, index) =>
            `import * as e${String(index)} from "${package_.name}${key.slice(1)}";`,
        ).join("\n"),
      ],
    ]),
  );
  const checker = probe.getTypeChecker();
  const imports = (probe.getSourceFile(probeFile)?.statements ?? []).filter(
    ts.isImportDeclaration,
  );
  return { checker, imports, methodSlugs: methodSlugsOf(checker, imports) };
}

/**
 * @param {ts.TypeChecker} checker
 * @param {ts.Symbol} symbol
 */
const resolveAlias = (checker, symbol) =>
  symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;

/**
 * @param {ts.TypeChecker} checker
 * @param {ts.ImportDeclaration} statement
 * @returns {ts.Symbol[]}
 */
const exportsOf = (checker, statement) => {
  const moduleSymbol = checker.getSymbolAtLocation(statement.moduleSpecifier);
  return moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
};

/**
 * @param {ts.TypeChecker} checker
 * @param {ts.Symbol} symbol
 */
const methodsOf = (checker, symbol) =>
  checker
    .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol))
    .filter((member) => member.flags & ts.SymbolFlags.Method);

// A type export whose name differs from a class method only by case (`Usage`
// vs `usage`) would share its heading slug, so its heading is "`Name` type".
/**
 * @param {ts.TypeChecker} checker
 * @param {ts.ImportDeclaration[]} imports
 */
function methodSlugsOf(checker, imports) {
  return new Set(
    imports
      .flatMap((statement) => exportsOf(checker, statement))
      .map((symbol) => resolveAlias(checker, symbol))
      .filter((symbol) => symbol.flags & ts.SymbolFlags.Class)
      .flatMap((symbol) => methodsOf(checker, symbol))
      .map((member) => slug(member.getName())),
  );
}

/**
 * @param {ts.TypeChecker} checker
 * @param {ts.Symbol} symbol
 */
const hasDocument = (checker, symbol) =>
  ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim()
    .length > 0;
/** @param {string} row */
const rowLinks = (row) =>
  [...row.matchAll(/\]\(docs\/API\.md#([^)]+)\)/g)].map((m) => m[1] ?? "");

/**
 * The README API row that documents export `name` of `entry` (`index` 0 is the main entry).
 *
 * @param {string} name
 * @param {string} entry
 * @param {number} index
 */
const apiRow = (name, entry, index) =>
  apiTable.find((l) =>
    name === "default"
      ? l.includes("`default`") && l.includes(`\`${entry}\``)
      : l.includes(`[\`${name}\`]`) &&
        (index === 0 || l.includes(`\`${entry}\``)),
  );

/**
 * @typedef {object} ExportContext
 * @property {Probe} probe
 * @property {string} entry
 * @property {number} index
 * @property {boolean} generated
 */

/**
 * TSDoc, docs/API.md heading and README API row for one export.
 *
 * @param {ExportContext} context
 * @param {ts.Symbol} exported
 */
function checkExport(context, exported) {
  const { entry, generated, index, probe } = context;
  const name = exported.getName();
  const label =
    name === "default" ? `${entry} default export` : `${name} (${entry})`;
  const symbol = resolveAlias(probe.checker, exported);
  if (!generated && !hasDocument(probe.checker, symbol))
    fail(`TSDoc summary missing: ${label}`);
  const row = apiRow(name, entry, index);
  // One docs/API.md heading per export; the default export is named after
  // its entry subpath (`convex.config` -> `#convexconfig`).
  const base = slug(
    name === "default" ? (entry.split("/").at(-1) ?? "") : name,
  );
  const anchor =
    !(symbol.flags & ts.SymbolFlags.Class) && probe.methodSlugs.has(base)
      ? slug(`${name} type`)
      : base;
  if (!apiAnchors.has(anchor))
    fail(`docs/API.md has no heading for ${label} (expected #${anchor})`);
  if (!row) fail(`README "## API" table has no row for ${label}`);
  else if (!rowLinks(row).includes(anchor))
    fail(`README "## API" row for ${label} must link docs/API.md#${anchor}`);
  if (symbol.flags & ts.SymbolFlags.Class)
    checkClass(probe.checker, name, symbol);
}

/**
 * Constructor and public method TSDoc, headings and README rows of an exported class.
 *
 * @param {ts.TypeChecker} checker
 * @param {string} name
 * @param {ts.Symbol} symbol
 */
function checkClass(checker, name, symbol) {
  const constructor_ = symbol.members?.get(ts.InternalSymbolName.Constructor);
  if (!constructor_ || !hasDocument(checker, constructor_))
    fail(`TSDoc summary missing: ${name} constructor`);
  methodsOf(checker, symbol)
    .filter((member) => {
      const declaration = member.valueDeclaration;
      return !(
        declaration &&
        ts.getCombinedModifierFlags(declaration) &
          ts.ModifierFlags.NonPublicAccessibilityModifier
      );
    })
    .forEach((member) => {
      checkMethod(checker, name, member);
    });
}

/**
 * @param {ts.TypeChecker} checker
 * @param {string} name
 * @param {ts.Symbol} member
 */
function checkMethod(checker, name, member) {
  const method = member.getName();
  if (!hasDocument(checker, member))
    fail(`TSDoc summary missing: ${name}.${method}`);
  if (!apiAnchors.has(slug(method)))
    fail(
      `docs/API.md has no heading for ${name}.${method} (expected #${slug(method)})`,
    );
  const methodRow = apiTable.find((l) => l.includes(`[\`${method}(`));
  if (!methodRow)
    fail(`README "## API" table has no row for ${name}.${method}`);
  else if (!rowLinks(methodRow).includes(slug(method)))
    fail(
      `README "## API" row for ${name}.${method} must link docs/API.md#${slug(method)}`,
    );
}

function checkExports() {
  const probe = probeExports();
  probe.imports.forEach((statement, index) => {
    const entry = `${package_.name}${(ENTRIES[index] ?? "").slice(1)}`;
    const moduleSymbol = probe.checker.getSymbolAtLocation(
      statement.moduleSpecifier,
    );
    if (!moduleSymbol) {
      fail(`cannot resolve ${entry} (is dist/ built?)`);
      return;
    }
    const file = moduleSymbol.valueDeclaration?.getSourceFile().fileName ?? "";
    const context = {
      entry,
      generated: file.includes("/_generated/"),
      index,
      probe,
    };
    probe.checker.getExportsOfModule(moduleSymbol).forEach((exported) => {
      checkExport(context, exported);
    });
  });
  checkApiLinks();
}

function checkApiLinks() {
  apiTable
    .flatMap((row) => rowLinks(row))
    .filter((anchor) => !apiAnchors.has(anchor))
    .forEach((anchor) => {
      fail(`README "## API" links docs/API.md#${anchor}, which does not exist`);
    });
  if (!read("dist/client/index.d.ts").includes(`@see ${OSS}/packages/${NAME}`))
    fail(
      `dist/client/index.d.ts must carry "@see ${OSS}/packages/${NAME}" on the main export`,
    );
}

// ── Errors: every code, reason and literal message thrown in src/ ────────────
const errorCells = tableRows(section(README, "Errors and fixes")).map((l) =>
  l.split(" | ").slice(0, 2).join(" | "),
);
const referenceErrors = section(API, "Error codes");
const sources = tracked.filter(
  (f) =>
    /^src\/.*\.tsx?$/.test(f) &&
    !/\.test\.tsx?$/.test(f) &&
    !f.includes("/_generated/"),
);
// Every `throw` statement in src/ (from the AST, so comments and `@throws` tags
// never count) must be `throw new X(...)` whose code, reason and message the
// README errors table documents. A throw the table cannot document goes in
// ALLOW, keyed by "<file>: <throw text, whitespace collapsed>", with a reason.
// Limit: errors raised without a `throw` statement (for example
// `Promise.reject(new ConvexError(...))`) are not detected; src/ has none today.
/** @type {Map<string, string>} */
const ALLOW = new Map([]);
const documented = errorCells.flatMap((cell) =>
  [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]),
);

/**
 * A string literal as itself; a template literal as a regex with `.+` per `${}`; else undefined.
 *
 * @param {ts.Node | undefined} node
 * @returns {{ re: RegExp; text: string } | undefined}
 */
function literalOf(node) {
  if (node === undefined) return;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return { re: new RegExp(`^${escapeRe(node.text)}$`), text: node.text };
  if (ts.isTemplateExpression(node)) {
    const pattern = node.templateSpans.reduce(
      (out, span) => `${out}.+${escapeRe(span.literal.text)}`,
      escapeRe(node.head.text),
    );
    return { re: new RegExp(`^${pattern}$`), text: node.getText() };
  }
  return;
}

/**
 * @typedef {object} Thrown
 * @property {string} file
 * @property {ts.ThrowStatement} node
 * @property {ts.SourceFile} source
 */

/** @returns {Thrown[]} */
function collectThrows() {
  return sources.flatMap((file) => {
    const source = ts.createSourceFile(
      file,
      read(file),
      ts.ScriptTarget.ES2022,
      true,
    );
    /** @type {Thrown[]} */
    const found = [];
    /** @param {ts.Node} node */
    const visit = (node) => {
      if (ts.isThrowStatement(node)) found.push({ file, node, source });
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

/**
 * @param {{ re: RegExp; text: string } | undefined} message
 * @param {string} missing
 * @returns {string[]}
 */
const messageProblems = (message, missing) => {
  if (!message) return [missing];
  return documented.some((d) => message.re.test(d))
    ? []
    : [`message ${message.text} is not in README "## Errors and fixes"`];
};

/**
 * @param {{ re: RegExp; text: string } | undefined} code
 * @returns {string[]}
 */
const codeProblems = (code) => {
  if (!code) return ["has no literal `code`"];
  return [
    ...(documented.includes(code.text)
      ? []
      : [`code ${code.text} is not in README "## Errors and fixes"`]),
    ...(referenceErrors.includes(`\`${code.text}\``)
      ? []
      : [`code ${code.text} is not in docs/API.md "## Error codes"`]),
  ];
};

/**
 * Problems with a `throw new X({ code, reason?, message })` data argument.
 *
 * @param {ts.ObjectLiteralExpression} argument
 * @param {ts.SourceFile} source
 * @returns {string[]}
 */
function dataProblems(argument, source) {
  const fields = new Map(
    argument.properties
      .filter(ts.isPropertyAssignment)
      .map((p) => [p.name.getText(source), p.initializer]),
  );
  const reasonNode = fields.get("reason");
  const reason = literalOf(reasonNode);
  return [
    ...codeProblems(literalOf(fields.get("code"))),
    ...(reasonNode && !reason ? ["has a non-literal `reason`"] : []),
    ...(reason && !documented.includes(`reason: "${reason.text}"`)
      ? [`reason: "${reason.text}" is not in README "## Errors and fixes"`]
      : []),
    ...messageProblems(
      literalOf(fields.get("message")),
      "has no literal or template `message`",
    ),
  ];
}

/**
 * @param {Thrown} thrown
 * @returns {string[]}
 */
function throwProblems({ node, source }) {
  const { expression } = node;
  const [argument] = ts.isNewExpression(expression)
    ? (expression.arguments ?? [])
    : [];
  if (!argument)
    return ["throws something other than `new X(<message or data>)`"];
  return ts.isObjectLiteralExpression(argument)
    ? dataProblems(argument, source)
    : messageProblems(
        literalOf(argument),
        "has a message that is not a literal or template",
      );
}

/** @returns {number} the number of throw statements found */
function checkThrows() {
  const throws = collectThrows();
  throws.forEach((thrown) => {
    const key = `${thrown.file}: ${thrown.node.getText(thrown.source).replaceAll(/\s+/g, " ")}`;
    if (ALLOW.has(key)) return;
    throwProblems(thrown).forEach((problem) => {
      fail(
        `${key.slice(0, 160)}: ${problem} (document it, or add it to ALLOW with a reason)`,
      );
    });
  });
  if (throws.length === 0) fail("found no throw statements in src/");
  return throws.length;
}

// ── README and docs/API.md examples type-check against dist/ ─────────────────
// Examples are placed at their `// <path>` inside a virtual host app; `convex/_generated`
// is stubbed from the example modules and the mounts in the `convex.config.ts` examples.

/** @typedef {Block & { at: string; path: string }} Placed */

/** @returns {Placed[]} */
function placeExamples() {
  return examples.reduce((/** @type {Placed[]} */ placed, block) => {
    const { path } = block;
    if (!path) return placed;
    const copies = placed.filter((p) => p.path === path).length;
    const at =
      copies === 0 ? path : path.replace(/(\.tsx?)$/, `.${String(copies)}$1`);
    return [...placed, { ...block, at, path }];
  }, []);
}

/**
 * The `convex/_generated` and schema stubs the placed examples import.
 *
 * @param {Placed[]} placed
 * @returns {Record<string, string>}
 */
function stubsFor(placed) {
  const component = /defineComponent\(\s*"([^"]+)"/.exec(
    read("src/component/convex.config.ts"),
  )?.[1];
  const mounts = new Set(
    placed
      .filter((b) => b.path.endsWith("convex.config.ts"))
      .flatMap((b) => [
        ...b.code.matchAll(
          /app\.use\(\s*\w+\s*(?:,\s*\{\s*name:\s*"([^"]+)"\s*\})?\s*\)/g,
        ),
      ])
      .map((m) => m[1] ?? component),
  );
  const modules = [...new Set(placed.map((b) => b.at))].filter(
    (p) =>
      /^convex\/[^/]+\.ts$/.test(p) &&
      !/convex\.config|\.test\.|schema/.test(p),
  );
  return {
    "convex/_generated/api.ts": apiStub(modules, mounts),
    "convex/_generated/server.ts": SERVER_STUB,
    "convex/schema.ts":
      'import { defineSchema } from "convex/server";\nexport default defineSchema({});\n',
  };
}

/** @param {string} p */
const moduleName = (p) => p.slice("convex/".length, -".ts".length);

/**
 * @param {string[]} modules
 * @param {Set<string | undefined>} mounts
 */
const apiStub = (modules, mounts) =>
  [
    `import type { ComponentApi } from "${package_.name}/_generated/component";`,
    'import { anyApi, componentsGeneric, type ApiFromModules, type FilterApi, type FunctionReference } from "convex/server";',
    ...modules.map(
      (p, index) =>
        `import type * as m${String(index)} from "../${moduleName(p)}.js";`,
    ),
    `type FullApi = ApiFromModules<{ ${modules.map((p, index) => `"${moduleName(p)}": typeof m${String(index)};`).join(" ")} }>;`,
    'export const api = anyApi as unknown as FilterApi<FullApi, FunctionReference<"query" | "mutation" | "action", "public">>;',
    'export const internal = anyApi as unknown as FilterApi<FullApi, FunctionReference<"query" | "mutation" | "action", "internal">>;',
    `export const components = componentsGeneric() as unknown as { ${[...mounts].map((m) => `"${String(m)}": ComponentApi;`).join(" ")} };`,
  ].join("\n");

const SERVER_STUB = [
  'import { internalMutationGeneric, internalQueryGeneric, mutationGeneric, queryGeneric, type DataModelFromSchemaDefinition, type MutationBuilder, type QueryBuilder } from "convex/server";',
  'import type schema from "../schema.js";',
  "type DataModel = DataModelFromSchemaDefinition<typeof schema>;",
  'export const mutation = mutationGeneric as MutationBuilder<DataModel, "public">;',
  'export const internalMutation = internalMutationGeneric as MutationBuilder<DataModel, "internal">;',
  'export const query = queryGeneric as QueryBuilder<DataModel, "public">;',
  'export const internalQuery = internalQueryGeneric as QueryBuilder<DataModel, "internal">;',
].join("\n");

/** @returns {number} the number of examples type-checked */
function checkExamples() {
  const placed = placeExamples();
  /** @type {Map<string, string>} */
  const host = new Map(
    placed.map((block) => [join(VIRTUAL, block.at), `${block.code}\n`]),
  );
  Object.entries(stubsFor(placed))
    .filter(([path]) => !host.has(join(VIRTUAL, path)))
    .forEach(([path, code]) => host.set(join(VIRTUAL, path), `${code}\n`));
  ts.getPreEmitDiagnostics(programOf(host)).forEach((diagnostic) => {
    const file = diagnostic.file?.fileName ?? "";
    const block = placed.find((b) => join(VIRTUAL, b.at) === file);
    const line =
      diagnostic.file && diagnostic.start !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line
        : 0;
    const where = block
      ? `${String(block.file)}:${String(block.line + 1 + line)}`
      : relative(ROOT, file) || "tsc";
    fail(
      `${where}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`,
    );
  });
  return placed.length;
}

// ── No retired domain in shipped or tracked files ────────────────────────────
/** @param {string} directory */
const listFiles = (directory) =>
  readdirSync(join(ROOT, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)));

function checkRetiredDomain() {
  const retired = ["vllnt", "ai"].join(".");
  /** @type {[{ files: { path: string }[] }]} */
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  const packed = pack.files.map((f) => f.path);
  [...new Set([...packed, ...tracked, ...listFiles("dist")])]
    .filter(
      (file) =>
        existsSync(join(ROOT, file)) &&
        read(file).toLowerCase().includes(retired),
    )
    .forEach((file) => {
      fail(`${file} mentions ${retired}; use the vllnt.com URL`);
    });
}

function main() {
  if (!existsSync(join(ROOT, "dist/client/index.d.ts"))) {
    console.error("FAIL dist/ is missing: run `pnpm build` before this check");
    return 1;
  }
  checkSections();
  checkWhenToUse();
  checkQuickStart();
  checkPackageJson();
  checkIdentity();
  checkSharedBlocks();
  checkRelatedPackages();
  checkFences();
  checkBlockContents();
  checkLinks();
  checkExports();
  const thrown = checkThrows();
  const typeChecked = checkExamples();
  checkRetiredDomain();
  if (errors.length > 0) {
    errors.forEach((message) => {
      console.error(`FAIL ${message}`);
    });
    return 1;
  }
  console.info(
    `OK    docs: ${String(SECTIONS.length)} README sections in order, ${String(allBlocks.length)} code blocks tagged, ${String(typeChecked)} examples type-check against dist/, ${String(thrown)} throw statements in src/ documented`,
  );
  return 0;
}

process.exitCode = main();
