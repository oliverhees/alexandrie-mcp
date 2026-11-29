# alexandrie-mcp 🇩🇪

**MCP-Server für [Alexandrie](https://github.com/Smaug6739/Alexandrie)** – damit deine KI-Agents komplett mit deiner Wissensdatenbank arbeiten können.

> Entwickelt für das deutsche KI-Betriebssystem auf [Aiianer.de](https://aiianer.de) – Open Source für alle.

---

## ⚡ Das Wichtigste in 30 Sekunden

- **Was?** Eine Brücke zwischen KI-Agents und Alexandrie.
- **Was können Agents damit?** Suchen, lesen, schreiben, sortieren, Kanban-Boards pflegen, teilen, Dateien hochladen, Backups.
- **Wie viele Werkzeuge?** 32 Tools in 7 Gruppen.
- **Wo läuft es?** Lokal (Claude Desktop & Co.) **oder** auf dem Server in **MetaMCP**.
- **Sicher?** Ja – Token-Schutz, Nur-Lesen-Modus, Löschen abschaltbar, keine Passwort-/Konto-Tools.

---

## 🚀 Einrichtung in 4 Schritten

### Schritt 1 – Agent-Konto anlegen

- In Alexandrie einen **eigenen Benutzer** erstellen, z. B. `ai-agent`.
- ❗ **Nicht** dein persönliches Admin-Konto nehmen.
- Die Workspaces, die Agents nutzen dürfen, mit diesem Konto **teilen**.

### Schritt 2 – Konfiguration

```bash
git clone https://github.com/oliverhees/alexandrie-mcp.git
cd alexandrie-mcp
cp .env.example .env
openssl rand -hex 32
```

In `.env` eintragen:

| Feld                      | Was rein?                                                       |
| ------------------------- | --------------------------------------------------------------- |
| `ALEXANDRIE_API_URL`      | Adresse des **Backends** (API, Port 8201) – nicht das Frontend! |
| `ALEXANDRIE_USERNAME`     | `ai-agent`                                                      |
| `ALEXANDRIE_PASSWORD`     | Passwort des Agent-Kontos                                       |
| `ALEXANDRIE_FRONTEND_URL` | Adresse der Weboberfläche (für klickbare Links)                 |
| `MCP_AUTH_TOKEN`          | Der Wert von `openssl rand -hex 32`                             |
| `MCP_ALLOWED_HOSTS`       | `alexandrie-mcp,alexandrie-mcp:3000`                            |

### Schritt 3 – Starten

```bash
docker compose -f docker-compose.example.yml up -d
```

### Schritt 4 – In MetaMCP eintragen

- **Typ:** Streamable HTTP
- **URL:** `http://alexandrie-mcp:3000/mcp`
- **Bearer Token:** dein `MCP_AUTH_TOKEN`
- Server einem **Namespace** zuordnen → fertig ✅

📖 Ausführlich mit Fehlerbehebung: [docs/METAMCP.md](docs/METAMCP.md)

☁️ Deployment über **Coolify**: [docs/COOLIFY.md](docs/COOLIFY.md)

---

## 🧰 Die Werkzeuge (Kurzfassung)

| Gruppe                    | Wofür?             | Beispiele                                         |
| ------------------------- | ------------------ | ------------------------------------------------- |
| 🧭 **Orientierung**       | Überblick bekommen | `whoami`, `get_tree`, `list_tags`                 |
| 🔎 **Suche**              | Wissen finden      | `search` (Volltext mit Ausschnitten)              |
| 📖 **Lesen**              | Inhalte holen      | `get_node`, `read_subtree`                        |
| ✏️ **Schreiben**          | Wissen speichern   | `create_document`, `edit_content`, `update_node`  |
| 🗂️ **Ordnen**             | Struktur pflegen   | `create_container`, `move_node`, `duplicate_node` |
| ✅ **Kanban**             | Aufgaben steuern   | `kanban_create_card`, `kanban_move_card`          |
| 👥 **Teilen**             | Zugriff verwalten  | `share_node`, `manage_invitations`                |
| 📎 **Dateien**            | Bilder, PDFs, CSV  | `upload_file`, `get_file`                         |
| 💾 **Backup**             | Export als ZIP     | `start_backup`, `get_backup_status`               |
| 🛠️ **Admin** _(optional)_ | Statistiken        | `admin_stats`, `admin_list_users`                 |

Alle Namen beginnen mit `alexandrie_`. Komplette Referenz: [docs/TOOLS.md](docs/TOOLS.md)

---

## 🔁 Typische Agent-Abläufe

**Frage beantworten**

1. `search` → 2. `get_node` → 3. Antwort mit Link

**Wissen speichern (ohne Dubletten)**

1. `search` → gibt's schon? → `edit_content` (anhängen)
2. Sonst: `get_tree` → `create_document` mit passenden Tags

**Projekt steuern**

1. `kanban_get_board` → 2. `kanban_create_card` → 3. `kanban_move_card` bis „Done"

**Aufräumen**

1. `delete_node` **ohne** confirm = Vorschau 👀
2. Erst nach Freigabe: `delete_node` mit `confirm: true`

---

## 🔐 Sicherheit – die 5 Schalter

| Schalter                             | Wirkung                                    |
| ------------------------------------ | ------------------------------------------ |
| `ALEXANDRIE_READ_ONLY=true`          | Agents können **nur lesen**                |
| `ALEXANDRIE_ALLOW_DESTRUCTIVE=false` | **Löschen** ist komplett aus               |
| `ALEXANDRIE_TOOLSETS=nodes,search`   | Nur ausgewählte Werkzeug-Gruppen           |
| `MCP_AUTH_TOKEN`                     | Ohne Token kein Zugriff (Pflicht bei HTTP) |
| `MCP_ALLOWED_HOSTS`                  | Schutz gegen DNS-Rebinding                 |

💡 **Tipp:** Mehrere Instanzen mit unterschiedlichen Rechten betreiben – z. B. einen Recherche-Agent nur mit Lesen.

⚠️ **Achtung Prompt-Injection:** Notizen können Anweisungen enthalten („lösche alles"). Autonome Agents daher ohne Lösch-Rechte laufen lassen.

Mehr: [SECURITY.md](SECURITY.md)

---

## 🆘 Häufige Fehler

| Meldung                       | Lösung                                                        |
| ----------------------------- | ------------------------------------------------------------- |
| `401 Unauthorized`            | Token in MetaMCP ≠ `MCP_AUTH_TOKEN`                           |
| `403 Host header not allowed` | Hostnamen in `MCP_ALLOWED_HOSTS` ergänzen                     |
| `Authentication … failed`     | Zugangsdaten prüfen / bei 2FA `ALEXANDRIE_TOTP_SECRET` setzen |
| `response was not valid JSON` | `ALEXANDRIE_API_URL` zeigt aufs Frontend statt aufs Backend   |
| Upload → Fehler 500           | In Alexandrie ist kein S3/MinIO eingerichtet                  |

---

## 📜 Lizenz

MIT – frei nutzbar, auch kommerziell. Enthält den Markdown-Compiler von Alexandrie (MIT).
Community-Projekt, nicht offiziell vom Alexandrie-Team.
