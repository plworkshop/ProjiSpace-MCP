# Security

Report vulnerabilities privately through GitHub's **Report a vulnerability** feature when enabled. Please omit workspace databases, project content, credentials and local profile paths. Include the connector version and steps using the demo workspace.

The connector uses local stdio and opens one workspace. Its default launch opens SQLite read-only. `--write` enables project, calendar and reference changes for that workspace. Use the MCP client's approval controls when sharing a model or client configuration.

Photo searches and attachments contact Wikimedia Commons. Project data included in MCP responses is available to the connected client and whatever model it uses. Choose a local model if you want inference on your computer. Read access to an active SQLite workspace may also require access to its WAL and shared-memory sidecar files.
