// Keep ranges, not an object per line. Only the virtual window materializes rows.
export function patchRows(file, split, head) {
    let count = 0;
    const spans = [];
    function add(n, line) {
        if (!n)
            return;
        spans.push({ start: count, line });
        count += n;
    }
    function context(old, next, lines, start = 0, end = lines.length) {
        add(end - start, i => ({ context: true, old: old + i, next: next + i, before: lines[start + i], after: lines[start + i] }));
    }
    let old = 1, next = 1;
    for (const h of file.hunks) {
        if (head)
            context(old, next, head, next - 1, h.newStart);
        else
            add(1, () => ({ heading: h.heading || "@@" }));
        old = h.oldStart + 1;
        next = h.newStart + 1;
        // The parser aligns similar lines for split mode. In a unified
        // patch, show all removals in a run before any of its additions.
        let pending = [];
        function flush() {
            for (const display of pending)
                display();
            pending = [];
        }
        for (const b of h.blocks) {
            if (b.type === "context") {
                flush();
                context(old, next, b.lines);
                old += b.lines.length;
                next += b.lines.length;
                continue;
            }
            const a = old, z = next;
            const deleted = (i) => i < b.before.length ? { old: a + i, before: b.before[i] } : {};
            const added = (i) => i < b.after.length ? { next: z + i, after: b.after[i] } : {};
            if (split)
                add(Math.max(b.before.length, b.after.length), i => ({ ...deleted(i), ...added(i) }));
            else {
                add(b.before.length, deleted);
                if (b.after.length)
                    pending.push(() => add(b.after.length, added));
            }
            old += b.before.length;
            next += b.after.length;
        }
        flush();
    }
    if (head)
        context(old, next, head, next - 1);
    // Within each contiguous span, either side advances by one until
    // it runs out. Finding a thread visits blocks, never the whole file.
    function locate({ side, line }) {
        for (let i = 0; i < spans.length; i++) {
            const span = spans[i];
            const first = span.line(0)[side];
            if (first === undefined || line < first)
                continue;
            const offset = line - first;
            if (span.start + offset < (spans[i + 1]?.start ?? count) && span.line(offset)[side] === line)
                return span.start + offset;
        }
        return -1;
    }
    return { count, locate, at(index) {
            let lo = 0, hi = spans.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (spans[mid].start > index)
                    hi = mid;
                else
                    lo = mid + 1;
            }
            const span = spans[lo - 1];
            return span && index < count ? span.line(index - span.start) : undefined;
        } };
}
// Only unchanged lines are filled from the head. Verify every hunk first.
// GitHub's base tip can differ from the merge base used for the patch.
export function contextLines(file, result) {
    if (result.notFound)
        throw new Error("This file is missing at the selected commit.");
    if (result.binary)
        throw new Error("Binary files have no text context.");
    if (result.truncated)
        throw new Error("This file exceeds the 1 MiB context limit.");
    const lines = result.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    let old = 0, next = 0;
    const mismatch = "File contents have changed. Refresh the pull request.";
    for (const h of file.hunks) {
        if (h.newStart < next || h.newStart > lines.length || h.oldStart - old !== h.newStart - next)
            throw new Error(mismatch);
        old = h.oldStart;
        next = h.newStart;
        for (const b of h.blocks) {
            const after = b.type === "context" ? b.lines : b.after;
            old += b.type === "context" ? b.lines.length : b.before.length;
            for (const line of after)
                if (lines[next++] !== line)
                    throw new Error(mismatch);
        }
    }
    return lines;
}
export function matchingFiles(files, query) {
    const term = query.trim().toLowerCase();
    return term ? files.filter(f => f.path.toLowerCase().includes(term) || f.previousPath.toLowerCase().includes(term)) : files;
}
