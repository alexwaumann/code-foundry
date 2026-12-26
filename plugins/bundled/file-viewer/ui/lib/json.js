/** What a value shows beside its name: itself, or how much is in it. */
export function shown(value) {
    if ("text" in value)
        return value.kind === "string" ? JSON.stringify(JSON.parse(value.text)) : value.text;
    return value.kind === "list" ? `[${value.members.length}]` : `{${value.members.length}}`;
}
/** A value as JSON on one line, every digit and key as the file has them. */
export function jsonText(value) {
    if ("text" in value)
        return value.text;
    if (value.kind === "list")
        return `[${value.members.map(jsonText).join(",")}]`;
    return `{${value.members.map(([key, member]) => `${JSON.stringify(key)}:${jsonText(member)}`).join(",")}}`;
}
/** The objects and lists a tree opens with, as the app's tree does: breadth first, those at most
 * `deepest` levels under the top, while the rows shown stay within `rows`. */
export function opening(root, deepest, rows) {
    const size = (value) => "members" in value ? value.members.length : 0;
    const inside = (value) => value.kind === "object" ? value.members.map(([, member]) => member) : value.kind === "list" ? value.members : [];
    const open = new Set();
    let shown = Math.max(1, size(root));
    let level = [root];
    for (let depth = 0; depth <= deepest && level.length > 0; depth++) {
        const next = [];
        for (const parent of level)
            for (const child of inside(parent)) {
                const n = size(child);
                if (n === 0 || shown + n > rows)
                    continue;
                open.add(child);
                shown += n;
                next.push(child);
            }
        level = next;
    }
    return open;
}
/** What a tree's row says, as it is drawn: `name : "value"`, or `name {3}` for one that opens. */
export const rowText = ({ name, value }) => (name && name + ("text" in value ? " : " : " ")) + shown(value);
/** Every value of a file, in its order. */
export function allNodes(root) {
    const nodes = [];
    function add(node) {
        const parent = nodes.push(node) - 1;
        const { value } = node;
        if (value.kind === "list")
            value.members.forEach((value, at) => add({ name: String(at), value, parent, at }));
        else if (value.kind === "object")
            value.members.forEach(([name, value], at) => add({ name, value, parent, at }));
    }
    add({ name: "", value: root, parent: -1, at: 0 });
    return nodes;
}
/** The places that lead from the root to a node. */
export function pathTo(nodes, index) {
    const path = [];
    for (let node = nodes[index]; node && node.parent >= 0; node = nodes[node.parent])
        path.push(node.at);
    return path.reverse();
}
/** The files that every editor reads with comments and trailing commas. */
export const hasComments = (path) => /(?:\/\.vscode\/[^/]+|\/[tj]sconfig(?:\.[^/]+)?|\/\.?devcontainer)\.json$/i.test(path);
const SPACE = /[ \t\r\n]*/y;
const SPACE_OR_COMMENT = /[ \t\r\n]*(?:(?:\/\/[^\n]*|\/\*[^]*?\*\/)[ \t\r\n]*)*/y;
const PLAIN = /[^"\\\u0000-\u001f]*/y;
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y;
const SCALAR = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.+-])|(?:true|false|null)(?!\w)/y;
/** Reads JSON, or JSON with comments and trailing commas. Throws what is wrong, and at which line. */
export function parseJson(text, comments = false) {
    let at = text.startsWith("\ufeff") ? 1 : 0;
    function take(pattern) {
        pattern.lastIndex = at;
        const found = pattern.exec(text)?.[0] ?? "";
        at += found.length;
        return found;
    }
    const space = () => { take(comments ? SPACE_OR_COMMENT : SPACE); };
    function fail(wanted) {
        const before = text.slice(0, at).split("\n");
        const found = at >= text.length ? "the end of the file" : !comments && /^\/[/*]/.test(text.slice(at, at + 2)) ? "a comment" : JSON.stringify(String.fromCodePoint(text.codePointAt(at)));
        throw new SyntaxError(`Line ${before.length}, column ${before.at(-1).length + 1}: expected ${wanted}, found ${found}`);
    }
    /** What is between the brackets, with a comma after each but the last. */
    function members(close, one) {
        const all = [];
        at++;
        for (space(); text[at] !== close || (all.length > 0 && !comments); space()) {
            all.push(one());
            space();
            if (text[at] === close)
                break;
            if (text[at] !== ",")
                fail(`"," or "${close}"`);
            at++;
        }
        at++;
        return all;
    }
    /** A string with its quotes and escapes, piece by piece: one expression for all of it gives up on a long one. */
    function string() {
        const from = at++;
        for (take(PLAIN); text[at] !== '"'; take(PLAIN))
            if (!take(ESCAPE))
                fail("the rest of a string");
        return text.slice(from, ++at);
    }
    function scalar() {
        if (text[at] === '"')
            return { kind: "string", text: string() };
        const found = take(SCALAR);
        if (!found)
            fail("a value");
        return { kind: found === "null" ? "null" : /^[tf]/.test(found) ? "boolean" : "number", text: found };
    }
    function member() {
        if (text[at] !== '"')
            fail("a key in double quotes");
        const key = JSON.parse(string());
        space();
        if (text[at] !== ":")
            fail('":"');
        at++;
        return [key, value()];
    }
    function value() {
        space();
        if (text[at] === "{")
            return { kind: "object", members: members("}", member) };
        if (text[at] === "[")
            return { kind: "list", members: members("]", value) };
        return scalar();
    }
    const all = value();
    space();
    if (at < text.length)
        fail("the end of the file");
    return all;
}
