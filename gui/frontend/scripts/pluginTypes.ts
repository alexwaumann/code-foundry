/** Ship declarations from the same React components and hooks as the runtime.
 * Only the scaffold gets these files. They never enter the public ui/ tree. */
import { writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import pkg from "../package.json";

const out = resolve("../../internal/pagelib/dist");
const entries = ["view", "ui", "icons"];
const program = ts.createProgram(entries.map((name) => `src/pagelib/${name}.ts`), {
  rootDir: resolve("src"),
  outDir: out,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  paths: { "@/*": [resolve("src/*")] },
  strict: true, skipLibCheck: true, types: [], noUncheckedSideEffectImports: false,
  // What only the app's own tests set on a component is marked @internal, and is not public.
  stripInternal: true,
  declaration: true, emitDeclarationOnly: true, jsx: ts.JsxEmit.ReactJSX,
});

/** What one emitted file declares. Its names stand in one scope with those of the entry that leads to it. */
interface Emitted {
  /** Each declaration without `export` and `declare`, by the names it gives. */
  declarations: { names: string[]; lead: string; text: string }[];
  /** The names that it exports itself. */
  exported: Set<string>;
  /** What it exports of another file: every name, or some. */
  passed: { from: string; names: string[] | null }[];
  /** The other files it leads to. */
  uses: Set<string>;
  /** Imports and exports of packages, as they are: the name here, and the statement. */
  imports: Map<string, string>;
  packages: string[];
}

const texts = new Map<string, string>();
const result = program.emit(undefined, (path, contents) => { texts.set(relative(out, path).replace(/\.d\.ts$/, ""), contents); });

/** An own file by the name it is imported by; undefined for a package. */
function own(from: string, specifier: string) {
  if (specifier.startsWith("@/")) return specifier.slice(2);
  return specifier.startsWith(".") ? join(dirname(from), specifier) : undefined;
}

function emitted(name: string, contents: string): Emitted {
  const source = ts.createSourceFile(name + ".d.ts", contents, ts.ScriptTarget.ES2022, true);
  const file: Emitted = { declarations: [], exported: new Set(), passed: [], uses: new Set(), imports: new Map(), packages: [] };
  const plain = (el: ts.ImportSpecifier | ts.ExportSpecifier) => {
    if (el.propertyName) throw new Error(`${name}: ${el.getText()} renames, which one scope for all files does not have`);
    return el.name.text;
  };
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      const specifier = (node.moduleSpecifier as ts.StringLiteral).text;
      const from = own(name, specifier);
      if (!node.importClause) continue; // a stylesheet
      const bindings = node.importClause.namedBindings;
      if (!bindings) throw new Error(`${name}: ${node.getText()} is an import that is not known here`);
      if (from) {
        if (ts.isNamespaceImport(bindings)) throw new Error(`${name}: ${node.getText()}: name what it imports`);
        bindings.elements.forEach(plain);
        file.uses.add(from);
      } else if (ts.isNamespaceImport(bindings)) file.imports.set(bindings.name.text, `import * as ${bindings.name.text} from "${specifier}";`);
      else for (const el of bindings.elements) file.imports.set(el.name.text, `import { ${el.getText().replace(/^type /, "")} } from "${specifier}";`);
    } else if (ts.isExportDeclaration(node)) {
      const names = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : null;
      if (!node.moduleSpecifier) names?.forEach((el) => file.exported.add(plain(el)));
      else {
        const from = own(name, (node.moduleSpecifier as ts.StringLiteral).text);
        if (from) {
          file.uses.add(from);
          file.passed.push({ from, names: names && names.map(plain) });
        } else file.packages.push(node.getFullText().trim());
      }
    } else {
      const names = ts.isVariableStatement(node) ? node.declarationList.declarations.map((d) => d.name.getText())
        : [(node as ts.DeclarationStatement).name?.getText() ?? ""];
      if (names.includes("")) throw new Error(`${name}: ${node.getText().slice(0, 80)} has no name`);
      if (/^(declare )?export /.test(node.getText())) names.forEach((n) => file.exported.add(n));
      const start = node.getStart(source, false);
      file.declarations.push({ names, lead: contents.slice(node.getFullStart(), start).trim(), text: contents.slice(start, node.end).replace(/^(export |declare )+/, "") });
    }
  }
  return file;
}

const files = new Map<string, Emitted>();
function file(name: string): Emitted {
  const text = texts.get(name);
  if (text === undefined) throw new Error(`no declarations of ${name}`);
  const found = files.get(name) ?? emitted(name, text);
  files.set(name, found);
  return found;
}

const errors = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics];
const format = (list: readonly ts.Diagnostic[]) => ts.formatDiagnostics(list, {
  getCanonicalFileName: (p) => p, getCurrentDirectory: () => process.cwd(), getNewLine: () => "\n",
});
if (errors.length) throw new Error(format(errors));

/**
 * The declaration of one module, with all that its types lead to inside it and only its own exports
 * public. No other module can be imported, since none would load. A component's lazy body is the
 * library's own business, and its types may be of packages an author does not have.
 */
function declared(entry: string): string {
  const root = `pagelib/${entry}`;
  const reached = new Set([root]);
  for (const name of reached) file(name).uses.forEach((next) => reached.add(next));
  const exportsOf = (name: string): string[] => [...file(name).exported, ...file(name).passed.flatMap(({ from, names }) => names ?? exportsOf(from))];
  const shown = new Set(exportsOf(root));
  const imports = new Map<string, string>();
  const homes = new Map<string, string>();
  const declaredAs = new Map<string, string>();
  const body: string[] = [];
  for (const name of reached) {
    const { declarations, imports: named, packages } = file(name);
    for (const [local, statement] of named) {
      if ((imports.get(local) ?? statement) !== statement) throw new Error(`${name} has another ${local} than a file before it: ${statement}`);
      imports.set(local, statement);
    }
    body.push(...packages);
    for (const { names, lead, text } of declarations) {
      // A type declared word for word the same in two files is one, and goes in once: a wire type
      // that operations.ts has from Go and the same union that lib/dialogResult.ts keeps for both hosts.
      // Two that differ are two things under one name.
      if (names.length === 1 && declaredAs.get(names[0] ?? "") === text && text.startsWith("type ")) continue;
      for (const n of names) {
        declaredAs.set(n, text);
        if ((homes.get(n) ?? name) !== name) throw new Error(`${name} and ${homes.get(n) ?? ""} both have a ${n}: rename one`);
        homes.set(n, name);
      }
      body.push((lead && lead + "\n") + (names.some((n) => shown.has(n)) ? "export " : "") + text);
    }
  }
  const both = [...imports.keys()].filter((local) => homes.has(local));
  if (both.length) throw new Error(`@cf/${entry}: ${both.join(", ")} of a package and of a file`);
  const passed = [...shown].filter((name) => !homes.has(name));
  const lost = passed.filter((name) => !imports.has(name));
  if (lost.length) throw new Error(`@cf/${entry} exports ${lost.join(", ")}, which nothing declares`);
  // Without an export list, all that an ambient module declares is public.
  return `declare module "@cf/${entry}" {\n${[...imports.values(), ...body, `export { ${passed.join(", ")} };`].join("\n").replace(/^(?=.)/gm, "  ")}\n}`;
}

const types = "// Generated by Code Foundry. Type declarations for the built-in plugin modules.\n" + entries.map(declared).sort().join("\n") + `
interface Window { readonly cfView: import("@cf/view").ViewClient }
declare const cfView: import("@cf/view").ViewClient;
/** The four calls of cfView, under the name that an HTML page has them by too. */
declare var cf: Pick<import("@cf/view").ViewClient, "read" | "watch" | "invoke" | "fetch">;
`;
const testId = /.*test-?id.*/i.exec(types);
if (testId) throw new Error(`the public types have a test id, which the app's own components mark @internal: ${testId[0].trim()}`);
// As an author's editor has it, whose own settings may check the declarations too. It is checked
// as a file beside this one, from where the packages are found.
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, types: [], noEmit: true,
};
const place = resolve("scripts/sdk.d.ts");
const host = ts.createCompilerHost(options);
const check = ts.createProgram([place], options, {
  ...host,
  fileExists: (path) => path === place || host.fileExists(path),
  readFile: (path) => (path === place ? types : host.readFile(path)),
  getSourceFile: (path, ...rest) => (path === place ? ts.createSourceFile(path, types, ts.ScriptTarget.ES2022, true) : host.getSourceFile(path, ...rest)),
});
const mistakes = [...check.getSyntacticDiagnostics(), ...check.getSemanticDiagnostics(check.getSourceFile(place))];
if (mistakes.length) throw new Error(format(mistakes));
writeFileSync(join(out, "sdk.d.ts"), types);

// Optional editor/type-check dependencies. Runtime modules come from WebKit.
const deps = { ...pkg.dependencies, ...pkg.devDependencies };
const names = ["@types/react", "@types/react-dom", "class-variance-authority", "cmdk", "cn", "lucide-react", "radix-ui", "react", "react-dom", "sonner", "typescript"] as const;
const devDependencies = Object.fromEntries(names.map((name) => [name, deps[name]]));
writeFileSync(join(out, "sdk-package.json"), JSON.stringify({
  private: true, type: "module", scripts: { check: "tsc --noEmit" }, devDependencies,
}, null, 2) + "\n");
