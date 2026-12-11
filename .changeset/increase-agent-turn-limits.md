---
'@swirls/shuttle': patch
---

Speed up coding and app scaffolding sessions:

- Increase coding agent turn limits (`worker` 60 -> 300, `reviewer` 200 -> 400, `conductor` 500 -> 1000) and lower proactive context compaction to 90k input tokens for safer 128k-context headroom.
- Skip `shuttle-lsp` diagnostics on non-code files and directories without a project root marker, lower LSP wait timeout to 2.5s, and avoid attaching Linux `inotify` watches inside `node_modules` and framework build outputs.
- Exclude `.output/`, `.vinxi/`, `.tanstack/`, `.nitro/`, `.vite/`, `.vercel/`, and `dist/` in `NEVER_WORK`, `stackStatus`, `sealLayer`, `changeset`, and `listFiles`, lift the 32 KiB output cap for internal git/workspace reads, and debounce `invalidateWorktree` in the UI.
- Update conductor and worker prompts for Debian/Bun sandboxes and coarse, parallel-batched delegation.
