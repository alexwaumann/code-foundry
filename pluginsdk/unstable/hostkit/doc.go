// Package hostkit is what a host of plugins shares with the SDK: the connection, the names of the
// protocol's methods and those of its messages that no author sees, and the rules that the app
// and the SDK have to judge alike. The app hosts plugins, and so does the fake of plugintest.
//
// It is outside the compatibility promise, as is everything below pluginsdk/unstable. Any
// release of the module, also a patch, may change or remove a Go name here, because the app and
// the SDK change together and nobody else calls them. Do not import it in a plugin: what a
// plugin needs is in pluginsdk, and a plugin written without the SDK has the protocol, whose
// method names and members do keep the promise (reference/protocol.md of the plugin skill).
//
// It is in this module, and not in the app's internal/, because pluginsdk and plugintest are
// built on it, and a module cannot import the app that imports it.
package hostkit
