package pageapi

// A plugin's question to the user, dialog.show: the buttons it has, and which one the user
// pressed. Like any result, the answer gives the plugin no right to anything: what it does after
// a yes still asks what it asks.

// DialogButton is one of a question's buttons, left to right as they are given: the last is the
// main one.
type DialogButton struct {
	ID          string `json:"id" doc:"What the answer says when the user presses it: 1 to 64 letters, digits, dots, dashes or underscores, each id once."`
	Label       string `json:"label" doc:"What the button says: one line of at most 40 characters."`
	Destructive bool   `json:"destructive,omitempty" doc:"The button does what cannot be undone, and is drawn in the error colour."`
}

// DialogShowResult is dialog.show's result: the button that the user pressed, or that they
// closed the question.
type DialogShowResult struct {
	Button string `json:"button,omitempty" doc:"The id of the button that the user pressed."`
	Closed bool   `json:"closed,omitempty" doc:"The user closed the question without pressing a button."`
}
