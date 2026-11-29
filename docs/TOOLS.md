# Tool reference & agent workflows

This document explains **which tools exist, why they exist and how agents should combine them**.
The tool set was derived from an analysis of the Alexandrie backend (Go/Gin, `backend/router/routes/*`)
and frontend (Nuxt, `frontend/app/stores/*`, Kanban components) – every tool maps to real API behaviour.

- [Design principles](#design-principles)
- [Alexandrie concepts in 60 seconds](#alexandrie-concepts-in-60-seconds)
- [Tool overview](#tool-overview)
- [Recommended workflows](#recommended-workflows)
- [What is intentionally _not_ exposed](#what-is-intentionally-not-exposed)
- [MCP resources & prompts](#mcp-resources--prompts)

---

## Design principles

1. **Workflow-oriented, not a 1:1 REST mirror.** E.g. `alexandrie_edit_content` performs read → patch → re-render →
   write in one call, `alexandrie_read_subtree` reads a whole workspace at once.
2. **Safe by construction.**
   - Alexandrie's `PUT /nodes/:id` replaces the _entire_ record. All update tools read the current node and merge,
     so agents can never accidentally wipe fields.
   - Optimistic concurrency via `expected_updated_timestamp` protects edits humans made in the meantime.
   - Deletion is recursive and permanent in Alexandrie → `alexandrie_delete_node` defaults to a **dry run**.
   - Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) so clients can ask for confirmation.
3. **Faithful rendering.** Documents created by agents are compiled with Alexandrie's own Markdown pipeline
   (vendored, MIT) – LaTeX, mermaid, containers, task lists, internal links look exactly like in the editor.
4. **Token-efficient output.** Trees are returned as compact outlines; lists contain metadata only; long documents are chunked
   (`offset` / `next_offset`).
5. **Actionable errors.** Errors say what went wrong _and_ what to do next (e.g. list of available headings or columns).

## Alexandrie concepts in 60 seconds

| Concept                                   | Alexandrie term | `role` |
| ----------------------------------------- | --------------- | ------ |
| Shared space for several users            | Team            | 0      |
| Top-level area, can show a Kanban board   | Workspace       | 1      |
| Folder inside a workspace                 | Category        | 2      |
| Markdown page (can contain sub-documents) | Document        | 3      |
| Uploaded file (S3)                        | Resource        | 4      |

- Everything is a **node** with a `parent_id`; ids are 64-bit snowflakes (**strings**).
- **Visibility**: `private` (1), `draft` (2), `published` (3 – readable via public link `/doc/<id>`).
- **Kanban**: stored in `metadata.kanban` of a container; its direct child documents are the cards.
- **Permissions** per user and node: `read`, `write`, `admin` (+ owner). Invitation codes grant a level to anyone with an account.
- **Auth**: cookie session (no API keys) → the MCP server logs in with a service account and refreshes automatically.

## Tool overview

Legend: 📖 read-only · ✏️ write · ⚠️ destructive (hidden when `ALEXANDRIE_READ_ONLY=true` / `ALEXANDRIE_ALLOW_DESTRUCTIVE=false`)

### Toolset `nodes` – orientation, reading, writing

| Tool                          |     | Purpose                                                                                                                                    |
| ----------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `alexandrie_whoami`           | 📖  | Service account + enabled capabilities. Call once at the start.                                                                            |
| `alexandrie_get_tree`         | 📖  | Hierarchy as indented outline (`root_id`, `max_depth`, include docs/files/shared).                                                         |
| `alexandrie_list_nodes`       | 📖  | Filter by role, parent (`root`), tag, name, visibility, pinned; sort by updated/created/name; paginated.                                   |
| `alexandrie_get_node`         | 📖  | Full node: Markdown or HTML, outline, permissions, links, `updated_timestamp`; chunked reading.                                            |
| `alexandrie_get_breadcrumbs`  | 📖  | Path to the root + direct children.                                                                                                        |
| `alexandrie_list_tags`        | 📖  | Tag taxonomy with counts – reuse tags instead of inventing new ones.                                                                       |
| `alexandrie_read_subtree`     | 📖  | Content of all documents below a node in one call (bounded).                                                                               |
| `alexandrie_create_document`  | ✏️  | New Markdown document (parent, tags, visibility, theme, optional Kanban column).                                                           |
| `alexandrie_create_container` | ✏️  | New workspace / category / team.                                                                                                           |
| `alexandrie_update_node`      | ✏️  | Rename, description, tags (set/add/remove), publish, pin, theme, icon, color, full content replace.                                        |
| `alexandrie_edit_content`     | ✏️  | Atomic surgical edits: `append`, `prepend`, `replace` (exact, count-checked), `insert_after_heading`, `replace_section`, `delete_section`. |
| `alexandrie_move_node`        | ✏️  | Move node/subtree (cycle-safe).                                                                                                            |
| `alexandrie_duplicate_node`   | ✏️  | Copy a node (templates).                                                                                                                   |
| `alexandrie_delete_node`      | ⚠️  | Recursive delete with dry-run preview; needs `confirm=true`.                                                                               |

### Toolset `search`

| Tool                |     | Purpose                                                                                           |
| ------------------- | --- | ------------------------------------------------------------------------------------------------- |
| `alexandrie_search` | 📖  | MySQL full-text search with relevance + snippets; `scope_id` limits to a subtree, `roles` filter. |

### Toolset `kanban`

| Tool                               |     | Purpose                                                          |
| ---------------------------------- | --- | ---------------------------------------------------------------- |
| `alexandrie_kanban_get_board`      | 📖  | Columns with cards and assignees.                                |
| `alexandrie_kanban_create_card`    | ✏️  | New task document directly in a column.                          |
| `alexandrie_kanban_move_card`      | ✏️  | Move card by column id **or title**.                             |
| `alexandrie_kanban_manage_columns` | ✏️  | add / rename / recolor / reorder / delete (cards are relocated). |
| `alexandrie_kanban_assign`         | ✏️  | Assign/unassign a user (id or username).                         |

### Toolset `sharing`

| Tool                            |     | Purpose                                  |
| ------------------------------- | --- | ---------------------------------------- |
| `alexandrie_find_user`          | 📖  | Resolve username/e-mail → user id.       |
| `alexandrie_list_permissions`   | 📖  | Who has access (optionally inherited).   |
| `alexandrie_share_node`         | ✏️  | Grant `read`/`write`/`admin` to a user.  |
| `alexandrie_update_permission`  | ✏️  | Change a level.                          |
| `alexandrie_revoke_permission`  | ⚠️  | Remove access (`confirm: true`).         |
| `alexandrie_manage_invitations` | ✏️  | List / create / delete invitation codes. |
| `alexandrie_join_invitation`    | ✏️  | Join a node via code.                    |

### Toolset `resources` – files

| Tool                     |     | Purpose                                                                                                  |
| ------------------------ | --- | -------------------------------------------------------------------------------------------------------- |
| `alexandrie_upload_file` | ✏️  | Upload base64/text file (MIME allow-list, size limit, filename sanitizing). Returns embeddable Markdown. |
| `alexandrie_get_file`    | 📖  | File metadata + URL; text/CSV can be downloaded as text.                                                 |

### Toolset `backup`

| Tool                           |     | Purpose                            |
| ------------------------------ | --- | ---------------------------------- |
| `alexandrie_start_backup`      | ✏️  | Async ZIP export of the account.   |
| `alexandrie_get_backup_status` | 📖  | Progress + temporary download URL. |
| `alexandrie_cancel_backup`     | ✏️  | Cancel a running backup.           |

### Toolset `admin` (opt-in, requires an admin service account)

| Tool                          |     | Purpose                                         |
| ----------------------------- | --- | ----------------------------------------------- |
| `alexandrie_admin_stats`      | 📖  | Instance statistics (overview / users / nodes). |
| `alexandrie_admin_list_users` | 📖  | All accounts, filterable.                       |

## Recommended workflows

### 1. Orientation (every new conversation)

```
alexandrie_whoami → alexandrie_get_tree (max_depth 2-3) → alexandrie_list_tags
```

### 2. Answer a question from the knowledge base (RAG)

```
alexandrie_search (2-3 phrasings) → alexandrie_get_node (top hits) → answer with links (app_url)
```

For "summarize everything about project X": `alexandrie_read_subtree(root_id=<workspace>)`.

### 3. Save research / meeting notes without duplicates

```
alexandrie_search(topic)
 ├─ hit  → alexandrie_get_node → alexandrie_edit_content(append / replace_section, expected_updated_timestamp)
 └─ none → alexandrie_get_tree → alexandrie_create_document(parent_id, tags from list_tags)
```

### 4. Daily journal / log

```
alexandrie_list_nodes(name_contains="2026-11", parent_id=<Journal>) → create or
alexandrie_edit_content(insert_after_heading "Log", text "- 14:05 deployed v1.2")
```

### 5. Project management with Kanban

```
alexandrie_kanban_get_board → alexandrie_kanban_create_card(column "To Do")
→ alexandrie_kanban_move_card("In Progress") → alexandrie_edit_content(card, append results)
→ alexandrie_kanban_move_card("Done")
```

### 6. Publish a document

```
alexandrie_update_node(id, visibility="published") → share public_url
```

### 7. Reorganize

```
alexandrie_get_tree → alexandrie_create_container(category) → alexandrie_move_node (n×)
→ alexandrie_update_node(add_tags/remove_tags)
```

### 8. Clean up safely

```
alexandrie_delete_node(id)            # dry run: shows what would be removed
alexandrie_delete_node(id, confirm)   # only after the user agreed
```

## What is intentionally _not_ exposed

| Alexandrie feature                                                        | Reason                                                                                 |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Login, password change/reset, 2FA setup, OIDC linking, session management | Account security belongs to humans; an agent must never be able to lock the owner out. |
| User creation / deletion / role changes                                   | Privilege escalation risk. Admin tools are read-only.                                  |
| User settings, avatar                                                     | No agent use case.                                                                     |
| Public (unauthenticated) node endpoint                                    | Agents read through the authenticated account; public links are returned as URLs.      |

## MCP resources & prompts

- Resource `alexandrie://tree` – the knowledge base outline.
- Resource template `alexandrie://node/{id}` – document Markdown with YAML front matter (lists the 200 most recently updated documents).
- Prompt `alexandrie_ask_knowledge_base` – cited Q&A over the knowledge base.
- Prompt `alexandrie_save_to_knowledge_base` – store information in the right place, no duplicates.
- Prompt `alexandrie_kanban_standup` – board summary with next steps.
