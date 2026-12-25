/** How many files a patch changes, and its lines in and out. A hunk's lines are counted by its header,
 * so a line of the file that starts as a header would does not count as one. */
export function patchCounts(text) {
    let files = 0, added = 0, deleted = 0;
    // What is left of the hunk: its old and its new lines.
    let old = 0, now = 0;
    let header = false;
    for (const line of text.split("\n")) {
        if (old > 0 || now > 0) {
            if (line.startsWith("+")) {
                added++;
                now--;
            }
            else if (line.startsWith("-")) {
                deleted++;
                old--;
            }
            else if (!line.startsWith("\\")) {
                old--;
                now--;
            }
            continue;
        }
        const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
        if (hunk) {
            old = Number(hunk[1] ?? 1);
            now = Number(hunk[2] ?? 1);
            continue;
        }
        // A file starts with "diff --git", or with "---" before "+++" in a diff without it.
        if (line.startsWith("diff ")) {
            files++;
            header = true;
        }
        else if (line.startsWith("+++ ")) {
            if (!header)
                files++;
            header = false;
        }
    }
    return { files, added, deleted };
}
