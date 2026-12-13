-- Explicit service use applies to one saved key and installation source.
-- No credential material, URL path, query or response belongs in SQLite.
CREATE TABLE plugin_credential_services (
    plugin TEXT NOT NULL,
    key TEXT NOT NULL,
    source TEXT NOT NULL,
    origin TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    PRIMARY KEY (plugin, key),
    FOREIGN KEY (plugin, key) REFERENCES plugin_secrets(plugin, key) ON DELETE CASCADE
) STRICT;
