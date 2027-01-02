package command

// PickUndo is an arg that names an undo, picked from the changes the user may still take back:
// the palette's "Undo…". What is picked is only the arg's value (valuePicks).
const PickUndo PickKind = "undo"

func init() { valuePicks[PickUndo] = true }
