# Zray for ABAP (VS Code)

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

With a company `zray serve`, set its address in `zray.lsp` (`"server": { "url": ..., "landscape": ... }`): the code
comes from its store, nothing is installed in SAP.

## Views

- **Zray › Findings**: Zray's findings and SAP's ATC results of the open documents, worst first.
- **MCP**: VS Code's agent gets Zray's MCP server (`zray mcp`) on the downloaded system or the open folder.

## Settings

| Setting | |
|---|---|
| `zray.binary.path` | the zray binary; empty: `zray` on the PATH, else downloaded from `zray.manifestUrl` and checked against its SHA-256 |
| `zray.manifestUrl` | the release manifest (a company may name its own); empty: never download |
| `zray.cacheDir` | where the downloaded systems are kept |
| `zray.companion.enabled` | findings on SAP's documents |
| `zray.findings.showAtc` | ATC results in the findings view |
| `zray.lsp` | options of `zray lsp` (minSeverity, rules, release, server, ...) |

Zray's rules follow your Zray license (editions as in Zray); the extension and companion mode are free.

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
