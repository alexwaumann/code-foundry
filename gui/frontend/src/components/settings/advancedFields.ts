/**
 * Fields a section keeps behind its Advanced disclosure, by "<page>/<section>". Display only,
 * like the hidden fields: the settings search still finds them, each as a row of its own.
 */
export const sectionAdvanced: Readonly<Partial<Record<string, ReadonlySet<string>>>> = {
  "dictation/dictation": new Set(["dictation.hands_free", "dictation.avoid_bluetooth", "dictation.spoken_symbols", "dictation.spoken_formatting"]),
};
