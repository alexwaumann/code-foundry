/** The files a surface is for, after its name in Settings: " (*.csv, *.tsv)", the first three
 * and how many more. "" for every file. */
export function filesNote(files: readonly string[] | undefined): string {
  if (!files?.length) return "";
  const more = files.length > 3 ? ` +${String(files.length - 3)}` : "";
  return ` (${files.slice(0, 3).join(", ")}${more})`;
}
