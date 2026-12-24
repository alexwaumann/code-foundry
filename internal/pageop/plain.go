package pageop

import "github.com/alexwaumann/code-foundry/pluginsdk/pageapi"

// plain is answer for a method that is no RPC: its value, or its error with the code a page gets.
func plain[T any](v T, err error) (T, error) {
	if err != nil {
		var none T
		return none, &pageapi.Error{Code: failure(err), Err: err}
	}
	return v, nil
}
