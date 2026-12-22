package proxyfetch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const MaxServiceBody = 512 << 10

// Only the daemon can supply a token. Each request uses one reviewed HTTPS
// origin. There are no script-provided methods, headers, bodies or redirects.
type LoadBearer func(context.Context) (string, error)

type ServiceClient interface {
	BearerJSON(ctx context.Context, owner, origin, target string, load LoadBearer) (ServiceResult, error)
}

type ServiceResult struct {
	Status int
	// Text is the standard one of Status: what the service wrote could hold anything.
	Text string
	// Header has only what serviceHeaders names, under lower-case names.
	Header map[string]string
	// Body is JSON, or empty for a status without one.
	Body string
}

// serviceHeaders are what a page may see of an answer that was asked for with a token: what the
// body is, how long it is good for, where the next part is and how much more may be asked. Any
// other header can carry a session or name the account, so it is left out, not reported.
var serviceHeaders = []string{
	"cache-control", "content-language", "content-type", "date", "deprecation", "etag", "expires", "last-modified", "link", "retry-after", "sunset",
	"ratelimit", "ratelimit-limit", "ratelimit-policy", "ratelimit-remaining", "ratelimit-reset",
	"x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "x-ratelimit-resource", "x-ratelimit-used",
}

var (
	hostLabel   = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
	bearerValue = regexp.MustCompile("^[-A-Za-z0-9._~+/]+=*$")
	errService  = errors.New("authenticated request failed")
)

// ValidOrigin requires the literal string shown on the native sheet. No
// URL normalization, implicit suffixes, credentials or misleading Unicode.
func ValidOrigin(origin string) bool {
	host, ok := strings.CutPrefix(origin, "https://")
	if !ok || len(host) > 259 {
		return false
	}
	if name, port, hasPort := strings.Cut(host, ":"); hasPort {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 || n == 443 || strconv.FormatUint(n, 10) != port {
			return false
		}
		host = name
	}
	if len(host) > 253 {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if !hostLabel.MatchString(label) {
			return false
		}
	}
	return true
}

func ValidBearer(token string) bool { return len(token) <= 1800 && bearerValue.MatchString(token) }

// ValidTarget is checked before retrieving a credential and again at use.
func ValidTarget(origin, target string) bool {
	if !ValidOrigin(origin) || len(target) > 8192 || strings.ContainsAny(target, "\\# \t\r\n") {
		return false
	}
	u, err := url.Parse(target)
	return err == nil && u.User == nil && u.Opaque == "" && "https://"+u.Host == origin &&
		u.Scheme == "https" && strings.HasPrefix(target, origin) && !strings.HasPrefix(u.Path, "//")
}

func (c *Client) BearerJSON(ctx context.Context, owner, origin, target string, load LoadBearer) (ServiceResult, error) {
	if !ValidTarget(origin, target) {
		return ServiceResult{}, errService
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	release, err := c.acquire(ctx, owner)
	if err != nil {
		return ServiceResult{}, errService
	}
	defer release()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return ServiceResult{}, errService
	}
	token, err := load(ctx)
	if err != nil || !ValidBearer(token) {
		return ServiceResult{}, errService
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", c.o.UserAgent)
	// Use the same destination checks as Do, but a single round trip.
	// Do not propagate transport errors, the service's status text, cookies or unknown headers.
	res, err := c.http.Transport.RoundTrip(req)
	if err != nil {
		return ServiceResult{}, errService
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 && res.StatusCode < 400 {
		return ServiceResult{}, errService
	}
	out := ServiceResult{Status: res.StatusCode, Text: http.StatusText(res.StatusCode), Header: shownHeaders(res.Header, token)}
	if res.StatusCode == http.StatusNoContent {
		return out, nil
	}
	mt, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || (mt != "application/json" && !(strings.HasPrefix(mt, "application/") && strings.HasSuffix(mt, "+json"))) {
		return ServiceResult{}, errService
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, MaxServiceBody+1))
	if err != nil || len(body) > MaxServiceBody || !utf8.Valid(body) || !json.Valid(body) || reflectsToken(body, token) {
		return ServiceResult{}, errService
	}
	out.Body = string(body)
	return out, nil
}

func shownHeaders(h http.Header, token string) map[string]string {
	shown := map[string]string{}
	for _, name := range serviceHeaders {
		value := strings.Join(h.Values(name), ", ")
		// A link can have the token in its URL, escaped or not.
		plain, err := url.QueryUnescape(strings.ReplaceAll(value, "+", "%2B"))
		if value == "" || err != nil || strings.Contains(value, token) || strings.Contains(plain, token) {
			continue
		}
		shown[name] = value
	}
	return shown
}

// Refuse simple reflection, including escaped JSON strings and duplicate
// object keys. The approved service must still be trusted with the token.
func reflectsToken(body []byte, token string) bool {
	if bytes.Contains(body, []byte(token)) {
		return true
	}
	if !bytes.ContainsRune(body, '\\') {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	for {
		item, err := dec.Token()
		if err == io.EOF {
			return false
		}
		if err != nil {
			return true
		}
		if s, ok := item.(string); ok && strings.Contains(s, token) {
			return true
		}
	}
}
