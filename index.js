/**
 * SillyTavern Prompt Categories & Prompt Box (v2.0.0)
 * ============================================================================
 * Drop-in UI extension for SillyTavern's Chat Completion Prompt Manager.
 *
 * Features:
 *   1. Lumiverse-style Collapsible Categories:
 *      - Automatically groups prompts under separator headers (===, ---, ###, 📂, 📁).
 *      - Click a category header or chevron to expand/collapse (saved per preset).
 *      - Shows active/total prompt count badge per category.
 *      - One-click Eye button to enable/disable all toggles inside a category.
 *      - Drag a category handle (or use ▲/▼ buttons) to reorder the entire category
 *        together with all of its child prompts.
 *      - "+ Category" button to create a new category header directly.
 *      - Live search filter, Expand All, and Collapse All buttons.
 *
 *   2. Prompt Box (Stash & Unbox across Presets):
 *      - Click the 📦 icon on any individual toggle OR any category header to stash
 *        its full prompt data (name, content, role, depth, order, triggers, enabled).
 *      - Switch to any other Chat Completion preset, open "📦 Box", and click
 *        "Unbox" (moves it in), "+Copy" (unboxes & keeps a copy), or "Unbox All".
 *      - Optional "Cut on Box" toggle to automatically remove from source preset.
 *
 * Installation path (pick one):
 *   - User-scoped (ST 1.12+): SillyTavern/data/default-user/extensions/st-prompt-categories/index.js
 *   - Global (all users):     SillyTavern/public/scripts/extensions/third-party/st-prompt-categories/index.js
 */
(function () {
    'use strict';

    const MODULE_NAME = 'st_prompt_categories';
    const VERSION = '2.0.0';

    const CONTAINER_SELECTOR = '#completion_prompt_manager';
    const LIST_SELECTOR = '#completion_prompt_manager_list';
    const PROMPT_SELECTOR = 'li.completion_prompt_manager_prompt:not(.completion_prompt_manager_list_head)';
    const PRESET_SELECT_SELECTOR = '#settings_preset_openai';

    const DEFAULT_SETTINGS = {
        enabled: true,
        // Matches ===, ---, ###, ━━, ──, 📂, 📁 at the start of a prompt name
        headerPattern: '^(?:={3,}|-{3,}|#{2,}|━{2,}|─{2,}|📂|📁)',
        collapseByDefault: false,
        showMoveButtons: true,
        cutOnBox: false,
        collapsedByPreset: {},
        boxedItems: [],
    };

    let settings = null;
    let containerObserver = null;
    let renderTimer = null;
    let isApplying = false;
    let searchQuery = '';
    let boxPanelOpen = false;
    let dragContext = null;

    /* ========================================================================
       SILLYTAVERN CONTEXT & PERSISTENT SETTINGS
       ======================================================================== */

    function getContextSafe() {
        try {
            return window.SillyTavern?.getContext?.() || null;
        } catch {
            return null;
        }
    }

    function getOaiSettings() {
        const ctx = getContextSafe();
        return ctx?.chatCompletionSettings || null;
    }

    function loadSettings() {
        const ctx = getContextSafe();
        let saved = {};

        try {
            const localRaw = localStorage.getItem(MODULE_NAME);
            if (localRaw) saved = JSON.parse(localRaw);
        } catch {
            // Ignore malformed localStorage
        }

        if (ctx && ctx.extensionSettings) {
            const extSaved = ctx.extensionSettings[MODULE_NAME] || {};
            settings = Object.assign(structuredClone(DEFAULT_SETTINGS), saved, extSaved);
            ctx.extensionSettings[MODULE_NAME] = settings;
        } else {
            settings = Object.assign(structuredClone(DEFAULT_SETTINGS), saved);
        }

        if (!Array.isArray(settings.boxedItems)) settings.boxedItems = [];
        if (!settings.collapsedByPreset || typeof settings.collapsedByPreset !== 'object') {
            settings.collapsedByPreset = {};
        }
    }

    function saveSettings() {
        const ctx = getContextSafe();
        if (ctx && ctx.extensionSettings) {
            ctx.extensionSettings[MODULE_NAME] = settings;
            ctx.saveSettingsDebounced?.();
        }
        try {
            localStorage.setItem(MODULE_NAME, JSON.stringify(settings));
        } catch {
            // Ignore storage quota errors
        }
    }

    function notify(message, type = 'info') {
        try {
            if (window.toastr && typeof window.toastr[type] === 'function') {
                window.toastr[type](message, 'Prompt Categories');
                return;
            }
        } catch {
            // Fallback to console
        }
        console.log(`[ST Prompt Categories] ${message}`);
    }

    function getCurrentPresetKey() {
        const sel = document.querySelector(PRESET_SELECT_SELECTOR);
        if (sel && sel.selectedOptions && sel.selectedOptions[0]) {
            return sel.selectedOptions[0].textContent.trim() || 'default';
        }
        return 'default';
    }

    function getCollapsedMap() {
        const key = getCurrentPresetKey();
        if (!settings.collapsedByPreset[key]) {
            settings.collapsedByPreset[key] = {};
        }
        return settings.collapsedByPreset[key];
    }

    /* ========================================================================
       DOM HELPERS FOR SILLYTAVERN PROMPT MANAGER
       ======================================================================== */

    function getPromptId(li) {
        return li.getAttribute('data-pm-identifier') || getPromptName(li);
    }

    function getPromptName(li) {
        const link = li.querySelector('.completion_prompt_manager_prompt_name a.prompt-manager-inspect-action');
        if (link) return link.textContent.trim();

        const nameContainer = li.querySelector('.completion_prompt_manager_prompt_name');
        if (!nameContainer) return '';

        // Exclude our injected chevron/badge text if already decorated
        const clone = nameContainer.cloneNode(true);
        clone.querySelectorAll('.stpc-chevron, .stpc-count-badge').forEach((n) => n.remove());
        return clone.textContent.trim();
    }

    function isPromptEnabled(li) {
        if (li.classList.contains('completion_prompt_manager_prompt_disabled')) return false;
        const toggle = li.querySelector('.prompt-manager-toggle-action');
        if (toggle) {
            if (toggle.classList.contains('fa-toggle-off')) return false;
            if (toggle.classList.contains('fa-toggle-on')) return true;
        }
        return true;
    }

    function isCategoryHeader(li) {
        const name = getPromptName(li);
        if (!name) return false;
        try {
            const regex = new RegExp(settings.headerPattern, 'i');
            return regex.test(name);
        } catch {
            return /^(?:={3,}|-{3,}|#{2,})/.test(name);
        }
    }

    function parseGroups(listEl) {
        const items = Array.from(listEl.querySelectorAll(PROMPT_SELECTOR));
        const groups = [];
        let currentGroup = null;

        for (const li of items) {
            if (isCategoryHeader(li)) {
                currentGroup = {
                    id: getPromptId(li),
                    header: li,
                    children: [],
                };
                groups.push(currentGroup);
            } else if (currentGroup) {
                currentGroup.children.push(li);
            }
        }
        return { items, groups };
    }

    /* ========================================================================
       INJECTED STYLES (MOBILE-FRIENDLY LUMIVERSE DARK LOOK)
       ======================================================================== */

    function injectStyles() {
        if (document.getElementById('stpc-styles')) return;
        const style = document.createElement('style');
        style.id = 'stpc-styles';
        style.textContent = `
            #stpc-toolbar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 5px;
                padding: 7px 8px;
                margin: 6px 0;
                background: var(--SmartThemeBlurTintColor, rgba(20, 22, 28, 0.72));
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.14));
                border-radius: 8px;
            }
            #stpc-toolbar .stpc-search {
                flex: 1 1 120px;
                min-width: 110px;
                height: 28px;
                padding: 2px 8px;
                font-size: 0.84em;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.18));
                background: rgba(0, 0, 0, 0.35);
                color: inherit;
                outline: none;
            }
            #stpc-toolbar .stpc-search:focus {
                border-color: rgba(167, 139, 250, 0.7);
            }
            .stpc-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
                height: 28px;
                padding: 0 8px;
                font-size: 0.78em;
                font-weight: 600;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.18));
                background: rgba(255, 255, 255, 0.06);
                color: inherit;
                cursor: pointer;
                white-space: nowrap;
                transition: background 0.15s ease, border-color 0.15s ease;
            }
            .stpc-btn:hover {
                background: rgba(255, 255, 255, 0.15);
            }
            .stpc-btn-accent {
                background: rgba(167, 139, 250, 0.22);
                border-color: rgba(167, 139, 250, 0.55);
            }
            .stpc-btn-accent:hover {
                background: rgba(167, 139, 250, 0.34);
            }

            /* Add Category Drawer */
            #stpc-add-bar {
                display: none;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px;
                padding: 7px 8px;
                margin-bottom: 6px;
                background: rgba(167, 139, 250, 0.09);
                border: 1px solid rgba(167, 139, 250, 0.38);
                border-radius: 8px;
            }
            #stpc-add-bar.open {
                display: flex;
            }
            #stpc-add-bar input {
                flex: 1 1 140px;
                height: 28px;
                padding: 2px 8px;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
                background: rgba(0, 0, 0, 0.35);
                color: inherit;
                font-size: 0.84em;
            }

            /* Prompt Box Panel */
            #stpc-box-panel {
                display: none;
                flex-direction: column;
                gap: 7px;
                padding: 9px 10px;
                margin-bottom: 6px;
                background: rgba(167, 139, 250, 0.08);
                border: 1px solid rgba(167, 139, 250, 0.42);
                border-radius: 8px;
            }
            #stpc-box-panel.open {
                display: flex;
            }
            .stpc-box-header {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                font-size: 0.84em;
                font-weight: 700;
            }
            .stpc-box-options {
                display: flex;
                align-items: center;
                gap: 6px;
                font-size: 0.78em;
                opacity: 0.85;
            }
            .stpc-box-items {
                display: flex;
                flex-direction: column;
                gap: 5px;
                max-height: 220px;
                overflow-y: auto;
            }
            .stpc-box-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                padding: 6px 8px;
                border-radius: 6px;
                background: rgba(0, 0, 0, 0.3);
                border: 1px solid rgba(255, 255, 255, 0.11);
                font-size: 0.82em;
            }
            .stpc-box-item-info {
                flex: 1;
                min-width: 0;
            }
            .stpc-box-item-name {
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .stpc-box-item-meta {
                font-size: 0.8em;
                opacity: 0.7;
            }
            .stpc-box-badge {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 17px;
                height: 17px;
                padding: 0 5px;
                border-radius: 99px;
                background: rgba(167, 139, 250, 0.9);
                color: #111;
                font-size: 0.76em;
                font-weight: 700;
            }
            .stpc-box-badge.empty {
                background: rgba(255, 255, 255, 0.14);
                color: inherit;
            }

            /* Category Header Row */
            ${LIST_SELECTOR} li.stpc-category-header {
                margin-top: 6px !important;
                border-radius: 9px !important;
                border: 1px solid rgba(167, 139, 250, 0.38) !important;
                background: linear-gradient(180deg, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.03) 100%) !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header.stpc-collapsed {
                border-color: var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.16)) !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header .completion_prompt_manager_prompt_name {
                font-weight: 700 !important;
                display: flex !important;
                align-items: center !important;
                gap: 4px !important;
                cursor: pointer !important;
                min-width: 0 !important;
            }

            /* Chevron & Count Badge */
            .stpc-chevron {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 20px;
                height: 20px;
                border-radius: 5px;
                background: rgba(255, 255, 255, 0.08);
                cursor: pointer;
                font-size: 0.8em;
                flex-shrink: 0;
                transition: transform 0.15s ease, background 0.15s ease;
            }
            .stpc-category-header:not(.stpc-collapsed) .stpc-chevron {
                transform: rotate(90deg);
                background: rgba(167, 139, 250, 0.28);
            }
            .stpc-count-badge {
                display: inline-flex;
                align-items: center;
                padding: 1px 6px;
                margin-left: 4px;
                border-radius: 99px;
                font-size: 0.72em;
                font-weight: 600;
                background: rgba(255, 255, 255, 0.1);
                opacity: 0.85;
                flex-shrink: 0;
            }

            /* Inline Controls (Box, Eye, Up/Down) */
            .stpc-cat-ctrl {
                display: inline-flex !important;
                align-items: center;
                justify-content: center;
                width: 20px;
                height: 20px;
                border-radius: 4px;
                cursor: pointer;
                opacity: 0.72;
                font-size: 0.82em;
                transition: opacity 0.12s ease, background 0.12s ease;
            }
            .stpc-cat-ctrl:hover {
                opacity: 1;
                background: rgba(255, 255, 255, 0.14);
            }
            ${LIST_SELECTOR} .prompt_manager_prompt_controls {
                display: flex !important;
                align-items: center !important;
                gap: 3px !important;
                flex-wrap: nowrap !important;
            }

            /* Child Prompts inside Category */
            ${LIST_SELECTOR} li.stpc-child-prompt {
                margin-left: 12px !important;
                border-left: 2px solid rgba(167, 139, 250, 0.35) !important;
                border-radius: 6px !important;
            }
            ${LIST_SELECTOR} li.stpc-hidden-child,
            ${LIST_SELECTOR} li.stpc-hidden-search {
                display: none !important;
            }
        `;
        document.head.appendChild(style);
    }

    /* ========================================================================
       SILLYTAVERN SORTABLE & PRESET REFRESH HELPERS
       ======================================================================== */

    function triggerSortableUpdate(listEl, movedItemEl) {
        try {
            const $ = window.jQuery || window.$;
            if (!$) return;
            const $list = $(listEl);
            const updateFn = $list.sortable('option', 'update');
            if (typeof updateFn === 'function') {
                updateFn.call(listEl, new Event('sortupdate'), { item: $(movedItemEl) });
            }
        } catch (err) {
            console.warn('[ST Prompt Categories] Sortable update warning:', err);
        }
    }

    /**
     * Finds the exact prompt_order array currently displayed in the UI so new
     * unboxed prompts or categories appear immediately in the right order bucket.
     */
    function findActivePromptOrderArray(oai) {
        if (!Array.isArray(oai.prompt_order)) {
            oai.prompt_order = [];
        }

        const listEl = document.querySelector(LIST_SELECTOR);
        const visibleIds = new Set(
            listEl
                ? Array.from(listEl.querySelectorAll(PROMPT_SELECTOR))
                    .map((li) => li.getAttribute('data-pm-identifier'))
                    .filter(Boolean)
                : []
        );

        // 1. Match whichever prompt_order entry has the most overlap with visible DOM rows
        if (visibleIds.size > 0) {
            let bestEntry = null;
            let bestScore = -1;
            for (const entry of oai.prompt_order) {
                if (!Array.isArray(entry.order)) continue;
                let score = 0;
                for (const item of entry.order) {
                    if (visibleIds.has(item.identifier)) score++;
                }
                if (score > bestScore) {
                    bestScore = score;
                    bestEntry = entry;
                }
            }
            if (bestEntry && bestScore > 0) {
                return bestEntry.order;
            }
        }

        // 2. Fallback to SillyTavern's default global order bucket (character_id 100001)
        let defaultEntry = oai.prompt_order.find((e) => Number(e.character_id) === 100001);
        if (!defaultEntry) {
            defaultEntry = { character_id: 100001, order: [] };
            oai.prompt_order.push(defaultEntry);
        }
        return defaultEntry.order;
    }

    async function persistAndRefreshPromptManager() {
        const ctx = getContextSafe();
        const oai = getOaiSettings();

        // 1. Save active preset cleanly
        try {
            const pm = ctx?.getPresetManager?.('openai');
            if (pm && typeof pm.savePreset === 'function') {
                const presetName = pm.getSelectedPresetName?.();
                if (presetName && oai) {
                    await pm.savePreset(presetName, oai);
                }
            }
        } catch (err) {
            console.warn('[ST Prompt Categories] Preset save warning:', err);
        }

        ctx?.saveSettingsDebounced?.();

        // 2. Force SillyTavern Prompt Manager to re-render the list
        let refreshed = false;
        try {
            if (typeof ctx?.executeSlashCommandsWithOptions === 'function') {
                await ctx.executeSlashCommandsWithOptions('/pm-render', {
                    showOutput: false,
                    handleExecutionErrors: false,
                });
                refreshed = true;
            }
        } catch {
            // /pm-render not available on older ST versions; use fallback below
        }

        if (!refreshed) {
            const presetSelect = document.querySelector(PRESET_SELECT_SELECTOR);
            if (presetSelect) {
                presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        scheduleApply(120);
    }

    /* ========================================================================
       CATEGORY ACTIONS (COLLAPSE, BATCH TOGGLE, MOVE, CREATE)
       ======================================================================== */

    function toggleCategoryCollapse(groupId) {
        const map = getCollapsedMap();
        const currentlyCollapsed = map[groupId] ?? settings.collapseByDefault;
        map[groupId] = !currentlyCollapsed;
        saveSettings();
        applyCategories();
    }

    function setAllCollapsed(collapsed) {
        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;
        const { groups } = parseGroups(listEl);
        const map = getCollapsedMap();
        for (const g of groups) {
            map[g.id] = collapsed;
        }
        saveSettings();
        applyCategories();
    }

    function batchToggleCategory(group) {
        if (!group.children.length) return;
        const anyEnabled = group.children.some((li) => isPromptEnabled(li));
        const targetState = !anyEnabled;

        for (const child of group.children) {
            if (isPromptEnabled(child) !== targetState) {
                const toggleBtn = child.querySelector('.prompt-manager-toggle-action');
                if (toggleBtn) toggleBtn.click();
            }
        }
        scheduleApply(80);
    }

    function moveCategory(listEl, groupIndex, direction) {
        const { groups } = parseGroups(listEl);
        const targetIndex = groupIndex + direction;
        if (targetIndex < 0 || targetIndex >= groups.length) return;

        const movingGroup = groups[groupIndex];
        const targetGroup = groups[targetIndex];
        const nodesToMove = [movingGroup.header, ...movingGroup.children];

        if (direction < 0) {
            const anchor = targetGroup.header;
            for (const node of nodesToMove) {
                listEl.insertBefore(node, anchor);
            }
        } else {
            const lastNode = targetGroup.children.length
                ? targetGroup.children[targetGroup.children.length - 1]
                : targetGroup.header;
            const afterNode = lastNode.nextSibling;
            for (const node of nodesToMove) {
                listEl.insertBefore(node, afterNode);
            }
        }

        triggerSortableUpdate(listEl, movingGroup.header);
        scheduleApply(60);
    }

    async function createNewCategory(rawName) {
        const clean = rawName.trim();
        if (!clean) return;
        const formattedName = /^(?:={3,}|-{3,}|#{2,})/.test(clean) ? clean : `=== ${clean} ===`;

        const oai = getOaiSettings();
        if (oai && Array.isArray(oai.prompts)) {
            const newId = 'stpc_cat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
            oai.prompts.push({
                identifier: newId,
                name: formattedName,
                role: 'system',
                content: '',
                system_prompt: false,
                marker: false,
                injection_position: 0,
                injection_depth: 4,
                injection_order: 100,
                forbid_overrides: false,
            });
            const activeOrder = findActivePromptOrderArray(oai);
            activeOrder.push({ identifier: newId, enabled: false });
            await persistAndRefreshPromptManager();
            notify(`Created category "${formattedName}"`, 'success');
            return;
        }

        // Fallback: click SillyTavern's native New Prompt button
        const newBtn = document.querySelector('#completion_prompt_manager_new_prompt, .completion_prompt_manager_popup_entry_form_new');
        if (newBtn) {
            newBtn.click();
            setTimeout(() => {
                const nameInput = document.querySelector('#completion_prompt_manager_popup_entry_form_name');
                if (nameInput) {
                    nameInput.value = formattedName;
                    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }, 100);
        }
    }

    /* ========================================================================
       PROMPT BOX (STASH & UNBOX ACROSS PRESETS)
       ======================================================================== */

    function extractPromptRecord(li) {
        const id = getPromptId(li);
        const name = getPromptName(li);
        const enabled = isPromptEnabled(li);
        const oai = getOaiSettings();

        if (oai && Array.isArray(oai.prompts)) {
            const found = oai.prompts.find((p) => p.identifier === id);
            if (found) {
                return {
                    ...structuredClone(found),
                    enabled,
                };
            }
        }

        return {
            identifier: id,
            name,
            role: 'system',
            content: '',
            system_prompt: false,
            marker: false,
            injection_position: 0,
            injection_depth: 4,
            injection_order: 100,
            forbid_overrides: false,
            enabled,
        };
    }

    async function removeIdentifiersFromCurrentPreset(identifiers) {
        const oai = getOaiSettings();
        if (!oai || !Array.isArray(oai.prompts)) return;

        const idSet = new Set(identifiers);
        // Only remove non-system, non-marker prompts from oai.prompts
        oai.prompts = oai.prompts.filter((p) => !idSet.has(p.identifier) || p.system_prompt || p.marker);

        if (Array.isArray(oai.prompt_order)) {
            for (const entry of oai.prompt_order) {
                if (Array.isArray(entry.order)) {
                    entry.order = entry.order.filter((o) => !idSet.has(o.identifier));
                }
            }
        }
        await persistAndRefreshPromptManager();
    }

    async function boxSinglePrompt(li) {
        const record = extractPromptRecord(li);
        settings.boxedItems.push({
            boxId: 'box_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
            type: 'prompt',
            label: record.name || 'Unnamed Prompt',
            sourcePreset: getCurrentPresetKey(),
            prompts: [record],
        });
        saveSettings();
        renderBoxPanel();

        if (settings.cutOnBox && !record.system_prompt && !record.marker) {
            await removeIdentifiersFromCurrentPreset([record.identifier]);
            notify(`Cut & Boxed "${record.name}"`, 'success');
        } else {
            notify(`Boxed "${record.name}"`, 'success');
        }
    }

    async function boxCategoryGroup(group) {
        const headerRec = extractPromptRecord(group.header);
        const childRecs = group.children.map((c) => extractPromptRecord(c));
        const allRecs = [headerRec, ...childRecs];

        settings.boxedItems.push({
            boxId: 'box_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
            type: 'category',
            label: headerRec.name || 'Unnamed Category',
            sourcePreset: getCurrentPresetKey(),
            prompts: allRecs,
        });
        saveSettings();
        renderBoxPanel();

        if (settings.cutOnBox) {
            const removableIds = allRecs
                .filter((r) => !r.system_prompt && !r.marker)
                .map((r) => r.identifier);
            if (removableIds.length) {
                await removeIdentifiersFromCurrentPreset(removableIds);
            }
            notify(`Cut & Boxed category "${headerRec.name}" (${childRecs.length} toggles)`, 'success');
        } else {
            notify(`Boxed category "${headerRec.name}" (${childRecs.length} toggles)`, 'success');
        }
    }

    async function injectPromptsIntoCurrentPreset(promptRecords) {
        const oai = getOaiSettings();
        if (!oai || !Array.isArray(oai.prompts)) {
            notify('Could not read active Chat Completion preset.', 'error');
            return false;
        }

        const activeOrder = findActivePromptOrderArray(oai);

        for (const rec of promptRecords) {
            const newId = 'stpc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
            const clone = {
                ...structuredClone(rec),
                identifier: newId,
                system_prompt: false,
                marker: false,
            };
            delete clone.enabled;

            oai.prompts.push(clone);
            activeOrder.push({
                identifier: newId,
                enabled: rec.enabled !== false,
            });
        }

        await persistAndRefreshPromptManager();
        return true;
    }

    async function unboxItem(boxId, keepInBox = false) {
        const idx = settings.boxedItems.findIndex((b) => b.boxId === boxId);
        if (idx === -1) return;
        const item = settings.boxedItems[idx];

        const ok = await injectPromptsIntoCurrentPreset(item.prompts);
        if (!ok) return;

        if (!keepInBox) {
            settings.boxedItems.splice(idx, 1);
            saveSettings();
        }
        renderBoxPanel();
        notify(`Unboxed "${item.label}" into "${getCurrentPresetKey()}"`, 'success');
    }

    async function unboxAllItems(keepInBox = false) {
        if (!settings.boxedItems.length) return;
        const allRecords = settings.boxedItems.flatMap((b) => b.prompts);
        const count = settings.boxedItems.length;

        const ok = await injectPromptsIntoCurrentPreset(allRecords);
        if (!ok) return;

        if (!keepInBox) {
            settings.boxedItems = [];
            saveSettings();
        }
        renderBoxPanel();
        notify(`Unboxed ${count} item(s) into "${getCurrentPresetKey()}"`, 'success');
    }

    function removeBoxedItem(boxId) {
        settings.boxedItems = settings.boxedItems.filter((b) => b.boxId !== boxId);
        saveSettings();
        renderBoxPanel();
    }

    function renderBoxPanel() {
        const badge = document.getElementById('stpc-box-badge');
        const panel = document.getElementById('stpc-box-panel');
        const list = document.getElementById('stpc-box-items');
        const cutCheckbox = document.getElementById('stpc-cut-on-box');
        const items = settings.boxedItems || [];

        if (badge) {
            badge.textContent = String(items.length);
            badge.classList.toggle('empty', items.length === 0);
        }
        if (cutCheckbox) {
            cutCheckbox.checked = Boolean(settings.cutOnBox);
        }
        if (!panel || !list) return;

        panel.classList.toggle('open', boxPanelOpen);
        list.innerHTML = '';

        if (!items.length) {
            const empty = document.createElement('div');
            empty.style.cssText = 'opacity:0.72; font-size:0.8em; text-align:center; padding:8px;';
            empty.textContent = 'Box is empty. Tap the 📦 icon on any toggle or category, switch presets, then click Unbox.';
            list.appendChild(empty);
            return;
        }

        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'stpc-box-item';

            const info = document.createElement('div');
            info.className = 'stpc-box-item-info';

            const nameEl = document.createElement('div');
            nameEl.className = 'stpc-box-item-name';
            nameEl.textContent = (item.type === 'category' ? '📂 ' : '📄 ') + item.label;

            const metaEl = document.createElement('div');
            metaEl.className = 'stpc-box-item-meta';
            const countTxt = item.type === 'category' ? `${Math.max(0, item.prompts.length - 1)} toggles • ` : '';
            metaEl.textContent = `${countTxt}From: ${item.sourcePreset}`;

            info.appendChild(nameEl);
            info.appendChild(metaEl);

            const actions = document.createElement('div');
            actions.style.cssText = 'display:flex; gap:4px; flex-shrink:0;';

            const unboxBtn = document.createElement('button');
            unboxBtn.type = 'button';
            unboxBtn.className = 'stpc-btn stpc-btn-accent';
            unboxBtn.textContent = 'Unbox';
            unboxBtn.title = 'Unbox into current preset and remove from Box';
            unboxBtn.addEventListener('click', () => unboxItem(item.boxId, false));

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'stpc-btn';
            copyBtn.textContent = '+Copy';
            copyBtn.title = 'Unbox into current preset and keep in Box';
            copyBtn.addEventListener('click', () => unboxItem(item.boxId, true));

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'stpc-btn';
            delBtn.textContent = '✕';
            delBtn.title = 'Remove from Box';
            delBtn.addEventListener('click', () => removeBoxedItem(item.boxId));

            actions.appendChild(unboxBtn);
            actions.appendChild(copyBtn);
            actions.appendChild(delBtn);

            row.appendChild(info);
            row.appendChild(actions);
            list.appendChild(row);
        }
    }

    /* ========================================================================
       WHOLE-CATEGORY DRAG & DROP HOOK
       ======================================================================== */

    function bindSortableHooks(listEl) {
        const $ = window.jQuery || window.$;
        if (!$ || listEl.dataset.stpcDragBound === '1') return;
        listEl.dataset.stpcDragBound = '1';

        const $list = $(listEl);

        $list.on('sortstart.stpc', function (_event, ui) {
            const item = ui?.item?.[0];
            if (!item || !item.classList.contains('stpc-category-header')) {
                dragContext = null;
                return;
            }
            const { groups } = parseGroups(listEl);
            const group = groups.find((g) => g.header === item);
            if (!group) {
                dragContext = null;
                return;
            }
            dragContext = {
                header: item,
                children: group.children,
            };
            for (const child of dragContext.children) {
                child.classList.add('stpc-hidden-child');
            }
        });

        $list.on('sortstop.stpc', function () {
            if (!dragContext) return;
            const { header, children } = dragContext;
            dragContext = null;

            let anchor = header;
            for (const child of children) {
                anchor.after(child);
                anchor = child;
            }

            triggerSortableUpdate(listEl, header);
            scheduleApply(60);
        });
    }

    /* ========================================================================
       TOOLBAR UI (AUTO-REINJECTED IF SILLYTAVERN REBUILDS THE CONTAINER)
       ======================================================================== */

    function ensureToolbar(listEl) {
        const parent = listEl.parentElement;
        if (!parent) return;

        let toolbar = document.getElementById('stpc-toolbar');
        if (toolbar && toolbar.parentElement === parent) {
            return;
        }

        // Remove stale copies if any exist elsewhere
        document.getElementById('stpc-toolbar')?.remove();
        document.getElementById('stpc-box-panel')?.remove();
        document.getElementById('stpc-add-bar')?.remove();

        toolbar = document.createElement('div');
        toolbar.id = 'stpc-toolbar';
        toolbar.innerHTML = `
            <input type="text" class="stpc-search" id="stpc-search-input" placeholder="Filter prompts..." />
            <button type="button" class="stpc-btn" id="stpc-expand-all" title="Expand all categories">Expand</button>
            <button type="button" class="stpc-btn" id="stpc-collapse-all" title="Collapse all categories">Collapse</button>
            <button type="button" class="stpc-btn" id="stpc-box-toggle" title="Open Prompt Box to move toggles between presets">
                📦 Box <span class="stpc-box-badge empty" id="stpc-box-badge">0</span>
            </button>
            <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-add-cat-toggle" title="Create a new category header">+ Category</button>
        `;

        const boxPanel = document.createElement('div');
        boxPanel.id = 'stpc-box-panel';
        boxPanel.innerHTML = `
            <div class="stpc-box-header">
                <span>📦 Prompt Box</span>
                <div style="display:flex; gap:5px;">
                    <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-unbox-all">Unbox All</button>
                    <button type="button" class="stpc-btn" id="stpc-clear-box">Clear</button>
                </div>
            </div>
            <label class="stpc-box-options">
                <input type="checkbox" id="stpc-cut-on-box" />
                <span>Cut (remove from current preset when boxing)</span>
            </label>
            <div class="stpc-box-items" id="stpc-box-items"></div>
        `;

        const addBar = document.createElement('div');
        addBar.id = 'stpc-add-bar';
        addBar.innerHTML = `
            <input type="text" id="stpc-new-cat-name" placeholder="Category name (e.g. ⚙️ Core)" />
            <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-new-cat-create">Create</button>
            <button type="button" class="stpc-btn" id="stpc-new-cat-cancel">Cancel</button>
        `;

        parent.insertBefore(toolbar, listEl);
        parent.insertBefore(boxPanel, listEl);
        parent.insertBefore(addBar, listEl);

        const searchInput = toolbar.querySelector('#stpc-search-input');
        searchInput.value = searchQuery;
        searchInput.addEventListener('input', (e) => {
            searchQuery = e.target.value.trim().toLowerCase();
            applyCategories();
        });

        toolbar.querySelector('#stpc-expand-all').addEventListener('click', () => setAllCollapsed(false));
        toolbar.querySelector('#stpc-collapse-all').addEventListener('click', () => setAllCollapsed(true));
        toolbar.querySelector('#stpc-box-toggle').addEventListener('click', () => {
            boxPanelOpen = !boxPanelOpen;
            renderBoxPanel();
        });
        toolbar.querySelector('#stpc-add-cat-toggle').addEventListener('click', () => {
            addBar.classList.toggle('open');
            if (addBar.classList.contains('open')) {
                addBar.querySelector('#stpc-new-cat-name').focus();
            }
        });

        boxPanel.querySelector('#stpc-unbox-all').addEventListener('click', () => unboxAllItems(false));
        boxPanel.querySelector('#stpc-clear-box').addEventListener('click', () => {
            settings.boxedItems = [];
            saveSettings();
            renderBoxPanel();
        });
        boxPanel.querySelector('#stpc-cut-on-box').addEventListener('change', (e) => {
            settings.cutOnBox = Boolean(e.target.checked);
            saveSettings();
        });

        addBar.querySelector('#stpc-new-cat-create').addEventListener('click', () => {
            const input = addBar.querySelector('#stpc-new-cat-name');
            createNewCategory(input.value);
            input.value = '';
            addBar.classList.remove('open');
        });
        addBar.querySelector('#stpc-new-cat-cancel').addEventListener('click', () => {
            addBar.classList.remove('open');
        });
        addBar.querySelector('#stpc-new-cat-name').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                addBar.querySelector('#stpc-new-cat-create').click();
            }
        });
    }

    /* ========================================================================
       MAIN DECORATION PASS
       ======================================================================== */

    function applyCategories() {
        if (isApplying || !settings?.enabled) return;

        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;

        isApplying = true;

        try {
            ensureToolbar(listEl);
            bindSortableHooks(listEl);
            renderBoxPanel();

            const { items, groups } = parseGroups(listEl);
            const collapsedMap = getCollapsedMap();

            // Strip previous decorations before re-applying cleanly
            for (const li of items) {
                li.classList.remove(
                    'stpc-category-header',
                    'stpc-collapsed',
                    'stpc-child-prompt',
                    'stpc-hidden-child',
                    'stpc-hidden-search'
                );
                li.querySelectorAll('.stpc-chevron, .stpc-count-badge, .stpc-cat-ctrl').forEach((el) => el.remove());
            }

            // Decorate every category group
            groups.forEach((group, groupIdx) => {
                const header = group.header;
                const isCollapsed = collapsedMap[group.id] ?? settings.collapseByDefault;
                const activeCount = group.children.filter((c) => isPromptEnabled(c)).length;
                const totalCount = group.children.length;

                header.classList.add('stpc-category-header');
                if (isCollapsed && !searchQuery) {
                    header.classList.add('stpc-collapsed');
                }

                // Inject chevron & count badge into name container
                const nameContainer = header.querySelector('.completion_prompt_manager_prompt_name');
                if (nameContainer) {
                    const chevron = document.createElement('span');
                    chevron.className = 'stpc-chevron';
                    chevron.title = isCollapsed ? 'Expand category' : 'Collapse category';
                    chevron.textContent = '▸';
                    chevron.addEventListener('click', (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        toggleCategoryCollapse(group.id);
                    });
                    nameContainer.prepend(chevron);

                    // Clicking the header name link toggles collapse instead of opening the editor
                    // (Users can still click the native ✏️ pencil icon to edit the header prompt)
                    const nameLink = nameContainer.querySelector('a.prompt-manager-inspect-action');
                    if (nameLink && nameLink.dataset.stpcBound !== '1') {
                        nameLink.dataset.stpcBound = '1';
                        nameLink.addEventListener('click', (e) => {
                            if (header.classList.contains('stpc-category-header')) {
                                e.stopPropagation();
                                e.preventDefault();
                                toggleCategoryCollapse(group.id);
                            }
                        }, true);
                    }

                    const badge = document.createElement('span');
                    badge.className = 'stpc-count-badge';
                    badge.textContent = `${activeCount}/${totalCount}`;
                    badge.title = `${activeCount} enabled out of ${totalCount} toggles`;
                    nameContainer.appendChild(badge);
                }

                // Inject category controls (Up, Down, Eye batch toggle, Box category)
                const controls = header.querySelector('.prompt_manager_prompt_controls');
                if (controls) {
                    const boxCatBtn = document.createElement('span');
                    boxCatBtn.className = 'stpc-cat-ctrl fa-solid fa-box-archive';
                    boxCatBtn.title = 'Box entire category (move to another preset)';
                    boxCatBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        boxCategoryGroup(group);
                    });
                    controls.prepend(boxCatBtn);

                    const batchBtn = document.createElement('span');
                    batchBtn.className = 'stpc-cat-ctrl fa-solid ' + (activeCount > 0 ? 'fa-eye' : 'fa-eye-slash');
                    batchBtn.title = activeCount > 0 ? 'Disable all toggles in category' : 'Enable all toggles in category';
                    batchBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        batchToggleCategory(group);
                    });
                    controls.prepend(batchBtn);

                    if (settings.showMoveButtons) {
                        const downBtn = document.createElement('span');
                        downBtn.className = 'stpc-cat-ctrl fa-solid fa-arrow-down';
                        downBtn.title = 'Move entire category down';
                        downBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            moveCategory(listEl, groupIdx, 1);
                        });
                        controls.prepend(downBtn);

                        const upBtn = document.createElement('span');
                        upBtn.className = 'stpc-cat-ctrl fa-solid fa-arrow-up';
                        upBtn.title = 'Move entire category up';
                        upBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            moveCategory(listEl, groupIdx, -1);
                        });
                        controls.prepend(upBtn);
                    }
                }

                // Apply collapse / search visibility to children
                let anyChildMatches = false;
                const headerMatches = !searchQuery || getPromptName(header).toLowerCase().includes(searchQuery);

                for (const child of group.children) {
                    child.classList.add('stpc-child-prompt');
                    const childMatches = !searchQuery || headerMatches || getPromptName(child).toLowerCase().includes(searchQuery);

                    if (searchQuery) {
                        if (!childMatches) {
                            child.classList.add('stpc-hidden-search');
                        } else {
                            anyChildMatches = true;
                        }
                    } else if (isCollapsed) {
                        child.classList.add('stpc-hidden-child');
                    }
                }

                if (searchQuery && !headerMatches && !anyChildMatches) {
                    header.classList.add('stpc-hidden-search');
                }
            });

            // Add 📦 Box icon to every individual prompt row
            for (const li of items) {
                if (!li.classList.contains('stpc-category-header')) {
                    const controls = li.querySelector('.prompt_manager_prompt_controls');
                    if (controls) {
                        const boxPromptBtn = document.createElement('span');
                        boxPromptBtn.className = 'stpc-cat-ctrl fa-solid fa-box-archive';
                        boxPromptBtn.title = 'Box this toggle (move to another preset)';
                        boxPromptBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            boxSinglePrompt(li);
                        });
                        controls.prepend(boxPromptBtn);
                    }
                }
            }

            // Filter ungrouped prompts when searching
            if (searchQuery) {
                for (const li of items) {
                    if (!li.classList.contains('stpc-category-header') && !li.classList.contains('stpc-child-prompt')) {
                        if (!getPromptName(li).toLowerCase().includes(searchQuery)) {
                            li.classList.add('stpc-hidden-search');
                        }
                    }
                }
            }
        } catch (err) {
            console.error('[ST Prompt Categories] Render error:', err);
        } finally {
            isApplying = false;
        }
    }

    function scheduleApply(delay = 50) {
        clearTimeout(renderTimer);
        renderTimer = setTimeout(applyCategories, delay);
    }

    /* ========================================================================
       PERSISTENT CONTAINER OBSERVER (SURVIVES PromptManager.render() WIPES)
       ======================================================================== */

    function attachContainerObserver() {
        const container = document.querySelector(CONTAINER_SELECTOR);
        if (!container) return false;

        if (containerObserver) {
            containerObserver.disconnect();
        }

        containerObserver = new MutationObserver(() => {
            if (isApplying || dragContext) return;
            scheduleApply(40);
        });

        // Observe the persistent outer container so full list rebuilds are always caught
        containerObserver.observe(container, { childList: true, subtree: true });
        return true;
    }

    /* ========================================================================
       BOOTSTRAPPING
       ======================================================================== */

    function boot() {
        loadSettings();
        injectStyles();

        console.log(`[ST Prompt Categories] Loaded v${VERSION}`);

        // Wait until #completion_prompt_manager exists in the DOM
        if (attachContainerObserver()) {
            scheduleApply(100);
        } else {
            const waiter = setInterval(() => {
                if (attachContainerObserver()) {
                    clearInterval(waiter);
                    scheduleApply(100);
                }
            }, 300);
        }

        // Hook SillyTavern events if available
        const ctx = getContextSafe();
        if (ctx?.eventSource && ctx?.event_types) {
            ctx.eventSource.on(ctx.event_types.APP_READY, () => {
                attachContainerObserver();
                scheduleApply(150);
            });
            if (ctx.event_types.OAI_PRESET_CHANGED_AFTER) {
                ctx.eventSource.on(ctx.event_types.OAI_PRESET_CHANGED_AFTER, () => {
                    scheduleApply(150);
                });
            }
        }

        // Fallback listener for preset dropdown changes
        document.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'settings_preset_openai') {
                scheduleApply(200);
            }
        });
    }

    if (typeof window.jQuery === 'function') {
        window.jQuery(boot);
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
