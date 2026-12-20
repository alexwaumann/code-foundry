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
