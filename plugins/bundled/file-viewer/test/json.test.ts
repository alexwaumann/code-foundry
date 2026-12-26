import { expect, test } from "bun:test";
import { allNodes, hasComments, opening, parseJson, pathTo, rowText, shown, type Json } from "../src/json";

/** As text again, with nothing between. */
const written = (value: Json): string => "text" in value ? value.text
  : value.kind === "list" ? `[${value.members.map(written).join()}]` : `{${value.members.map(([key, member]) => `${JSON.stringify(key)}:${written(member)}`).join()}}`;

test("a value stays as the file has it: digits, a key that is there twice, the order of the keys", () => {
  for (const text of ['{"id":9007199254740993,"price":1.10,"dup":1,"dup":2,"10":-0.0,"2":12345678901234567890}', '[1e400,[],{},"\\u00e9\\n",true,false,null]', "0"]) expect(written(parseJson(text))).toBe(text);
  expect(written(parseJson('\ufeff { "a" : [ 1 , 2 ] }\r\n'))).toBe('{"a":[1,2]}');
  expect(parseJson('{"\\u0061\\"":1}')).toEqual({ kind: "object", members: [['a"', { kind: "number", text: "1" }]] });
});

test("what JSON.parse refuses is refused", () => {
  for (const text of ["", " ", "{", "[1,]", "[,]", '{"a":1,}', "{a:1}", "01", "1.", ".5", "+1", "-", "1e", "[1 2]", "1 2", "truer", "nul", "'a'", '"a', '"\t"', '"\\x"', '"\\u12"', "// a\n1", "[1]]"]) {
    expect(() => { JSON.parse(text); }).toThrow();
    expect(() => parseJson(text), text).toThrow(SyntaxError);
  }
  expect(() => parseJson('{\n  "a": 1\n  "b": 2 }')).toThrow('Line 3, column 3: expected "," or "}", found "\\""');
  expect(() => parseJson("[1, // one\n2]")).toThrow("Line 1, column 5: expected a value, found a comment");
  expect(() => parseJson("[1")).toThrow('expected "," or "]", found the end of the file');
});

test("comments and trailing commas are for the files that have them", () => {
  expect(written(parseJson('// a\n{ /* b\n */ "url": "http://x", "list": [1, 2, /* c */ ], }\n// end', true))).toBe('{"url":"http://x","list":[1,2]}');
  for (const text of ["[,]", "{,}", "[1,,2]", "/* open"]) expect(() => parseJson(text, true), text).toThrow(SyntaxError);
  expect(["/r/tsconfig.json", "/r/tsconfig.app.json", "/r/jsconfig.json", "/r/.vscode/settings.json", "/r/.devcontainer/devcontainer.json"].filter((path) => !hasComments(path))).toEqual([]);
  expect(["/r/package.json", "/r/my-tsconfig.json", "/r/vscode/settings.json"].filter(hasComments)).toEqual([]);
});

test("every value has its place, for a find in what is closed", () => {
  const nodes = allNodes(parseJson('{"a":[1,{"b":"x\\n"}],"a":null}'));
  expect(nodes.map(({ name, value }, i) => [pathTo(nodes, i).join("."), name, shown(value)])).toEqual([
    ["", "", "{2}"], ["0", "a", "[2]"], ["0.0", "0", "1"], ["0.1", "1", "{1}"], ["0.1.0", "b", '"x\\n"'], ["1", "a", "null"],
  ]);
});

test("a tree opens as the app's does: the top level within its rows, a record as deep as they allow", () => {
  const value = parseJson('{"a":{"b":{"c":1}},"list":[1,2,3],"empty":{},"n":1}');
  const names = (open: Set<Json>) => allNodes(value).filter((node) => open.has(node.value)).map((node) => node.name);
  expect(names(opening(value, 0, 400))).toEqual(["a", "list"]);
  expect(names(opening(value, Infinity, 80))).toEqual(["a", "b", "list"]);
  // What would pass the rows stays closed, and the rest still opens.
  expect(names(opening(value, 0, 7))).toEqual(["a"]);
});

test("a row's text is what it shows", () => {
  const [, ...nodes] = allNodes(parseJson('{"name":"fruit","tags":["a"]}'));
  expect(nodes.map(rowText)).toEqual(['name : "fruit"', "tags [1]", '0 : "a"']);
});
