import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const html = readFileSync(`${root}index.html`, "utf8");
const TITLE_ATTR = /<[a-zA-Z][^<>]*\stitle\s*=/;

test("index.html has no browser tooltips", () => {
  const tags = html.match(/<[a-zA-Z](?:[^<>"]|"[^"]*")*>/g)!;
  assert.deepEqual(tags.filter((tag) => /\stitle(?=[\s=/>])/.test(tag.replace(/"[^"]*"/g, '""'))), []);
  // The <title> of an SVG is a tooltip too
  assert.ok(!html.slice(html.indexOf("<body")).includes("<title"));
});

test("icon buttons in index.html have a name for screen readers", () => {
  const filledByCode = new Set(["btn-hero-play", "btn-hero-shuffle", "chip-ext", "chip-subfolders", "pill-harmonic"]);
  const unnamed = [...html.matchAll(/<button\b((?:[^<>"]|"[^"]*")*)>(.*?)<\/button>/gs)]
    .filter(([, attrs, body]) => !attrs.includes("aria-label=") && !/\w/.test(body.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]*>/g, "")))
    .map(([tag, attrs]) => /id="([^"]*)"/.exec(attrs)?.[1] ?? tag)
    .filter((id) => !filledByCode.has(id));
  assert.deepEqual(unnamed, []);
});

/** Places in `src` that give an element a tooltip. `title` of a track or a playlist is plain data. */
function tooltipsIn(program: ts.Program, isOurs: (file: string) => boolean): string[] {
  const checker = program.getTypeChecker();
  const isElement = (node: ts.Expression) => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    return ["innerHTML", "setAttribute"].every((name) => checker.getPropertyOfType(type, name));
  };
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!isOurs(file.fileName)) continue;
    const visit = (node: ts.Node) => {
      const isTooltip =
        (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
          && ts.isPropertyAccessExpression(node.left) && node.left.name.text === "title" && isElement(node.left.expression))
        || (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(set|toggle)Attribute$/.test(node.expression.name.text)
          && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === "title")
        || ((ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && TITLE_ATTR.test(node.getText(file)));
      if (isTooltip) found.push(`${file.fileName.split("/").pop()}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

test("no code sets a browser tooltip", () => {
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(`${root}tsconfig.json`, ts.sys.readFile).config, ts.sys, root);
  const program = ts.createProgram(config.fileNames, { ...config.options, noEmit: true });
  assert.deepEqual(tooltipsIn(program, (file) => file.includes("/src/") && !file.includes("node_modules")), []);
});

test("the check finds every way to set one", () => {
  const code = [
    'const b = document.createElement("button"); const track = { title: "" };',
    'b.title = "x";',
    'b.textContent = b.title = "x";',
    'document.getElementById("a")!.title = "x";',
    'b.setAttribute("title", "x");',
    'b.innerHTML = `<i title="${track.title}"></i>`;',
    'track.title = "a song";',
  ].join("\n");
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], types: [], noEmit: true };
  const host = ts.createCompilerHost(options);
  const { getSourceFile } = host;
  host.getSourceFile = (name, version) => name === "sample.ts" ? ts.createSourceFile(name, code, version, true) : getSourceFile.call(host, name, version);
  const lines = tooltipsIn(ts.createProgram(["sample.ts"], options, host), (file) => file === "sample.ts");
  assert.deepEqual(lines, [2, 3, 4, 5, 6].map((n) => `sample.ts:${n}`));
});
