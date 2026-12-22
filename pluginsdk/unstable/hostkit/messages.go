package hostkit

import (
	"encoding/json"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The params and results that no author sees, since Serve and Host write and read them. The
// others are pluginsdk's: a method of Host takes them, a handler gets them or plugintest
// answers with them.

// HostInfo is the host half of InitializeParams: its version, and what it can do that not every
// host of this protocol can (pluginsdk.Host.HasCapability).
type HostInfo struct {
	Version      string   `json:"version"`
	Capabilities []string `json:"capabilities"`
}

// PluginInfo is what the host tells the plugin about itself.
type PluginInfo struct {
	Name    string `json:"name"`
	Dir     string `json:"dir"`
	DataDir string `json:"dataDir"`
	Dev     bool   `json:"dev,omitempty"`
}

// InitializeParams opens the session.
type InitializeParams struct {
	// Protocol is pluginsdk.ProtocolVersion, which the plugin answers with its own.
	Protocol int        `json:"protocol"`
	Host     HostInfo   `json:"host"`
	Plugin   PluginInfo `json:"plugin"`
}

// InitializeResult is the plugin's answer.
type InitializeResult struct {
	Protocol int `json:"protocol"`
}

// SecretKeyParams names one secret.
type SecretKeyParams struct {
	Key string `json:"key"`
}

// SecretSetParams stores a secret.
type SecretSetParams struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// SecretGetResult is secret/get's answer.
type SecretGetResult struct {
	Value string `json:"value,omitempty"`
	Found bool   `json:"found"`
}

// SurfaceVisibility is surface/visibility's params.
type SurfaceVisibility struct {
	Instance string `json:"instance"`
	Visible  bool   `json:"visible"`
}

// ViewUpdateParams is view/update's params.
type ViewUpdateParams struct {
	Instance string `json:"instance"`
	// View is the pluginsdk.Page.
	View json.RawMessage `json:"view"`
}

// ViewUpdateResult answers view/update: the instance's revision.
type ViewUpdateResult struct {
	Version uint64 `json:"version"`
}

// DataWatchRef is a watch.
type DataWatchRef struct {
	Watch string `json:"watch"`
}

// DataValue is one whole value of a resource, or why it cannot be read now: Error, and Code
// beside it. A watch then has the last value as Data, unless the failure is that there is none
// any more (pageapi.ErrorCode.KeepsValue).
type DataValue struct {
	Data  json.RawMessage   `json:"data,omitempty"`
	Error string            `json:"error,omitempty"`
	Code  pageapi.ErrorCode `json:"code,omitempty"`
}
