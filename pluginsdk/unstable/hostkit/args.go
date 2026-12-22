package hostkit

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CheckArg checks a value of a command's arg of type typ (a pluginsdk.ArgType) the way the
// host's command registry parses it (a default it cannot parse keeps every command of the plugin
// unregistered): a bool is true or false (strconv.ParseBool), an int a whole number that fits in
// an int, an enum one of its values, a path absolute or under ~/.
func CheckArg(typ string, enum []string, v string) error {
	switch typ {
	case "bool":
		if _, err := strconv.ParseBool(v); err != nil {
			return fmt.Errorf("want true or false, got %q", v)
		}
	case "int":
		if _, err := strconv.Atoi(v); err != nil {
			return fmt.Errorf("want an integer, got %q", v)
		}
	case "enum":
		if !slices.Contains(enum, v) {
			return fmt.Errorf("want one of %s, got %q", strings.Join(enum, ", "), v)
		}
	case "path":
		if v != "~" && !strings.HasPrefix(v, "~/") && !strings.HasPrefix(v, "/") {
			return fmt.Errorf("want an absolute path or one under ~/, got %q", v)
		}
	}
	return nil
}

// maxWakeArgLen is how many bytes one value of a subscription's args may have.
const maxWakeArgLen = 512

// CheckWakeArg reports whether v is a value of a wake source's arg of type typ, a string when it
// is left out: an int a whole number, a bool true or false, an enum one of its values, a duration
// a Go duration over zero; never empty, at most maxWakeArgLen bytes, one line.
func CheckWakeArg(typ pageapi.PluginWakeArgType, enum []string, v string) error {
	switch {
	case v == "":
		return errors.New("empty value")
	case len(v) > maxWakeArgLen:
		return fmt.Errorf("longer than %d bytes", maxWakeArgLen)
	case strings.ContainsAny(v, "\n\r"):
		return errors.New("more than one line")
	}
	if typ == "duration" {
		if d, err := time.ParseDuration(v); err != nil || d <= 0 {
			return fmt.Errorf("want a duration over zero (10s, 1m30s), got %q", v)
		}
		return nil
	}
	// The other types are words of a command's argument too, and are read alike.
	return CheckArg(string(typ), enum, v)
}

// maxPageInput is how many bytes of JSON the input of a page's request may have.
const maxPageInput = 8 << 10

// CheckPageRequest checks what one document sends with surface/request: the instance and the
// revision that the host binds, the request's name and its input.
func CheckPageRequest(instance string, version uint64, name string, input json.RawMessage) error {
	if instance == "" || version == 0 || !ValidOperation(name) {
		return errors.New("expected a bound page and a valid request name")
	}
	raw := bytes.TrimSpace(input)
	if len(input) > maxPageInput || len(raw) == 0 || raw[0] != '{' || !json.Valid(input) {
		return errors.New("expected an input object of at most 8 KiB")
	}
	return nil
}
