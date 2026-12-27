package main

import (
	"slices"
	"testing"
)

func TestPageMenuKeepsWhatWorksWhereItIs(t *testing.T) {
	const (
		reload   = "WKMenuItemIdentifierReload"
		back     = "WKMenuItemIdentifierGoBack"
		forward  = "WKMenuItemIdentifierGoForward"
		openLink = "WKMenuItemIdentifierOpenLink"
		newWin   = "WKMenuItemIdentifierOpenLinkInNewWindow"
		download = "WKMenuItemIdentifierDownloadLinkedFile"
		openImg  = "WKMenuItemIdentifierOpenImageInNewWindow"
		saveImg  = "WKMenuItemIdentifierDownloadImage"
		copyLink = "WKMenuItemIdentifierCopyLink"
		copyImg  = "WKMenuItemIdentifierCopyImage"
		copyText = "WKMenuItemIdentifierCopy"
		lookUp   = "WKMenuItemIdentifierLookUp"
		share    = "WKMenuItemIdentifierShareMenu"
		inspect  = "WKMenuItemIdentifierInspectElement"
	)
	for _, tc := range []struct {
		name        string
		items, want []string
	}{
		{name: "a link", items: []string{openLink, newWin, download, "-", copyLink, "-", share}, want: []string{copyLink, "-", share}},
		{name: "an image", items: []string{openImg, saveImg, copyImg, "-", share}, want: []string{copyImg, "-", share}},
		{name: "selected text", items: []string{lookUp, "-", copyText, "-", share}, want: []string{lookUp, "-", copyText, "-", share}},
		{name: "the page itself", items: []string{back, forward, reload}, want: nil},
		{name: "separators first, last and twice", items: []string{"-", reload, "-", copyText, "-", "-", back, "-"}, want: []string{copyText}},
		// An item WebKit adds later, or one with no identifier, stays until it is named.
		{name: "an item it does not name", items: []string{reload, "-", inspect, "~"}, want: []string{inspect, "~"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := trimPageMenu(tc.items); !slices.Equal(got, tc.want) {
				t.Fatalf("trimmed %v = %v, want %v", tc.items, got, tc.want)
			}
		})
	}
}
