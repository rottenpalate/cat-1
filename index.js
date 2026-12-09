/**
 * SillyTavern Prompt Categories (Lumiverse-style Dropdowns)
 * ---------------------------------------------------------
 * Turns separator prompts (e.g., "=== ⚙️ 1 Core", "====== 2. AUTHORS", "--- Section")
 * or manually marked headers in Chat Completion Prompt Manager into collapsible
 * dropdown categories with:
 *   - Expand / Collapse dropdowns (state remembered per preset)
 *   - Active / Total prompt counters
 *   - One-click category batch toggle (enable/disable all prompts inside)
 *   - Whole-category drag-and-drop reordering & Up/Down quick-move buttons
 *   - "+ Add Category" button & live search filter
 *   - Zero modification to your preset format (100% compatible with SillyTavern)
 */
(function () {
    'use strict';

    const MODULE_NAME = 'st_prompt_categories';
    const LIST_SELECTOR = '#completion_prompt_manager_list';
    const MANAGER_SELECTOR = '#completion_prompt_manager';
    const PROMPT_SELECTOR = 'li.completion_prompt_manager_prompt';

    const DEFAULT_SETTINGS = {
        enabled: true,
        // Matches ===, ---, ###, ━━, ──, or folder emojis at the start of a prompt name
        headerPattern: '^(?:={3,}|-{3,}|#{2,}|━{2,}|─{2,}|📂|📁)',
        collapseByDefault: false,
        showMoveButtons: true,
        collapsedByPreset: {},
        manualHeaders: {},
    };

    let settings = null;
    let observer = null;
    let renderTimer = null;
    let searchQuery = '';
    let dragContext = null;

    /* -------------------------------------------------------
       SETTINGS & HELPERS
       ------------------------------------------------------- */
    function getContextSafe() {
        try {
            return window.SillyTavern?.getContext?.() || null;
        } catch {
            return null;
        }
    }

    function loadSettings() {
        const ctx = getContextSafe();
        if (ctx && ctx.extensionSettings) {
            if (!ctx.extensionSettings[MODULE_NAME]) {
                ctx.extensionSettings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
            }
            settings = Object.assign(structuredClone(DEFAULT_SETTINGS), ctx.extensionSettings[MODULE_NAME]);
            ctx.extensionSettings[MODULE_NAME] = settings;
        } else {
            try {
                const raw = localStorage.getItem(MODULE_NAME);
                settings = Object.assign(structuredClone(DEFAULT_SETTINGS), raw ? JSON.parse(raw) : {});
            } catch {
                settings = structuredClone(DEFAULT_SETTINGS);
            }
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

    function getCurrentPresetKey() {
        const presetSelect = document.querySelector('#settings_preset_openai');
        if (presetSelect && presetSelect.selectedOptions?.[0]) {
            return presetSelect.selectedOptions[0].textContent.trim() || 'default';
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

    function getPromptId(li) {
        return li.getAttribute('data-pm-identifier') || getPromptName(li);
    }

    function getPromptName(li) {
        const nameEl = li.querySelector('.completion_prompt_manager_prompt_name a, .completion_prompt_manager_prompt_name');
        return (nameEl?.textContent || '').trim();
    }

    function isPromptEnabled(li) {
        if (li.classList.contains('completion_prompt_manager_prompt_disabled')) return false;
        const toggle = li.querySelector('.prompt-manager-toggle-action');
        if (toggle) {
            return toggle.classList.contains('fa-toggle-on');
        }
        return true;
    }

    function isCategoryHeader(li) {
        const id = getPromptId(li);
        if (settings.manualHeaders[id] === true) return true;
        if (settings.manualHeaders[id] === false) return false;
        const name = getPromptName(li);
        if (!name) return false;
        try {
            const regex = new RegExp(settings.headerPattern, 'i');
            return regex.test(name);
        } catch {
            return /^(?:={3,}|-{3,}|#{2,})/.test(name);
        }
    }

    /* -------------------------------------------------------
       INJECT STYLES (Self-contained CSS)
       ------------------------------------------------------- */
    function injectStyles() {
        if (document.getElementById('stpc-styles')) return;
        const style = document.createElement('style');
        style.id = 'stpc-styles';
        style.textContent = `
            #stpc-toolbar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px;
                padding: 7px 8px;
                margin-bottom: 6px;
                background: var(--SmartThemeBlurTintColor, rgba(20, 22, 28, 0.7));
                border: 1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.12));
                border-radius: 8px;
            }
            #stpc-toolbar .stpc-search {
                flex: 1;
                min-width: 130px;
                height: 28px;
                padding: 2px 8px;
                font-size: 0.85em;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.16));
                background: var(--SmartThemeBodyColor, rgba(0,0,0,0.35));
                color: var(--SmartThemeBodyColor, inherit);
                color: inherit;
            }
            #stpc-toolbar .stpc-btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                height: 28px;
                padding: 0 9px;
                font-size: 0.8em;
                font-weight: 600;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.16));
                background: rgba(255,255,255,0.06);
                color: inherit;
                cursor: pointer;
                transition: background 0.15s ease, border-color 0.15s ease;
            }
            #stpc-toolbar .stpc-btn:hover {
                background: rgba(255,255,255,0.14);
            }
            #stpc-toolbar .stpc-btn-accent {
                background: rgba(167, 139, 250, 0.22);
                border-color: rgba(167, 139, 250, 0.55);
            }
            #stpc-add-bar {
                display: none;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px;
                padding: 7px 8px;
                margin-bottom: 6px;
                background: rgba(167, 139, 250, 0.08);
                border: 1px solid rgba(167, 139, 250, 0.35);
                border-radius: 8px;
            }
            #stpc-add-bar.open {
                display: flex;
            }
            #stpc-add-bar input {
                flex: 1;
                min-width: 150px;
                height: 28px;
                padding: 2px 8px;
                border-radius: 6px;
                border: 1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.2));
                background: rgba(0,0,0,0.35);
                color: inherit;
                font-size: 0.85em;
            }

            /* Category Header Row */
            ${LIST_SELECTOR} li.stpc-category-header {
                margin-top: 6px !important;
                border-radius: 9px !important;
                border: 1px solid rgba(167, 139, 250, 0.32) !important;
                background: linear-gradient(180deg, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0.03) 100%) !important;
                transition: border-color 0.15s ease, background 0.15s ease;
            }
            ${LIST_SELECTOR} li.stpc-category-header.stpc-collapsed {
                border-color: var(--SmartThemeBorderColor, rgba(255,255,255,0.14)) !important;
            }
            ${LIST_SELECTOR} li.stpc-category-header .completion_prompt_manager_prompt_name {
                font-weight: 700 !important;
                cursor: pointer !important;
            }

            /* Chevron & Badges injected inside header */
            .stpc-chevron {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 22px;
                height: 22px;
                margin-right: 5px;
                border-radius: 5px;
                background: rgba(255,255,255,0.08);
                cursor: pointer;
                font-size: 0.78em;
                transition: transform 0.16s ease, background 0.15s ease;
                flex-shrink: 0;
            }
            .stpc-category-header:not(.stpc-collapsed) .stpc-chevron {
                transform: rotate(90deg);
                background: rgba(167, 139, 250, 0.25);
            }
            .stpc-count-badge {
                display: inline-flex;
                align-items: center;
                padding: 1px 7px;
                margin-left: 6px;
                border-radius: 99px;
                font-size: 0.75em;
                font-weight: 600;
                background: rgba(255,255,255,0.09);
                opacity: 0.85;
                flex-shrink: 0;
            }
            .stpc-cat-ctrl {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 22px;
                height: 22px;
                border-radius: 5px;
                cursor: pointer;
                opacity: 0.75;
                transition: opacity 0.15s ease, background 0.15s ease;
                margin-left: 2px;
                font-size: 0.85em;
            }
            .stpc-cat-ctrl:hover {
                opacity: 1;
                background: rgba(255,255,255,0.12);
            }

            /* Child Prompts inside a Category */
            ${LIST_SELECTOR} li.stpc-child-prompt {
                margin-left: 14px !important;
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

    /* -------------------------------------------------------
       TRIGGER SILLYTAVERN SORTABLE SAVE
       ------------------------------------------------------- */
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
            console.warn('[ST Prompt Categories] Could not trigger sortable update:', err);
        }
    }

    /* -------------------------------------------------------
       GROUP PARSING
       ------------------------------------------------------- */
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

    /* -------------------------------------------------------
       CATEGORY ACTIONS (Toggle, Collapse, Move Up/Down)
       ------------------------------------------------------- */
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
        const targetState = !anyEnabled; // If any are ON, turn all OFF; else turn all ON

        for (const child of group.children) {
            if (isPromptEnabled(child) !== targetState) {
                const toggleBtn = child.querySelector('.prompt-manager-toggle-action');
                if (toggleBtn) toggleBtn.click();
            }
        }
        scheduleApply();
    }

    function moveCategory(listEl, groupIndex, direction) {
        const { groups } = parseGroups(listEl);
        const targetIndex = groupIndex + direction;
        if (targetIndex < 0 || targetIndex >= groups.length) return;

        const movingGroup = groups[groupIndex];
        const targetGroup = groups[targetIndex];
        const nodesToMove = [movingGroup.header, ...movingGroup.children];

        if (direction < 0) {
            // Move UP: insert before targetGroup.header
            const anchor = targetGroup.header;
            for (const node of nodesToMove) {
                listEl.insertBefore(node, anchor);
            }
        } else {
            // Move DOWN: insert after targetGroup's last child (or header)
            const lastNode = targetGroup.children.length
                ? targetGroup.children[targetGroup.children.length - 1]
                : targetGroup.header;
            const afterNode = lastNode.nextSibling;
            for (const node of nodesToMove) {
                listEl.insertBefore(node, afterNode);
            }
        }

        triggerSortableUpdate(listEl, movingGroup.header);
        scheduleApply();
    }

    /* -------------------------------------------------------
       CREATE NEW CATEGORY HEADER IN SILLYTAVERN
       ------------------------------------------------------- */
    function createNewCategoryPrompt(rawName) {
        const clean = rawName.trim();
        if (!clean) return;
        const formattedName = /^(?:={3,}|-{3,}|#{2,})/.test(clean) ? clean : `=== ${clean}`;

        // Trigger SillyTavern's native "New Prompt" button and pre-fill it cleanly
        const newPromptBtn = document.querySelector('#completion_prompt_manager_new_prompt, .completion_prompt_manager_popup_entry_form_new');
        if (newPromptBtn) {
            newPromptBtn.click();
            setTimeout(() => {
                const nameInput = document.querySelector('#completion_prompt_manager_popup_entry_form_name');
                const contentInput = document.querySelector('#completion_prompt_manager_popup_entry_form_prompt');
                if (nameInput) {
                    nameInput.value = formattedName;
                    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                if (contentInput && !contentInput.value) {
                    contentInput.value = '';
                }
            }, 80);
        }
    }

    /* -------------------------------------------------------
       WHOLE-CATEGORY DRAG & DROP HOOK
       ------------------------------------------------------- */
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
            // Hide children while dragging the category header
            for (const child of dragContext.children) {
                child.classList.add('stpc-hidden-child');
            }
        });

        $list.on('sortstop.stpc', function () {
            if (!dragContext) return;
            const { header, children } = dragContext;
            dragContext = null;

            // Re-attach all children immediately after the dropped header
            let anchor = header;
            for (const child of children) {
                anchor.after(child);
                anchor = child;
            }

            // Force SillyTavern to re-read DOM order and persist to preset
            triggerSortableUpdate(listEl, header);
            scheduleApply();
        });
    }

    /* -------------------------------------------------------
       TOOLBAR UI
       ------------------------------------------------------- */
    function ensureToolbar(listEl) {
        const parent = listEl.parentElement;
        if (!parent) return;

        if (!document.getElementById('stpc-toolbar')) {
            const toolbar = document.createElement('div');
            toolbar.id = 'stpc-toolbar';
            toolbar.innerHTML = `
                <input type="text" class="stpc-search" id="stpc-search-input" placeholder="Filter prompts..." />
                <button type="button" class="stpc-btn" id="stpc-expand-all" title="Expand all categories">Expand</button>
                <button type="button" class="stpc-btn" id="stpc-collapse-all" title="Collapse all categories">Collapse</button>
                <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-add-cat-toggle" title="Create a new category header">+ Category</button>
            `;

            const addBar = document.createElement('div');
            addBar.id = 'stpc-add-bar';
            addBar.innerHTML = `
                <input type="text" id="stpc-new-cat-name" placeholder="e.g. ⚙️ 1. Core Rules" />
                <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-new-cat-create">Create</button>
                <button type="button" class="stpc-btn" id="stpc-new-cat-cancel">Cancel</button>
            `;

            parent.insertBefore(toolbar, listEl);
            parent.insertBefore(addBar, listEl);

            toolbar.querySelector('#stpc-search-input').addEventListener('input', (e) => {
                searchQuery = e.target.value.trim().toLowerCase();
                applyCategories();
            });
            toolbar.querySelector('#stpc-expand-all').addEventListener('click', () => setAllCollapsed(false));
            toolbar.querySelector('#stpc-collapse-all').addEventListener('click', () => setAllCollapsed(true));
            toolbar.querySelector('#stpc-add-cat-toggle').addEventListener('click', () => {
                addBar.classList.toggle('open');
                if (addBar.classList.contains('open')) {
                    addBar.querySelector('#stpc-new-cat-name').focus();
                }
            });

            addBar.querySelector('#stpc-new-cat-create').addEventListener('click', () => {
                const input = addBar.querySelector('#stpc-new-cat-name');
                createNewCategoryPrompt(input.value);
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
    }

    /* -------------------------------------------------------
       MAIN RENDER / DECORATION PASS
       ------------------------------------------------------- */
    function applyCategories() {
        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl || !settings?.enabled) return;

        // Pause observer while mutating DOM
        if (observer) observer.disconnect();

        try {
            ensureToolbar(listEl);
            bindSortableHooks(listEl);

            const { items, groups } = parseGroups(listEl);
            const collapsedMap = getCollapsedMap();

            // Clean old extension classes/elements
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

            // Decorate each category group
            groups.forEach((group, groupIdx) => {
                const header = group.header;
                const isCollapsed = collapsedMap[group.id] ?? settings.collapseByDefault;
                const activeCount = group.children.filter((c) => isPromptEnabled(c)).length;
                const totalCount = group.children.length;

                header.classList.add('stpc-category-header');
                if (isCollapsed && !searchQuery) {
                    header.classList.add('stpc-collapsed');
                }

                // Inject chevron before prompt name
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

                    // Count badge (active/total)
                    const badge = document.createElement('span');
                    badge.className = 'stpc-count-badge';
                    badge.textContent = `${activeCount}/${totalCount}`;
                    badge.title = `${activeCount} enabled out of ${totalCount} prompts`;
                    nameContainer.appendChild(badge);
                }

                // Inject batch toggle + move up/down into controls area
                const controls = header.querySelector('.prompt_manager_prompt_controls');
                if (controls) {
                    const batchBtn = document.createElement('span');
                    batchBtn.className = 'stpc-cat-ctrl fa-solid ' + (activeCount > 0 ? 'fa-eye' : 'fa-eye-slash');
                    batchBtn.title = activeCount > 0 ? 'Disable all prompts in category' : 'Enable all prompts in category';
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

                // Search & collapse visibility for children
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

            // Filter ungrouped prompts if searching
            if (searchQuery) {
                for (const li of items) {
                    if (!li.classList.contains('stpc-category-header') && !li.classList.contains('stpc-child-prompt')) {
                        if (!getPromptName(li).toLowerCase().includes(searchQuery)) {
                            li.classList.add('stpc-hidden-search');
                        }
                    }
                }
            }
        } finally {
            observeList();
        }
    }

    function scheduleApply() {
        clearTimeout(renderTimer);
        renderTimer = setTimeout(applyCategories, 40);
    }

    function observeList() {
        const listEl = document.querySelector(LIST_SELECTOR);
        if (!listEl) return;
        if (!observer) {
            observer = new MutationObserver(() => {
                if (!dragContext) scheduleApply();
            });
        }
        observer.observe(listEl, { childList: true, subtree: false });
    }

    /* -------------------------------------------------------
       BOOTSTRAPPING
       ------------------------------------------------------- */
    function init() {
        loadSettings();
        injectStyles();

        const waitForList = setInterval(() => {
            const listEl = document.querySelector(LIST_SELECTOR);
            if (listEl) {
                clearInterval(waitForList);
                applyCategories();
            }
        }, 400);

        // Re-apply when switching presets
        document.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'settings_preset_openai') {
                setTimeout(applyCategories, 180);
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
