package hostkit

// MatchWake reports whether a fire's match wakes a subscription with args: each of the
// subscription's args has the same value in match.
func MatchWake(args, match map[string]string) bool {
	for k, v := range args {
		if mv, ok := match[k]; !ok || mv != v {
			return false
		}
	}
	return true
}
