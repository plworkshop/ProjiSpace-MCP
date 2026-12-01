<p align="center">
  <img src="assets/projispace.png" width="88" height="88" alt="ProjiSpace icon" />
</p>
<h1 align="center">ProjiSpace MCP</h1>
<p align="center">Find projects, plan your day and save briefs and references from your AI agent.</p>
<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#connect-your-agent">Connect your agent</a> ·
  <a href="README.ru.md">Русская версия</a> ·
  <a href="https://github.com/plworkshop/ProjiSpace">ProjiSpace desktop</a>
</p>

ProjiSpace MCP connects the desktop workspace to **LM Studio Bionic, Codex, Claude Desktop, Cursor and GitHub Copilot**. Your client starts the server on the same computer as ProjiSpace. Use a model with tool calling to read the workspace and, with `--write`, save changes back to it.

> “What should I work on today in ProjiSpace? Show me the next option if I say next.”

## Quick start

Install Node.js 24.14 or later. Clone or download this repository and run the following commands from its root.

```sh
npm ci
npm run demo
npm run --silent config -- --demo
```

The last command prints the settings for a demo workspace with fictional data. Add the `projispace` entry to your client and reload its tools. Ask **“Use ProjiSpace to list my projects.”** You should see **Atlas Studio** and **Лендинг Atlas**.

For your own workspace, open ProjiSpace once, then generate the configuration with `npm run --silent config`. Windows and macOS use the active ProjiSpace profile, including a storage folder selected in the app. For a custom folder or a workspace on another supported Node platform, use `npm run --silent config -- --data-dir "/absolute/path/to/data"`. The folder needs to contain `sidequest.sqlite`.

The default connection exposes **7 read tools**. Add `--write` to the server arguments, or generate a new configuration with `npm run --silent config -- --write`, to enable all **16 tools**. Keep `--demo` when trying writes on sample data. Reopen the desktop workspace to refresh changes made by the MCP server.

## Connect your agent

| Client | Setup |
| --- | --- |
| **LM Studio** | Open **Program → Install → Edit mcp.json**. Paste or merge the generated `mcpServers.projispace` entry. Enable the tools in the chat and select a model with tool support. [LM Studio MCP guide](https://lmstudio.ai/docs/app/mcp) |
| **Bionic by LM Studio** | Open **Settings → MCP → Add custom MCP → On this computer**. Put `command` in **Command**. Turn on **Show advanced options** and enter each value from `args` as its own row in **Arguments**. [Local Bionic setup example](https://lmstudio.ai/ceveyne/analyse-image/files/README_MCP.md) |
| **Claude Desktop or Cursor** | Add the generated entry under `mcpServers` in the client's local MCP configuration. [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) · [Cursor](https://cursor.com/docs/context/mcp) |
| **GitHub Copilot in VS Code** | In **Chat: Open Customizations → MCP Servers → Add Server**, choose **Command (stdio)** and enter the command and arguments printed by the helper. [VS Code setup](https://code.visualstudio.com/docs/agent-customization/mcp-servers) |
| **Other MCP clients** | Choose **stdio** and use the generated executable and arguments. The server follows MCP tool discovery and calls over a local process. |

For **Codex**, use one of these commands from the repository root. Add `--write` at the end to enable writes. For an existing Codex server named `projispace`, choose a different name if you want to keep both configurations. [Codex MCP guide](https://learn.chatgpt.com/docs/extend/mcp)

**Windows PowerShell**

```powershell
codex mcp add projispace -- (Get-Command node).Source (Resolve-Path ./src/server.mjs).Path
```

**macOS**

```sh
codex mcp add projispace -- "$(command -v node)" "$PWD/src/server.mjs"
```

Open a new local chat after adding the server.

**Optional for ChatGPT on the web.** Secure MCP Tunnel can connect a local server as a private custom MCP, subject to plan and workspace permissions. Full read/write access is available on Business and Enterprise/Edu. Pro supports read/fetch access. [ChatGPT plan and permission requirements](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)

## Tools

| Workflow | Tools |
| --- | --- |
| Find projects and choose today's work | `list_projects`, `get_project`, `pick_project_for_today` |
| Review the calendar | `list_agenda` |
| Find saved links, clips and photos | `list_references`, `search_workspace_references`, `search_reference_images` |
| Create and organize projects | `create_project`, `set_project_status`, `update_project_details` |
| Save a brief, dates or a batch of milestones | `update_project_brief`, `add_plan_entry`, `update_plan_entry`, `add_project_milestones` |
| Save links and attach photos | `save_reference`, `save_reference_images` |

Try “Find the typography reference I saved”, “Pin Atlas Studio and change its category to Brand design” or “Add the kickoff review, wireframe review and handoff to Atlas Studio on December 2, 5 and 9”.

## Data and permissions

ProjiSpace MCP runs on your computer and reads your local SQLite database. Your MCP client receives the results of tool calls. If it uses a cloud model, project data returned by the tools may be sent to that model provider. For sensitive projects, choose a local model and only share data you are authorized to share.

Photo searches send the requested keywords to Wikimedia Commons. Downloaded images and their source links are saved to the selected project.

The config generator prints paths for your computer. Paste its output into your MCP client settings and keep those settings local.

## Compatibility and development

Run `npm test` to check tool discovery, generated client configuration, project updates and photo attachments with temporary workspaces. Compatibility was checked on Windows with workspaces created by ProjiSpace 1.0.0 and 1.2.2. The GitHub Actions workflow is configured for Windows, macOS and Linux.

Licensed under [GPL-3.0-only](LICENSE), matching ProjiSpace. See [SECURITY.md](SECURITY.md) for vulnerability reporting.
