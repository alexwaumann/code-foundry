import { ansiLine } from "./ansi.js";
import { detectLevel, entryTime, ERROR, FATAL, startsEntry, viewLine } from "./logLine.js";
const plainOf = (line) => /[\x1b\r]/.test(line) ? ansiLine(line).map((run) => run.text).join("") : line;
function parse(text, structured) {
    const raw = text.replace(/\n$/, "").split("\n");
    const plain = raw.map(plainOf);
    const levels = new Uint8Array(raw.length);
    const own = new Uint8Array(raw.length);
    const counts = [0, 0, 0, 0, 0, 0, 0];
    let leveled = false;
    let timeCols = 0;
    let widest = 0;
    let above = 0;
    plain.forEach((line, i) => {
        if (line.length > plain[widest].length)
            widest = i;
        if (!structured)
            return;
        const said = detectLevel(line);
        if (said) {
            own[i] = 1;
            leveled = true;
        }
        // The widest short time is 12 characters, "09:14:02.113".
        if (timeCols < 12)
            timeCols = Math.max(timeCols, entryTime(line)?.length ?? 0);
        // A line that says no level goes on with the entry above, unless it starts one itself.
        const level = said || (startsEntry(line) && !/^\s/.test(line) ? 0 : above);
        levels[i] = level;
        counts[level]++;
        above = level;
    });
    const views = new Map();
    const view = (line) => {
        let found = views.get(line);
        if (!found)
            views.set(line, found = viewLine(plain[line] ?? "", structured));
        return found;
    };
    return { raw, plain, structured, levels, own, counts, leveled, timeCols, widest, view };
}
let last;
/** The last text's parse is kept: the body and the header's filter read the same one. */
export function logDoc(text, structured) {
    if (last?.text !== text || last.structured !== structured)
        last = { text, structured, doc: parse(text, structured) };
    return last.doc;
}
/** Whether a filter shows a line. Error has fatal lines too. */
export function shows(doc, line, filter) {
    if (filter === "all")
        return true;
    const level = doc.levels[line];
    return Number(filter) === ERROR ? level === ERROR || level === FATAL : level === Number(filter);
}
/** How many lines a filter shows. */
export function filterCount(doc, filter) {
    if (filter === "all")
        return doc.raw.length;
    return Number(filter) === ERROR ? doc.counts[ERROR] + doc.counts[FATAL] : doc.counts[Number(filter)] ?? 0;
}
/** The row's message and fields, cut where a field or a run of colour starts or ends. */
export function pieces(view, runs) {
    const parts = [];
    if (view.fieldsAt > view.from)
        parts.push({ from: view.from, to: view.fieldsAt });
    let at = view.fieldsAt;
    for (const field of view.fields) {
        if (field.from > at)
            parts.push({ from: at, to: field.from });
        parts.push({ from: field.from, to: field.eq + 1, role: "key" });
        if (field.to > field.eq + 1)
            parts.push({ from: field.eq + 1, to: field.to, role: "value" });
        at = field.to;
    }
    if (at < view.text.length)
        parts.push({ from: at, to: view.text.length });
    // Where each run is in the text.
    let end = 0;
    const placed = runs.map((run) => ({ run, from: end, to: end += run.text.length }));
    const out = [];
    for (const part of parts) {
        for (let from = part.from; from < part.to;) {
            const run = placed.find((r) => r.to > from && r.from <= from);
            const next = placed.find((r) => r.from > from);
            const to = Math.min(part.to, run ? run.to : next ? next.from : part.to);
            out.push({ text: view.text.slice(from, to), ...(part.role && { role: part.role }), ...(run?.run.style && { run: run.run }) });
            from = to;
        }
    }
    return out;
}
/** What Copy contents copies of a log as it shows: no escape sequences. */
export const plainText = (doc) => doc.plain.join("\n") + "\n";
