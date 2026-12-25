package pageapi

// UsageOpen is usage.open.
var UsageOpen = navigation[UsageOpenArgs, NavigationResult]("usage.open", AnyPage, changes(), "Shows the Usage page, its tab in the current space: the tokens used and what they cost, per day and per model, over every thread. usage.get has the numbers.")

// UsageOpenArgs are usage.open's.
type UsageOpenArgs struct {
	Focus *bool `json:"focus,omitempty" doc:"false: open its tab and leave the user where they are. If left out, they are taken there if they clicked."`
}
