/**
 * SillyTavern Prompt Categories & Prompt Box (v2.1.0)
 * ============================================================================
 * Lightweight, mobile-friendly UI extension for SillyTavern's Chat Completion
 * Prompt Manager.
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
    const VERSION = '2.4.1';

    const CONTAINER_SELECTOR = '#completion_prompt_manager';
    const LIST_SELECTOR = '#completion_prompt_manager_list';
    const PROMPT_SELECTOR = 'li.completion_prompt_manager_prompt:not(.completion_prompt_manager_list_head)';
    const PRESET_SELECT_SELECTOR = '#settings_preset_openai';

    const DEFAULT_SETTINGS = {
        enabled: true,
        // Matches ===, ---, ###, ━━, ──, 📂, 📁 at the start of a prompt name
        headerPattern: '^(?:={3,}|-{3,}|#{2,}|━{2,}|─{2,}|📂|📁)',
        collapseByDefault: false,
        cutOnBox: false,
        collapsedByPreset: {},
        boxedItems: [],
    };

    let settings = null;
    let containerObserver = null;
    let renderTimer = null;
    let isApplying = false;
    let isDragging = false;
    let searchQuery = '';
    let boxPanelOpen = false;
    let reorderMode = false;
    let dragContext = null;
    let editingPromptId = null;
    let editPopupObserver = null;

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
       PROMPT DOM HELPERS & GROUP PARSING
       ======================================================================== */

    function getPromptId(li) {
        return li.getAttribute('data-pm-identifier') || getPromptName(li);
    }

    function getPromptName(li) {
        const link = li.querySelector('.completion_prompt_manager_prompt_name a');
        if (link) return link.textContent.trim();
        const container = li.querySelector('.completion_prompt_manager_prompt_name');
        if (!container) return '';
        let text = '';
        for (const node of container.childNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
                text += node.textContent;
            } else if (
                node.nodeType === Node.ELEMENT_NODE &&
                !node.classList.contains('stpc-chevron') &&
                !node.classList.contains('stpc-count-badge')
            ) {
                text += node.textContent;
            }
        }
        return text.trim();
    }

    function isPromptEnabled(li) {
        if (li.classList.contains('completion_prompt_manager_prompt_disabled')) return false;
        const toggle = li.querySelector('.prompt-manager-toggle-action');
        if (toggle) return toggle.classList.contains('fa-toggle-on');
        return true;
    }

    function isCategoryHeader(li) {
        const name = getPromptName(li);
        if (!name) return false;
        return isCategoryName(name);
    }

    function isCategoryName(name) {
        if (!name) return false;
        try {
            return new RegExp(settings.headerPattern, 'i').test(name.trim());
        } catch {
            return /^(?:={3,}|-{3,}|#{2,})/.test(name.trim());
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
       INJECTED STYLES (CLEAN, COMPACT MOBILE-FRIENDLY LUMIVERSE LOOK)
       ======================================================================== */

    function injectStyles() {
        const existing = document.getElementById('stpc-styles');
        if (existing) existing.remove();
        const style = document.createElement('style');
        style.id = 'stpc-styles';
        style.textContent = `
            #stpc-toolbar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 5px;
                padding: 5px 6px;
                margin: 5px 0;
                background: rgba(255, 255, 255, 0.03);
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.12));
                border-radius: 8px;
            }
            #stpc-toolbar .stpc-search {
                flex: 1 1 110px;
                min-width: 90px;
                height: 26px;
                padding: 2px 8px;
                font-size: 0.82em;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.15));
                background: rgba(0, 0, 0, 0.28);
                color: inherit;
                outline: none;
            }
            #stpc-toolbar .stpc-search:focus {
                border-color: rgba(167, 139, 250, 0.65);
            }
            .stpc-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
                height: 26px;
                padding: 0 7px;
                font-size: 0.76em;
                font-weight: 600;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.15));
                background: rgba(255, 255, 255, 0.05);
                color: inherit;
                cursor: pointer;
                white-space: nowrap;
            }
            .stpc-btn:hover {
                background: rgba(255, 255, 255, 0.13);
            }
            .stpc-btn-icon {
                width: 26px;
                padding: 0;
            }
            .stpc-btn-accent {
                background: rgba(167, 139, 250, 0.2);
                border-color: rgba(167, 139, 250, 0.45);
            }
            .stpc-btn.stpc-active {
                background: rgba(167, 139, 250, 0.38);
                border-color: rgba(167, 139, 250, 0.85);
                box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.4);
            }

            /* Add Category Drawer */
            #stpc-add-bar {
                display: none;
                flex-wrap: wrap;
                align-items: center;
                gap: 5px;
                padding: 6px;
                margin-bottom: 5px;
                background: rgba(167, 139, 250, 0.07);
                border: 1px solid rgba(167, 139, 250, 0.35);
                border-radius: 8px;
            }
            #stpc-add-bar.open {
                display: flex;
            }
            #stpc-add-bar input {
                flex: 1 1 130px;
                height: 26px;
                padding: 2px 8px;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.18));
                background: rgba(0, 0, 0, 0.3);
                color: inherit;
                font-size: 0.82em;
            }

            /* Prompt Box Panel */
            #stpc-box-panel {
                display: none;
                flex-direction: column;
                gap: 6px;
                padding: 8px;
                margin-bottom: 5px;
                background: rgba(167, 139, 250, 0.07);
                border: 1px solid rgba(167, 139, 250, 0.38);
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
                font-size: 0.82em;
                font-weight: 700;
            }
            .stpc-box-options {
                display: flex;
                align-items: center;
                gap: 6px;
                font-size: 0.76em;
                opacity: 0.85;
            }
            .stpc-box-items {
                display: flex;
                flex-direction: column;
                gap: 4px;
                max-height: 200px;
                overflow-y: auto;
            }
            .stpc-box-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                padding: 5px 7px;
                border-radius: 6px;
                background: rgba(0, 0, 0, 0.28);
                border: 1px solid rgba(255, 255, 255, 0.1);
                font-size: 0.8em;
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
                font-size: 0.78em;
                opacity: 0.68;
            }
            .stpc-box-badge {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 16px;
                height: 16px;
                padding: 0 4px;
                border-radius: 99px;
                background: rgba(167, 139, 250, 0.9);
                color: #111;
                font-size: 0.74em;
                font-weight: 700;
            }
            .stpc-box-badge.empty {
                background: rgba(255, 255, 255, 0.14);
                color: inherit;
            }

            /* Prevent ANY prompt row from overflowing or clipping Edit/Toggle on mobile */
            ${LIST_SELECTOR} ${PROMPT_SELECTOR} {
                display: flex !important;
                align-items: center !important;
                gap: 4px !important;
                max-width: 100% !important;
                box-sizing: border-box !important;
                overflow: hidden !important;
            }
            ${LIST_SELECTOR} ${PROMPT_SELECTOR} .completion_prompt_manager_prompt_name {
                display: flex !important;
                align-items: center !important;
                gap: 4px !important;
                flex: 1 1 0% !important;
                min-width: 0 !important;
                overflow: hidden !important;
            }
            ${LIST_SELECTOR} ${PROMPT_SELECTOR} .completion_prompt_manager_prompt_name a.prompt-manager-inspect-action {
                display: block !important;
                flex: 1 1 0% !important;
                min-width: 0 !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
            }

            /* Category Header Row (Zero Overflow on Mobile) */
            ${LIST_SELECTOR} li.stpc-category-header {
                display: flex !important;
                align-items: center !important;
                gap: 4px !important;
                margin-top: 5px !important;
                padding-left: 5px !important;
                padding-right: 6px !important;
                width: 100% !important;
                max-width: 100% !important;
                border-radius: 8px !important;
                border: 1px solid rgba(167, 139, 250, 0.32) !important;
                background: rgba(255, 255, 255, 0.045) !important;
                box-sizing: border-box !important;
                overflow: hidden !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header.stpc-collapsed {
                border-color: var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.14)) !important;
                background: rgba(255, 255, 255, 0.025) !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header .drag-handle {
                position: static !important;
                flex: 0 0 auto !important;
                width: auto !important;
                margin-right: 2px !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header .completion_prompt_manager_prompt_name {
                font-weight: 700 !important;
                display: flex !important;
                align-items: center !important;
                gap: 4px !important;
                cursor: pointer !important;
                min-width: 0 !important;
                flex: 1 1 0% !important;
                overflow: hidden !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header .completion_prompt_manager_prompt_name a.prompt-manager-inspect-action {
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
                min-width: 0 !important;
            }
            /* Hide redundant decorative asterisk & token dash on category headers to save space */
            ${LIST_SELECTOR} li.stpc-category-header .fa-asterisk,
            ${LIST_SELECTOR} li.stpc-category-header .prompt-manager-marker,
            ${LIST_SELECTOR} li.stpc-category-header .completion_prompt_manager_prompt_tokens,
            ${LIST_SELECTOR} li.stpc-category-header .prompt_manager_prompt_tokens {
                display: none !important;
            }

            /* Chevron & Count Badge */
            .stpc-chevron {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 18px;
                height: 18px;
                border-radius: 4px;
                background: rgba(255, 255, 255, 0.08);
                cursor: pointer;
                font-size: 0.72em;
                transition: transform 0.14s ease, background 0.14s ease;
                flex-shrink: 0;
            }
            .stpc-category-header:not(.stpc-collapsed) .stpc-chevron {
                transform: rotate(90deg);
                background: rgba(167, 139, 250, 0.28);
            }
            .stpc-count-badge {
                display: inline-flex;
                align-items: center;
                padding: 0 5px;
                border-radius: 99px;
                font-size: 0.7em;
                font-weight: 600;
                background: rgba(255, 255, 255, 0.09);
                opacity: 0.85;
                flex-shrink: 0;
            }

            /* Compact Inline Controls (Zero overflow on mobile) */
            .stpc-cat-ctrl {
                display: inline-flex !important;
                align-items: center;
                justify-content: center;
                width: 18px;
                height: 18px;
                border-radius: 4px;
                cursor: pointer;
                opacity: 0.78;
                font-size: 0.78em;
                flex-shrink: 0;
            }
            .stpc-cat-ctrl:hover {
                opacity: 1;
                background: rgba(255, 255, 255, 0.12);
            }
            /* Hide Up/Down arrows in normal mode so Edit & Toggle always fit cleanly */
            .stpc-move-btn {
                display: none !important;
            }
            /* In Reorder Mode, show roomy Up/Down buttons and temporarily hide other row actions */
            ${LIST_SELECTOR}.stpc-reorder-mode .stpc-move-btn {
                display: inline-flex !important;
                width: 26px !important;
                height: 24px !important;
                font-size: 0.85em !important;
                opacity: 1 !important;
                background: rgba(167, 139, 250, 0.18);
                border: 1px solid rgba(167, 139, 250, 0.45);
            }
            ${LIST_SELECTOR}.stpc-reorder-mode .prompt-manager-detach-action,
            ${LIST_SELECTOR}.stpc-reorder-mode .prompt-manager-edit-action,
            ${LIST_SELECTOR}.stpc-reorder-mode .prompt-manager-toggle-action,
            ${LIST_SELECTOR}.stpc-reorder-mode .stpc-cat-eye-btn,
            ${LIST_SELECTOR}.stpc-reorder-mode .stpc-cat-box-btn,
            ${LIST_SELECTOR}.stpc-reorder-mode .stpc-prompt-box-btn,
            ${LIST_SELECTOR}.stpc-reorder-mode .completion_prompt_manager_prompt_tokens,
            ${LIST_SELECTOR}.stpc-reorder-mode .prompt_manager_prompt_tokens {
                display: none !important;
            }
            ${LIST_SELECTOR} .prompt_manager_prompt_controls {
                display: flex !important;
                align-items: center !important;
                gap: 4px !important;
                flex: 0 0 auto !important;
                margin-left: auto !important;
            }

            /* Disable transitions during drag for smoother mobile performance */
            ${LIST_SELECTOR}.stpc-dragging li,
            ${LIST_SELECTOR}.stpc-dragging .stpc-chevron {
                transition: none !important;
            }

            /* Folder Picker inside Edit / New Prompt Popup */
            #stpc-edit-folder-wrap {
                display: flex;
                flex-direction: column;
                gap: 4px;
                margin: 8px 0 10px 0;
                padding: 8px 10px;
                border-radius: 8px;
                background: rgba(167, 139, 250, 0.08);
                border: 1px solid rgba(167, 139, 250, 0.35);
            }
            #stpc-edit-folder-wrap label {
                font-size: 0.85em;
                font-weight: 700;
                display: flex;
                align-items: center;
                gap: 6px;
            }
            .stpc-edit-folder-row {
                display: flex;
                align-items: center;
                gap: 6px;
            }
            #stpc-edit-folder-select {
                flex: 1 1 auto;
                min-width: 0;
                height: 30px;
                padding: 2px 8px;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
                background: rgba(0, 0, 0, 0.35);
                color: inherit;
                font-size: 0.85em;
            }
            #stpc-edit-folder-pos {
                flex: 0 0 auto;
                height: 30px;
                padding: 2px 6px;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
                background: rgba(0, 0, 0, 0.35);
                color: inherit;
                font-size: 0.82em;
            }

            /* Child Prompts (Aligned cleanly inside container without overflowing right edge) */
            ${LIST_SELECTOR} li.stpc-child-prompt {
                margin-left: 8px !important;
                width: calc(100% - 8px) !important;
                box-sizing: border-box !important;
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
       CATEGORY ACTIONS (INSTANT COLLAPSE, BATCH TOGGLE, CREATE)
       ======================================================================== */

    function toggleCategoryCollapse(groupId) {
        const map = getCollapsedMap();
        const nextCollapsed = !(map[groupId] ?? settings.collapseByDefault);
        map[groupId] = nextCollapsed;
        saveSettings();

        // Fast O(k) in-place DOM toggle without rebuilding the whole list
        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;
        const { groups } = parseGroups(listEl);
        const group = groups.find((g) => g.id === groupId);
        if (!group) return;

        pauseObserver();
        try {
            group.header.classList.toggle('stpc-collapsed', nextCollapsed && !searchQuery);
            for (const child of group.children) {
                child.classList.toggle('stpc-hidden-child', nextCollapsed && !searchQuery);
            }
        } finally {
            resumeObserver();
        }
    }

    function setAllCollapsed(collapsed) {
        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;
        const { groups } = parseGroups(listEl);
        const map = getCollapsedMap();

        pauseObserver();
        try {
            for (const g of groups) {
                map[g.id] = collapsed;
                g.header.classList.toggle('stpc-collapsed', collapsed && !searchQuery);
                for (const child of g.children) {
                    child.classList.toggle('stpc-hidden-child', collapsed && !searchQuery);
                }
            }
        } finally {
            resumeObserver();
        }
        saveSettings();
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
        scheduleApply(120);
    }

    function moveCategory(listEl, headerEl, direction) {
        const { groups } = parseGroups(listEl);
        const groupIndex = groups.findIndex((g) => g.header === headerEl);
        if (groupIndex === -1) return;

        const targetIndex = groupIndex + direction;
        if (targetIndex < 0 || targetIndex >= groups.length) return;

        const movingGroup = groups[groupIndex];
        const targetGroup = groups[targetIndex];
        const nodesToMove = [movingGroup.header, ...movingGroup.children];

        pauseObserver();
        try {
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
        } finally {
            resumeObserver();
        }
        scheduleApply(80);
    }

    /**
     * Moves a single prompt up (-1) or down (+1) instantly in the DOM without
     * dragging or reloading the preset. Skips collapsed/hidden rows so every
     * tap visibly moves the prompt by 1 step.
     */
    function moveSinglePrompt(listEl, li, direction) {
        if (!listEl || !li) return;

        pauseObserver();
        try {
            if (direction < 0) {
                let target = li.previousElementSibling;
                while (
                    target &&
                    (target.classList.contains('stpc-hidden-child') ||
                        target.classList.contains('stpc-hidden-search'))
                ) {
                    target = target.previousElementSibling;
                }
                if (!target || target.classList.contains('completion_prompt_manager_list_head')) {
                    return;
                }
                listEl.insertBefore(li, target);
            } else {
                let target = li.nextElementSibling;
                if (!target) return;
                // If stepping past a collapsed category header, jump past its hidden children
                let after = target;
                while (
                    after.nextElementSibling &&
                    (after.nextElementSibling.classList.contains('stpc-hidden-child') ||
                        after.nextElementSibling.classList.contains('stpc-hidden-search'))
                ) {
                    after = after.nextElementSibling;
                }
                listEl.insertBefore(li, after.nextSibling);
            }

            triggerSortableUpdate(listEl, li);
        } finally {
            resumeObserver();
        }

        // Update indentation/badges immediately without reloading the preset
        applyCategories();
    }

    /* ========================================================================
       EDIT / NEW PROMPT POPUP: FOLDER PICKER (MOVE WITHOUT DRAGGING)
       ======================================================================== */

    function getPromptCurrentCategoryId(promptId) {
        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl || !promptId) return '__NONE__';
        const { groups } = parseGroups(listEl);
        for (const g of groups) {
            if (g.header.getAttribute('data-pm-identifier') === promptId) {
                return '__SELF_HEADER__';
            }
            if (g.children.some((c) => c.getAttribute('data-pm-identifier') === promptId)) {
                return g.id;
            }
        }
        return '__TOP__';
    }

    async function movePromptToCategory(promptId, targetCategoryId, fallbackName = '', position = 'top') {
        if (targetCategoryId === '__KEEP__' || targetCategoryId === '__SELF_HEADER__') return false;

        // Fast path: move directly in the DOM with ZERO screen blink / reload
        const listEl = document.querySelector(LIST_SELECTOR);
        const existingLi =
            listEl && promptId
                ? listEl.querySelector(`${PROMPT_SELECTOR}[data-pm-identifier="${CSS.escape(promptId)}"]`)
                : null;

        if (listEl && existingLi) {
            pauseObserver();
            try {
                if (targetCategoryId === '__TOP__') {
                    const firstPrompt = listEl.querySelector(PROMPT_SELECTOR);
                    if (firstPrompt && firstPrompt !== existingLi) {
                        listEl.insertBefore(existingLi, firstPrompt);
                    }
                } else {
                    const { groups } = parseGroups(listEl);
                    const targetGroup = groups.find((g) => g.id === targetCategoryId);
                    if (!targetGroup) return false;

                    if (position === 'top') {
                        // Insert right below the category header
                        targetGroup.header.after(existingLi);
                    } else {
                        // Insert at the bottom of the category
                        const visibleChildren = targetGroup.children.filter((c) => c !== existingLi);
                        const anchor = visibleChildren.length
                            ? visibleChildren[visibleChildren.length - 1]
                            : targetGroup.header;
                        anchor.after(existingLi);
                    }

                    // Expand target folder so the moved prompt is immediately visible
                    const collapsedMap = getCollapsedMap();
                    collapsedMap[targetCategoryId] = false;
                    saveSettings();
                }

                triggerSortableUpdate(listEl, existingLi);
            } finally {
                resumeObserver();
            }

            applyCategories();
            return true;
        }

        // Fallback path (for newly created prompts not yet in the DOM)
        const oai = getOaiSettings();
        if (!oai || !Array.isArray(oai.prompts)) return false;

        const activeOrder = findActivePromptOrderArray(oai);
        let fromIdx = promptId ? activeOrder.findIndex((e) => e.identifier === promptId) : -1;

        if (fromIdx === -1 && fallbackName) {
            const matches = oai.prompts.filter((p) => (p.name || '').trim() === fallbackName.trim());
            const latest = matches[matches.length - 1];
            if (latest) {
                promptId = latest.identifier;
                fromIdx = activeOrder.findIndex((e) => e.identifier === promptId);
                if (fromIdx === -1) {
                    activeOrder.push({ identifier: promptId, enabled: true });
                    fromIdx = activeOrder.length - 1;
                }
            }
        }

        if (fromIdx === -1) return false;

        const [movedEntry] = activeOrder.splice(fromIdx, 1);

        if (targetCategoryId === '__TOP__') {
            activeOrder.unshift(movedEntry);
        } else {
            const catIdx = activeOrder.findIndex((e) => e.identifier === targetCategoryId);
            if (catIdx === -1) {
                activeOrder.push(movedEntry);
            } else if (position === 'top') {
                activeOrder.splice(catIdx + 1, 0, movedEntry);
            } else {
                const nameById = new Map(oai.prompts.map((p) => [p.identifier, p.name || '']));
                let insertIdx = catIdx + 1;
                while (insertIdx < activeOrder.length) {
                    const nextName = nameById.get(activeOrder[insertIdx].identifier) || '';
                    if (isCategoryName(nextName)) break;
                    insertIdx++;
                }
                activeOrder.splice(insertIdx, 0, movedEntry);
            }

            const collapsedMap = getCollapsedMap();
            collapsedMap[targetCategoryId] = false;
            saveSettings();
        }

        await persistAndRefreshPromptManager();
        return true;
    }

    function injectEditPopupFolderPicker() {
        const promptTextarea = document.querySelector('#completion_prompt_manager_popup_entry_form_prompt');
        if (!promptTextarea) return;

        // Only populate when the edit popup is actually visible
        const popupRoot = promptTextarea.closest('.completion_prompt_manager_popup_entry, #completion_prompt_manager_popup, .popup, form') || promptTextarea.parentElement;
        if (!popupRoot || popupRoot.offsetParent === null) return;

        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;

        const { groups } = parseGroups(listEl);

        // If editing a category header itself, hide the folder picker
        const currentCatId = editingPromptId ? getPromptCurrentCategoryId(editingPromptId) : '__KEEP__';
        let wrap = document.getElementById('stpc-edit-folder-wrap');

        if (currentCatId === '__SELF_HEADER__' || groups.length === 0) {
            if (wrap) wrap.style.display = 'none';
            return;
        }

        if (!wrap) {
            wrap = document.createElement('div');
            wrap.id = 'stpc-edit-folder-wrap';
            wrap.innerHTML = `
                <label for="stpc-edit-folder-select">
                    <i class="fa-solid fa-folder-open"></i>
                    <span>Move to Folder</span>
                </label>
                <div class="stpc-edit-folder-row">
                    <select id="stpc-edit-folder-select"></select>
                    <select id="stpc-edit-folder-pos" title="Where inside the folder to place it">
                        <option value="top">Top</option>
                        <option value="bottom">Bottom</option>
                    </select>
                    <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-edit-folder-move-now" title="Move prompt to selected folder now">Move</button>
                    <button type="button" class="stpc-btn stpc-btn-icon" id="stpc-edit-nudge-up" title="Move up 1 step">
                        <i class="fa-solid fa-arrow-up"></i>
                    </button>
                    <button type="button" class="stpc-btn stpc-btn-icon" id="stpc-edit-nudge-down" title="Move down 1 step">
                        <i class="fa-solid fa-arrow-down"></i>
                    </button>
                </div>
            `;

            // Insert cleanly right above the Prompt textarea label/block
            const promptBlock = promptTextarea.closest('.completion_prompt_manager_popup_entry_form_control') || promptTextarea.parentElement;
            if (promptBlock && promptBlock.parentElement) {
                promptBlock.parentElement.insertBefore(wrap, promptBlock);
            } else {
                promptTextarea.before(wrap);
            }

            wrap.querySelector('#stpc-edit-folder-move-now').addEventListener('click', async () => {
                const sel = document.getElementById('stpc-edit-folder-select');
                const posSel = document.getElementById('stpc-edit-folder-pos');
                if (!sel || !editingPromptId) return;
                const targetId = sel.value;
                const position = posSel ? posSel.value : 'top';
                if (targetId === '__KEEP__') return;
                const ok = await movePromptToCategory(editingPromptId, targetId, '', position);
                if (ok) {
                    const label = sel.selectedOptions?.[0]?.textContent || 'folder';
                    notify(`Moved to ${position} of "${label}"`, 'success');
                }
            });

            const nudgeFromEdit = (dir) => {
                if (!editingPromptId) return;
                const l = document.querySelector(LIST_SELECTOR);
                const row = l?.querySelector(`${PROMPT_SELECTOR}[data-pm-identifier="${CSS.escape(editingPromptId)}"]`);
                if (l && row) moveSinglePrompt(l, row, dir);
            };
            wrap.querySelector('#stpc-edit-nudge-up').addEventListener('click', () => nudgeFromEdit(-1));
            wrap.querySelector('#stpc-edit-nudge-down').addEventListener('click', () => nudgeFromEdit(1));
        }

        wrap.style.display = 'flex';

        const select = wrap.querySelector('#stpc-edit-folder-select');
        const moveNowBtn = wrap.querySelector('#stpc-edit-folder-move-now');
        const nudgeUpBtn = wrap.querySelector('#stpc-edit-nudge-up');
        const nudgeDownBtn = wrap.querySelector('#stpc-edit-nudge-down');
        const showLiveControls = editingPromptId ? 'inline-flex' : 'none';
        if (moveNowBtn) moveNowBtn.style.display = showLiveControls;
        if (nudgeUpBtn) nudgeUpBtn.style.display = showLiveControls;
        if (nudgeDownBtn) nudgeDownBtn.style.display = showLiveControls;

        select.innerHTML = '';

        const topOpt = document.createElement('option');
        topOpt.value = '__TOP__';
        topOpt.textContent = '⬆️ Top of list (No folder)';
        select.appendChild(topOpt);

        for (const g of groups) {
            const opt = document.createElement('option');
            opt.value = g.id;
            opt.textContent = getPromptName(g.header) || g.id;
            select.appendChild(opt);
        }

        if (editingPromptId && currentCatId !== '__NONE__') {
            select.value = currentCatId;
            select.dataset.initialFolder = currentCatId;
        } else {
            // New prompt: default to keeping current spot unless user picks a folder
            const keepOpt = document.createElement('option');
            keepOpt.value = '__KEEP__';
            keepOpt.textContent = '— Choose folder (optional) —';
            select.prepend(keepOpt);
            select.value = '__KEEP__';
            select.dataset.initialFolder = '__KEEP__';
        }

        // Hook Save button once so changing the dropdown + clicking Save moves the prompt automatically
        const saveBtn = document.querySelector('#completion_prompt_manager_popup_entry_form_save');
        if (saveBtn && saveBtn.dataset.stpcSaveBound !== '1') {
            saveBtn.dataset.stpcSaveBound = '1';
            saveBtn.addEventListener('click', () => {
                const sel = document.getElementById('stpc-edit-folder-select');
                const posSel = document.getElementById('stpc-edit-folder-pos');
                if (!sel) return;
                const targetId = sel.value;
                const position = posSel ? posSel.value : 'top';
                const initialId = sel.dataset.initialFolder || '__KEEP__';
                if (targetId === initialId || targetId === '__KEEP__') return;

                const promptIdToMove = editingPromptId;
                const nameInput = document.querySelector('#completion_prompt_manager_popup_entry_form_name');
                const fallbackName = nameInput ? nameInput.value.trim() : '';

                // Let SillyTavern finish saving the prompt first, then place it into the chosen folder
                setTimeout(async () => {
                    const ok = await movePromptToCategory(promptIdToMove, targetId, fallbackName, position);
                    if (ok) {
                        const label = sel.selectedOptions?.[0]?.textContent || 'folder';
                        notify(`Moved to ${position} of "${label}"`, 'success');
                    }
                }, 160);
            });
        }
    }

    function bindEditPopupHooks() {
        // Capture which prompt is being opened (or null when creating a new prompt)
        document.addEventListener('click', (e) => {
            const target = e.target;
            if (!target) return;

            const editTrigger = target.closest('.prompt-manager-edit-action, .prompt-manager-inspect-action');
            if (editTrigger) {
                const li = editTrigger.closest(PROMPT_SELECTOR);
                if (li && !li.classList.contains('stpc-category-header')) {
                    editingPromptId = li.getAttribute('data-pm-identifier');
                } else if (li && editTrigger.classList.contains('prompt-manager-edit-action')) {
                    editingPromptId = li.getAttribute('data-pm-identifier');
                }
                setTimeout(injectEditPopupFolderPicker, 60);
                setTimeout(injectEditPopupFolderPicker, 220);
                return;
            }

            if (target.closest('#completion_prompt_manager_new_prompt, .completion_prompt_manager_popup_entry_form_new')) {
                editingPromptId = null;
                setTimeout(injectEditPopupFolderPicker, 60);
                setTimeout(injectEditPopupFolderPicker, 220);
            }
        }, true);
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

    async function removePromptsFromCurrentPreset(identifiers) {
        const oai = getOaiSettings();
        if (!oai || !Array.isArray(oai.prompts)) return;
        const idSet = new Set(identifiers);

        oai.prompts = oai.prompts.filter((p) => !idSet.has(p.identifier) || p.system_prompt || p.marker);
        if (Array.isArray(oai.prompt_order)) {
            for (const entry of oai.prompt_order) {
                if (Array.isArray(entry.order)) {
                    entry.order = entry.order.filter((item) => !idSet.has(item.identifier));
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

        if (settings.cutOnBox) {
            await removePromptsFromCurrentPreset([record.identifier]);
            notify(`Cut & boxed "${record.name}"`, 'success');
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
            await removePromptsFromCurrentPreset(allRecs.map((r) => r.identifier));
            notify(`Cut & boxed "${headerRec.name}" (${childRecs.length} toggles)`, 'success');
        } else {
            notify(`Boxed "${headerRec.name}" (${childRecs.length} toggles)`, 'success');
        }
    }

    async function injectPromptsIntoCurrentPreset(promptRecords) {
        const oai = getOaiSettings();
        if (!oai || !Array.isArray(oai.prompts)) {
            notify('Could not access active Chat Completion preset.', 'error');
            return false;
        }

        const activeOrder = findActivePromptOrderArray(oai);

        for (const rec of promptRecords) {
            const newId = 'stpc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
            const clone = structuredClone(rec);
            const wasEnabled = clone.enabled !== false;
            delete clone.enabled;

            clone.identifier = newId;
            clone.system_prompt = false;
            clone.marker = false;

            oai.prompts.push(clone);
            activeOrder.push({ identifier: newId, enabled: wasEnabled });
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
            empty.style.cssText = 'opacity:0.7; font-size:0.8em; text-align:center; padding:8px;';
            empty.textContent = 'Box is empty. Tap the box icon on any prompt or category to stash it, switch presets, then unbox!';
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
            copyBtn.title = 'Unbox and keep a copy in Box';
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
       WHOLE-CATEGORY & PROMPT DRAG & DROP HOOK (ZERO-FREEZE)
       ======================================================================== */

    function bindSortableHooks(listEl) {
        const $ = window.jQuery || window.$;
        if (!$ || listEl.dataset.stpcDragBound === '1') return;
        listEl.dataset.stpcDragBound = '1';

        const $list = $(listEl);

        // Pre-pause observer immediately on touchstart/pointerdown of drag handle to prevent mobile lag
        const onHandleDown = (e) => {
            if (!e.target || !e.target.closest('.drag-handle')) return;
            isDragging = true;
            clearTimeout(renderTimer);
            pauseObserver();
            listEl.classList.add('stpc-dragging');
        };
        const onHandleRelease = () => {
            // If user tapped without triggering sortstart/sortstop, safely restore after a tick
            setTimeout(() => {
                if (isDragging && !document.querySelector('.ui-sortable-helper')) {
                    isDragging = false;
                    listEl.classList.remove('stpc-dragging');
                    resumeObserver();
                }
            }, 120);
        };
        listEl.addEventListener('pointerdown', onHandleDown, { passive: true });
        listEl.addEventListener('touchstart', onHandleDown, { passive: true });
        window.addEventListener('pointerup', onHandleRelease, { passive: true });
        window.addEventListener('touchend', onHandleRelease, { passive: true });
        window.addEventListener('pointercancel', onHandleRelease, { passive: true });

        $list.on('sortstart.stpc', function (_event, ui) {
            // Pause observer for ALL drags (both normal prompts & category headers)
            isDragging = true;
            clearTimeout(renderTimer);
            pauseObserver();
            listEl.classList.add('stpc-dragging');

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
            // Collapse children while dragging the header so dragging stays silky smooth
            for (const child of dragContext.children) {
                child.classList.add('stpc-hidden-child');
            }
        });

        $list.on('sortstop.stpc', function () {
            isDragging = false;
            listEl.classList.remove('stpc-dragging');

            if (dragContext) {
                const { header, children } = dragContext;
                dragContext = null;

                let anchor = header;
                for (const child of children) {
                    anchor.after(child);
                    anchor = child;
                }
                triggerSortableUpdate(listEl, header);
            }

            resumeObserver();
            scheduleApply(80);
        });
    }

    /* ========================================================================
       TOOLBAR UI (COMPACT SINGLE-FLOW BAR)
       ======================================================================== */

    function ensureToolbar(listEl) {
        const parent = listEl.parentElement;
        if (!parent) return;

        let toolbar = document.getElementById('stpc-toolbar');
        if (toolbar && toolbar.parentElement === parent) {
            return;
        }

        document.getElementById('stpc-toolbar')?.remove();
        document.getElementById('stpc-box-panel')?.remove();
        document.getElementById('stpc-add-bar')?.remove();

        toolbar = document.createElement('div');
        toolbar.id = 'stpc-toolbar';
        toolbar.innerHTML = `
            <input type="text" class="stpc-search" id="stpc-search-input" placeholder="Search..." />
            <button type="button" class="stpc-btn stpc-btn-icon" id="stpc-reorder-toggle" title="Toggle Reorder Mode (Up/Down arrows)">
                <i class="fa-solid fa-up-down"></i>
            </button>
            <button type="button" class="stpc-btn stpc-btn-icon" id="stpc-expand-all" title="Expand all categories">
                <i class="fa-solid fa-angles-down"></i>
            </button>
            <button type="button" class="stpc-btn stpc-btn-icon" id="stpc-collapse-all" title="Collapse all categories">
                <i class="fa-solid fa-angles-up"></i>
            </button>
            <button type="button" class="stpc-btn" id="stpc-box-toggle" title="Open Prompt Box">
                <i class="fa-solid fa-box-archive"></i>
                <span class="stpc-box-badge empty" id="stpc-box-badge">0</span>
            </button>
            <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-add-cat-toggle" title="Create a new category">
                <i class="fa-solid fa-folder-plus"></i>
            </button>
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

        const reorderBtn = toolbar.querySelector('#stpc-reorder-toggle');
        reorderBtn.classList.toggle('stpc-active', reorderMode);
        reorderBtn.addEventListener('click', () => {
            reorderMode = !reorderMode;
            reorderBtn.classList.toggle('stpc-active', reorderMode);
            const currentList = document.querySelector(LIST_SELECTOR);
            if (currentList) {
                currentList.classList.toggle('stpc-reorder-mode', reorderMode);
            }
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
       MAIN DECORATION PASS (LIGHTWEIGHT & NON-REENTRANT)
       ======================================================================== */

    function applyCategories() {
        if (isApplying || isDragging || !settings?.enabled) return;

        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;

        isApplying = true;
        // CRITICAL: Disconnect observer BEFORE mutating DOM so our own changes
        // never queue an async MutationObserver loop.
        pauseObserver();

        try {
            ensureToolbar(listEl);
            bindSortableHooks(listEl);
            renderBoxPanel();
            listEl.classList.toggle('stpc-reorder-mode', reorderMode);

            const { items, groups } = parseGroups(listEl);
            const collapsedMap = getCollapsedMap();
            const headerSet = new Set(groups.map((g) => g.header));
            const childSet = new Set();

            // 1. Decorate category headers & their children
            for (const group of groups) {
                const header = group.header;
                const isCollapsed = collapsedMap[group.id] ?? settings.collapseByDefault;
                const activeCount = group.children.filter((c) => isPromptEnabled(c)).length;
                const totalCount = group.children.length;

                header.classList.add('stpc-category-header');
                header.classList.remove('stpc-child-prompt', 'stpc-hidden-child');
                header.classList.toggle('stpc-collapsed', isCollapsed && !searchQuery);

                // Inject header chevron & badge only once; update badge text in-place
                const nameContainer = header.querySelector('.completion_prompt_manager_prompt_name');
                if (nameContainer) {
                    let chevron = nameContainer.querySelector('.stpc-chevron');
                    if (!chevron) {
                        chevron = document.createElement('span');
                        chevron.className = 'stpc-chevron';
                        chevron.textContent = '▸';
                        chevron.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            toggleCategoryCollapse(getPromptId(header));
                        });
                        nameContainer.prepend(chevron);
                    }
                    chevron.title = isCollapsed ? 'Expand category' : 'Collapse category';

                    const nameLink = nameContainer.querySelector('a.prompt-manager-inspect-action');
                    if (nameLink && nameLink.dataset.stpcClickBound !== '1') {
                        nameLink.dataset.stpcClickBound = '1';
                        nameLink.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            toggleCategoryCollapse(getPromptId(header));
                        });
                    }

                    let badge = nameContainer.querySelector('.stpc-count-badge');
                    if (!badge) {
                        badge = document.createElement('span');
                        badge.className = 'stpc-count-badge';
                        nameContainer.appendChild(badge);
                    }
                    const badgeText = `${activeCount}/${totalCount}`;
                    if (badge.textContent !== badgeText) {
                        badge.textContent = badgeText;
                    }
                    badge.title = `${activeCount} enabled out of ${totalCount} prompts`;
                }

                // Inject compact header controls (Up, Down, Eye batch toggle, Box category) only once
                const controls = header.querySelector('.prompt_manager_prompt_controls');
                if (controls) {
                    // Remove single-prompt controls if this row became a header
                    controls.querySelector('.stpc-prompt-box-btn')?.remove();
                    controls.querySelector('.stpc-prompt-up-btn')?.remove();
                    controls.querySelector('.stpc-prompt-down-btn')?.remove();

                    let boxCatBtn = controls.querySelector('.stpc-cat-box-btn');
                    if (!boxCatBtn) {
                        boxCatBtn = document.createElement('span');
                        boxCatBtn.className = 'stpc-cat-ctrl stpc-cat-box-btn fa-solid fa-box-archive';
                        boxCatBtn.title = 'Box entire category';
                        boxCatBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            const latest = parseGroups(listEl).groups.find((g) => g.header === header);
                            if (latest) boxCategoryGroup(latest);
                        });
                        controls.prepend(boxCatBtn);
                    }

                    let batchBtn = controls.querySelector('.stpc-cat-eye-btn');
                    if (!batchBtn) {
                        batchBtn = document.createElement('span');
                        batchBtn.className = 'stpc-cat-ctrl stpc-cat-eye-btn fa-solid';
                        batchBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            const latest = parseGroups(listEl).groups.find((g) => g.header === header);
                            if (latest) batchToggleCategory(latest);
                        });
                        controls.prepend(batchBtn);
                    }
                    batchBtn.classList.toggle('fa-eye', activeCount > 0);
                    batchBtn.classList.toggle('fa-eye-slash', activeCount === 0);
                    batchBtn.title = activeCount > 0 ? 'Disable all in category' : 'Enable all in category';

                    let downBtn = controls.querySelector('.stpc-cat-down-btn');
                    if (!downBtn) {
                        downBtn = document.createElement('span');
                        downBtn.className = 'stpc-cat-ctrl stpc-move-btn stpc-cat-down-btn fa-solid fa-arrow-down';
                        downBtn.title = 'Move category down';
                        downBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            moveCategory(listEl, header, 1);
                        });
                        controls.prepend(downBtn);
                    }

                    let upBtn = controls.querySelector('.stpc-cat-up-btn');
                    if (!upBtn) {
                        upBtn = document.createElement('span');
                        upBtn.className = 'stpc-cat-ctrl stpc-move-btn stpc-cat-up-btn fa-solid fa-arrow-up';
                        upBtn.title = 'Move category up';
                        upBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            moveCategory(listEl, header, -1);
                        });
                        controls.prepend(upBtn);
                    }
                }

                // Update children visibility & search state
                let anyChildMatches = false;
                const headerMatches = !searchQuery || getPromptName(header).toLowerCase().includes(searchQuery);

                for (const child of group.children) {
                    childSet.add(child);
                    child.classList.add('stpc-child-prompt');
                    child.classList.remove('stpc-category-header', 'stpc-collapsed');

                    const childMatches = !searchQuery || headerMatches || getPromptName(child).toLowerCase().includes(searchQuery);
                    if (searchQuery) {
                        child.classList.toggle('stpc-hidden-search', !childMatches);
                        child.classList.remove('stpc-hidden-child');
                        if (childMatches) anyChildMatches = true;
                    } else {
                        child.classList.remove('stpc-hidden-search');
                        child.classList.toggle('stpc-hidden-child', isCollapsed);
                    }
                }

                header.classList.toggle('stpc-hidden-search', Boolean(searchQuery && !headerMatches && !anyChildMatches));
            }

            // 2. Decorate non-header prompts (add Up/Down + Box icons once + handle ungrouped search)
            for (const li of items) {
                if (headerSet.has(li)) continue;

                if (!childSet.has(li)) {
                    li.classList.remove('stpc-category-header', 'stpc-collapsed', 'stpc-child-prompt', 'stpc-hidden-child');
                    li.classList.toggle('stpc-hidden-search', Boolean(searchQuery && !getPromptName(li).toLowerCase().includes(searchQuery)));
                }

                const controls = li.querySelector('.prompt_manager_prompt_controls');
                if (controls && !controls.querySelector('.stpc-prompt-box-btn')) {
                    controls.querySelector('.stpc-cat-box-btn')?.remove();
                    controls.querySelector('.stpc-cat-eye-btn')?.remove();
                    controls.querySelector('.stpc-cat-up-btn')?.remove();
                    controls.querySelector('.stpc-cat-down-btn')?.remove();

                    const boxPromptBtn = document.createElement('span');
                    boxPromptBtn.className = 'stpc-cat-ctrl stpc-prompt-box-btn fa-solid fa-box-archive';
                    boxPromptBtn.title = 'Box this toggle';
                    boxPromptBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        boxSinglePrompt(li);
                    });
                    controls.prepend(boxPromptBtn);

                    const downPromptBtn = document.createElement('span');
                    downPromptBtn.className = 'stpc-cat-ctrl stpc-move-btn stpc-prompt-down-btn fa-solid fa-arrow-down';
                    downPromptBtn.title = 'Move prompt down';
                    downPromptBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        moveSinglePrompt(listEl, li, 1);
                    });
                    controls.prepend(downPromptBtn);

                    const upPromptBtn = document.createElement('span');
                    upPromptBtn.className = 'stpc-cat-ctrl stpc-move-btn stpc-prompt-up-btn fa-solid fa-arrow-up';
                    upPromptBtn.title = 'Move prompt up';
                    upPromptBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        moveSinglePrompt(listEl, li, -1);
                    });
                    controls.prepend(upPromptBtn);
                }
            }
        } catch (err) {
            console.error('[ST Prompt Categories] Render error:', err);
        } finally {
            isApplying = false;
            resumeObserver();
        }
    }

    function scheduleApply(delay = 80) {
        if (isDragging) return;
        clearTimeout(renderTimer);
        renderTimer = setTimeout(applyCategories, delay);
    }

    /* ========================================================================
       PERSISTENT CONTAINER OBSERVER (PAUSED DURING DRAGS & OWN MUTATIONS)
       ======================================================================== */

    function pauseObserver() {
        if (containerObserver) {
            containerObserver.disconnect();
        }
    }

    function resumeObserver() {
        const container = document.querySelector(CONTAINER_SELECTOR);
        if (!container || !containerObserver) return;
        containerObserver.observe(container, { childList: true, subtree: true });
    }

    function attachContainerObserver() {
        const container = document.querySelector(CONTAINER_SELECTOR);
        if (!container) return false;

        if (!containerObserver) {
            containerObserver = new MutationObserver((mutations) => {
                if (isApplying || isDragging) return;
                // Only react to structural DOM changes inside the prompt list/manager
                for (const m of mutations) {
                    if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
                        scheduleApply(80);
                        return;
                    }
                }
            });
        }

        resumeObserver();
        return true;
    }

    /* ========================================================================
       BOOTSTRAPPING
       ======================================================================== */

    function boot() {
        loadSettings();
        injectStyles();
        bindEditPopupHooks();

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
