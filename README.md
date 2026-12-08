# Prompt Categories (SillyTavern)

Collapsible dropdown groups for the Chat Completion prompt list.
Visual only: never edits, renames, reorders or toggles prompts.

Any prompt whose name starts with `===` (or ━━━ / --- / ———) becomes a category header.
Prompts under it, up to the next header, fold inside it. Tap a category title to open/close (the pencil still edits it).

## Install
Folder name: `prompt-categories`
- Per-user (recommended): SillyTavern/data/<your-user>/extensions/prompt-categories/
  (default user: data/default-user/extensions/prompt-categories/)
- Or all users: SillyTavern/public/scripts/extensions/third-party/prompt-categories/
Restart / hard-refresh SillyTavern. Settings are under Extensions > Prompt Categories.

## Works with
Mean_Hybrid_v5_9_5_categories_v3.json (headers like `========= ⚙️ Core =========`) and older `=== ⚙️ 1 Core` headers.
Header text is shown clean (equals signs hidden); real prompt names are never changed.

## 1.1.0
Fixed the squashed/broken rows: the arrow and count now live inside the name cell instead of adding a 4th item to SillyTavern's row grid.

## 1.1.1
Fixed freezing when dragging / adding prompts: the extension no longer touches the list while a row is mid-drag, re-applies after the drop, and backs off if anything loops.
Tip: to move a prompt into a category, drop it right under that category's header (works even when it is closed).
