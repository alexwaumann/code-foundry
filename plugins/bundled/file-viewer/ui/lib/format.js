/** "312 B", "58 KB", "4.2 MB". */
export function formatSize(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
/** The last line counts with or without its line break. */
export function countLines(text) {
    const count = text.split("\n").length - (text === "" || text.endsWith("\n") ? 1 : 0);
    return `${count.toLocaleString("en-US")} ${count === 1 ? "line" : "lines"}`;
}
export function ago(time, now) {
    if (!time)
        return "";
    const minutes = Math.floor((now - Date.parse(time)) / 60_000);
    if (minutes < 1)
        return "saved just now";
    if (minutes < 60)
        return `saved ${minutes}m ago`;
    if (minutes < 48 * 60)
        return `saved ${Math.floor(minutes / 60)}h ago`;
    return `saved ${Math.floor(minutes / 60 / 24)}d ago`;
}
