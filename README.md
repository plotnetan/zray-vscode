# Zray for ABAP (VS Code)

> **Not an SAP product.** This extension is independent: it is not made, endorsed or supported by SAP SE, and has no
> legal or business relationship with SAP. See [Trademarks and independence](#trademarks-and-independence).

Zray's ABAP findings, fixes and views in VS Code:

- **Beside SAP's [ABAP Development Tools for VS Code](https://marketplace.visualstudio.com/items?itemName=SAPSE.adt-vscode)**
  (companion mode): Zray adds its findings, their fixes and its hover to SAP's documents. SAP's extension keeps
  everything else: navigation, completion, the outline, saving, activation, ATC. Zray never saves or activates, and
  never fixes on save (the first edit of an object locks it in SAP).
- **On folders** (abapGit repositories, `zray sap pull` folders): the full Zray language server, as in Zed.

## Findings across objects

Each object's own findings work at once. For the findings that need the rest of the system (where used, dead code,
call chains, clones), run **Zray: Download the system's code** once:

- The system comes from SAP's destination (`~/.adtls/destinations.json`). The ADT address is found from its
  application server and system number, and asked only when no port answers.
- Your password is asked once, checked, and kept by Zray in the operating system's credential store.
- The customer code (`Z*`, `Y*`) is read with Zray's extraction. It installs its read classes (`ZCL_FETCHER_*`) as
  local objects (`$TMP`). **Development systems only, never production.**
- The code is kept on this computer, a folder per system and client (`zray.cacheDir`).
- **Zray: Refetch** later asks: delta (the code and the object list) or full.

### From a company's zray server

With a company `zray serve`, set `zray.server.url` and `zray.server.landscape` (and `zray.server.systems` when a SAP
system is not the landscape's `DEV`), then **Zray: Set the zray server's access token** (a token from the server's
`/web/tokens`, kept in VS Code's secret storage). The code and the server's analysis come from its store
(`zray server-pull`): nothing is installed in SAP and no SAP password is asked. Download and Refetch pull; the
language server pulls again every 30 minutes and shows the server's runtime card (dumps, jobs, usage in production)
in the hover.

## Views

- **Zray › Findings**: Zray's findings and SAP's ATC results of the open documents, worst first.
- **Zray's viewer** (paid editions), beside the code, from the editor's context menu or the command palette: the
  object page, the class diagram (UML), where used, the dependency graph, and the saved runs with the quality gate
  (`zray view --embed`: on 127.0.0.1 only, read only).
- **Request gate** (with a zray server): **Zray: Show the request gate verdicts** lists the verdicts of the
  landscape's released requests; one opens on the server's page.
- **Production badge** in the status bar while an object of a production system is open (`zray.productionSystems`,
  or the zray server's `PRD` system).
- **MCP**: VS Code's agent gets Zray's MCP server (`zray mcp`) on the downloaded system or the open folder.

## Settings

| Setting | |
|---|---|
| `zray.binary.path` | the zray binary; empty: `zray` on the PATH, else downloaded from `zray.manifestUrl` and checked against its SHA-256 |
| `zray.manifestUrl` | the release manifest (a company may name its own); empty: never download |
| `zray.cacheDir` | where the downloaded systems are kept |
| `zray.companion.enabled` | findings on SAP's documents |
| `zray.findings.showAtc` | ATC results in the findings view |
| `zray.server.url`, `.landscape`, `.system`, `.systems` | a company's zray server as the source of the code |
| `zray.productionSystems` | SAP system IDs that get the production badge |
| `zray.lsp` | options of `zray lsp` (minSeverity, rules, release, server, ...) |

Zray's rules follow your Zray license (editions as in Zray); the extension and companion mode are free.

## Trademarks and independence

Zray and this extension are independent products. They are not part of SAP, and are not developed, sponsored,
endorsed, certified or supported by SAP SE or its affiliates; there is no legal, contractual or business relationship
between Zray and SAP. SAP's ABAP Development Tools for VS Code is SAP's own product, installed and licensed
separately under SAP's terms; this extension only works beside it through VS Code's public extension API.

SAP, ABAP and the other SAP product names mentioned here are trademarks or registered trademarks of SAP SE (or an SAP
affiliate company) in Germany and other countries. They are used only to describe what this extension works with.

## Development

```
npm install
npm test                 # unit tests (node --test)
npm run test:vscode      # end to end in VS Code: needs the Zray repository beside this one (target/debug/zray)
                         # VSCODE_EXE=<Code.exe> to use an installed VS Code
npm run package          # zray-<version>.vsix
```

The end-to-end test serves an `abap:` file system with SAP's layout itself: it runs without SAP's extension or a SAP
system, and drives VS Code only through its API.
