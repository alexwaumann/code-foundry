/** The calls of the plugin SDK that are on their way out (pluginsdk.Removals). */
export const REMOVALS = [
  {
    symbols: ["Host.SetFlag", "Host.Flags", "Flag", "FlagResult", "FlagAttention", "FlagError", "FlagNone", "MethodThreadSetFlag", "InitializeParams.Flags", "plugintest.Options.Flags", "plugintest.Host.Flags"],
    method: "thread/setFlag",
    replacement: "Host.Notify",
    hint: "post a notification naming the thread (ThreadID) under a key of your own, level warning or error; WithdrawNotification(key) when the condition ends; never post again what the user dismissed",
    stage: "deprecated",
    deprecated: "2026-11-16",
  },
];
