/** The rows of a file of separated values. A field in quotes can hold the separator, quotes and line breaks. */
export function parseRows(text, separator) {
    const rows = [];
    let row = [];
    let at = 0;
    while (at < text.length) {
        let field = "";
        if (text[at] === '"') {
            for (at++; at < text.length; at++) {
                if (text[at] === '"' && text[++at] !== '"')
                    break;
                field += text[at];
            }
        }
        const from = at;
        while (at < text.length && text[at] !== separator && text[at] !== "\n")
            at++;
        row.push(field + text.slice(from, at).replace(/\r$/, ""));
        if (text[at++] === separator && at < text.length)
            continue;
        rows.push(row);
        row = [];
    }
    return rows;
}
/** A file's rows as a table. The first one names the columns, and a row that has more cells than it gets columns of its own. */
export function readTable(path, text) {
    const [names = [], ...rows] = parseRows(text, /\.tsv$/i.test(path) ? "\t" : ",");
    const width = rows.reduce((most, row) => Math.max(most, row.length), names.length);
    return { head: Array.from({ length: width }, (_, i) => names[i] ?? `column ${i + 1}`), rows };
}
