// Package pluginsdk is the Go SDK for Code Foundry plugins.
//
// A plugin is a separate executable the daemon starts from the plugin's package
// directory (~/.code-foundry/plugins/<name>, with a plugin.json manifest). The daemon and
// the plugin speak newline-delimited JSON-RPC 2.0 over the plugin's stdin and stdout:
// one JSON object per line, UTF-8, no Content-Length headers. stdout carries the
// protocol only; logs go to stderr or through Host.Log.
//
// The smallest plugin:
//
//	func main() {
//		err := pluginsdk.Serve(pluginsdk.Plugin{
//			Commands: map[string]pluginsdk.CommandFunc{
//				"greet": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
//					return pluginsdk.CommandResult{Message: "hello"}, nil
//				},
//			},
//		})
//		if err != nil {
//			log.Fatal(err)
//		}
//	}
//
// with a manifest declaring the command:
//
//	{"name": "hello", "version": "0.1.0", "protocol": 2, "exec": ["bin/hello"],
//	 "commands": [{"name": "greet", "title": "Greet"}]}
//
// The package has no dependencies outside the standard library, so a plugin repository
// imports it without the daemon's dependency graph. Beside it are pageapi (the app's data, for
// Read and Watch), plugintest (a fake host for unit tests) and cmd/pluginpack (a command that
// makes release tarballs, checksums and registry entries).
//
// # What stays
//
// The module follows semantic versioning, and one major version of it is for one version of the
// protocol: v1 for ProtocolVersion 2. From v1.0.0 on, a plugin that builds with a version of the
// module builds with every later one of the same major version, and does the same. That holds
// for what pluginsdk, plugintest and pageapi export (pageapi says what it is for its operations),
// for pluginpack's flags and files, and for the plugin on the wire. A name can come: a constant,
// a method of Host, a field of a struct. So write the fields' names in a struct literal, and have a
// default for a word that you do not know, since the host may be newer than the module.
//
// Everything below pluginsdk/unstable is outside of this. It is what the app and the SDK share,
// any release may change it, and no plugin has a use for it. One name of it is under the promise,
// because pluginsdk has it: Error.
//
// The files in api/ are the list of what is promised, and the module's tests hold it to them.
//
// A surface is an HTML page of the package, which the manifest names. Its executable
// publishes what the page shows with Host.UpdatePage and answers its actions and requests.
//
// Every Code Foundry thread has the code-foundry-plugin skill, which documents the
// manifest, the protocol, pages, the host API, testing and publishing for
// plugin authors (its reference files are written by the daemon at start, beside the
// skill); it and this documentation are all a plugin author needs.
//
// The module needs Go 1.24 or newer and nothing outside the standard library:
//
//	go get github.com/alexwaumann/code-foundry/pluginsdk@vX.Y.Z
//
// (its release tags are pluginsdk/vX.Y.Z; @<commit> pins a commit between releases).
package pluginsdk
