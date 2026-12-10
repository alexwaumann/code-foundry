/** encoding/json's Marshal of a value as the daemon encodes a command's JSON result: HTML characters escaped. */
export function goJSON(v: unknown): string {
  return JSON.stringify(v)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}
