/**
 * SillyTavern Prompt Categories (Lumiverse-style Dropdowns + Prompt Box)
 * ----------------------------------------------------------------------
 * Turns separator prompts (e.g., "=== ⚙️ 1 Core", "====== 2. AUTHORS", "--- Section")
 * or manually marked headers in Chat Completion Prompt Manager into collapsible
 * dropdown categories with:
 *   - Expand / Collapse dropdowns (state remembered per preset)
 *   - Active / Total prompt counters
 *   - One-click category batch toggle (enable/disable all prompts inside)
 *   - Whole-category drag-and-drop reordering & Up/Down quick-move buttons
 *   - Prompt Box (Stash & Unbox): Box single toggles or entire categories,
 *     switch presets, and Unbox them directly into the new preset without copy-pasting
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
        boxedItems: [],
    };

    let settings = null;
    let observer = null;
    let renderTimer = null;
    let searchQuery = '';
    let dragContext = null;
    let boxPanelOpen = false;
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

            /* Prompt Box Panel */
            #stpc-box-panel {
                display: none;
                flex-direction: column;
                gap: 7px;
                padding: 9px 10px;
                margin-bottom: 8px;
                background: rgba(167, 139, 250, 0.08);
                border: 1px solid rgba(167, 139, 250, 0.4);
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
                font-size: 0.85em;
                font-weight: 700;
            }
            .stpc-box-items {
                display: flex;
                flex-direction: column;
                gap: 5px;
                max-height: 210px;
                overflow-y: auto;
            }
            .stpc-box-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 6px 8px;
                border-radius: 6px;
                background: rgba(0,0,0,0.28);
                border: 1px solid rgba(255,255,255,0.1);
                font-size: 0.84em;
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
                background: rgba(167, 139, 250, 0.85);
                color: #111;
                font-size: 0.78em;
                font-weight: 700;
            }
            .stpc-box-badge.empty {
                background: rgba(255,255,255,0.14);
                color: inherit;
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
       PROMPT BOX (STASH & UNBOX ACROSS PRESETS)
       ------------------------------------------------------- */
    function getOaiSettings() {
        const ctx = getContextSafe();
        return ctx?.chatCompletionSettings || null;
    }

    function notifyUser(message, type = 'info') {
        if (window.toastr && typeof window.toastr[type] === 'function') {
            window.toastr[type](message, 'Prompt Box');
        } else {
            console.log(`[ST Prompt Categories] ${message}`);
        }
    }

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

        // Fallback minimal record if oai_settings wasn't directly readable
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

    function boxSinglePrompt(li) {
        const record = extractPromptRecord(li);
        if (!Array.isArray(settings.boxedItems)) settings.boxedItems = [];

        settings.boxedItems.push({
            boxId: 'box_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
            type: 'prompt',
            label: record.name || 'Unnamed Prompt',
            sourcePreset: getCurrentPresetKey(),
            prompts: [record],
        });
        saveSettings();
        renderBoxPanel();
        notifyUser(`Boxed "${record.name}"`, 'success');
    }

    function boxCategoryGroup(group) {
        const headerRec = extractPromptRecord(group.header);
        const childRecs = group.children.map((c) => extractPromptRecord(c));
        if (!Array.isArray(settings.boxedItems)) settings.boxedItems = [];

        settings.boxedItems.push({
            boxId: 'box_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
            type: 'category',
            label: headerRec.name || 'Unnamed Category',
            sourcePreset: getCurrentPresetKey(),
            prompts: [headerRec, ...childRecs],
        });
        saveSettings();
        renderBoxPanel();
        notifyUser(`Boxed category "${headerRec.name}" (${childRecs.length} prompts)`, 'success');
    }

    async function injectPromptsIntoCurrentPreset(promptRecords) {
        const ctx = getContextSafe();
        const oai = getOaiSettings();

        if (!oai || !Array.isArray(oai.prompts)) {
            notifyUser('Could not access active Chat Completion preset settings.', 'error');
            return false;
        }

        const addedEntries = [];
        for (const rec of promptRecords) {
            const newId = 'stpc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
            const clone = {
                ...structuredClone(rec),
                identifier: newId,
                system_prompt: false,
                marker: false,
            };
            oai.prompts.push(clone);
            addedEntries.push({ identifier: newId, enabled: rec.enabled !== false });
        }

        // Add to active prompt_order entries (ST uses 100001 as the global/default order bucket)
        if (!Array.isArray(oai.prompt_order)) {
            oai.prompt_order = [];
        }
        const targetCharIds = new Set([100001]);
        if (ctx?.characterId !== undefined && ctx?.characterId !== null) {
            const numId = Number(ctx.characterId);
            if (!Number.isNaN(numId)) targetCharIds.add(numId);
        }

        let updatedAnyOrder = false;
        for (const entry of oai.prompt_order) {
            if (targetCharIds.has(Number(entry.character_id)) && Array.isArray(entry.order)) {
                entry.order.push(...addedEntries.map((e) => ({ ...e })));
                updatedAnyOrder = true;
            }
        }
        if (!updatedAnyOrder) {
            oai.prompt_order.push({
                character_id: 100001,
                order: addedEntries.map((e) => ({ ...e })),
            });
        }

        // Persist to SillyTavern & refresh Prompt Manager UI
        try {
            const pm = ctx?.getPresetManager?.('openai');
            if (pm && typeof pm.savePreset === 'function') {
                const presetName = pm.getSelectedPresetName?.();
                if (presetName) {
                    await pm.savePreset(presetName, oai);
                }
            } else {
                const updateBtn = document.querySelector('#update_oai_preset');
                if (updateBtn) updateBtn.click();
            }
        } catch (err) {
            console.warn('[ST Prompt Categories] Preset save warning:', err);
        }

        ctx?.saveSettingsDebounced?.();

        // Trigger SillyTavern to re-render the Prompt Manager list from the updated preset
        const presetSelect = document.querySelector('#settings_preset_openai');
        if (presetSelect) {
            presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
        scheduleApply();
        return true;
    }

    async function unboxItem(boxId, keepInBox = false) {
        const idx = (settings.boxedItems || []).findIndex((b) => b.boxId === boxId);
        if (idx === -1) return;
        const item = settings.boxedItems[idx];

        const ok = await injectPromptsIntoCurrentPreset(item.prompts);
        if (!ok) return;

        if (!keepInBox) {
            settings.boxedItems.splice(idx, 1);
            saveSettings();
        }
        renderBoxPanel();
        notifyUser(`Unboxed "${item.label}" into "${getCurrentPresetKey()}"`, 'success');
    }

    async function unboxAllItems(keepInBox = false) {
        if (!settings.boxedItems?.length) return;
        const allRecords = settings.boxedItems.flatMap((b) => b.prompts);
        const count = settings.boxedItems.length;

        const ok = await injectPromptsIntoCurrentPreset(allRecords);
        if (!ok) return;

        if (!keepInBox) {
            settings.boxedItems = [];
            saveSettings();
        }
        renderBoxPanel();
        notifyUser(`Unboxed ${count} item(s) into "${getCurrentPresetKey()}"`, 'success');
    }

    function removeBoxedItem(boxId) {
        settings.boxedItems = (settings.boxedItems || []).filter((b) => b.boxId !== boxId);
        saveSettings();
        renderBoxPanel();
    }

    function renderBoxPanel() {
        const badge = document.getElementById('stpc-box-badge');
        const panel = document.getElementById('stpc-box-panel');
        const list = document.getElementById('stpc-box-items');
        const items = settings.boxedItems || [];

        if (badge) {
            badge.textContent = String(items.length);
            badge.classList.toggle('empty', items.length === 0);
        }
        if (!panel || !list) return;

        panel.classList.toggle('open', boxPanelOpen);
        list.innerHTML = '';

        if (!items.length) {
            const empty = document.createElement('div');
            empty.style.cssText = 'opacity:0.7; font-size:0.82em; text-align:center; padding:8px;';
            empty.textContent = 'Box is empty. Click the 📦 icon on any prompt or category to stash it here, then switch presets and unbox!';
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
            const countTxt = item.type === 'category' ? `${item.prompts.length - 1} toggles • ` : '';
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
            copyBtn.title = 'Unbox into current preset and keep a copy in Box';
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
                <div class="stpc-box-items" id="stpc-box-items"></div>
            `;

            const addBar = document.createElement('div');
            addBar.id = 'stpc-add-bar';
            addBar.innerHTML = `
                <input type="text" id="stpc-new-cat-name" placeholder="e.g. ⚙️ 1. Core Rules" />
                <button type="button" class="stpc-btn stpc-btn-accent" id="stpc-new-cat-create">Create</button>
                <button type="button" class="stpc-btn" id="stpc-new-cat-cancel">Cancel</button>
            `;

            parent.insertBefore(toolbar, listEl);
            parent.insertBefore(boxPanel, listEl);
            parent.insertBefore(addBar, listEl);

            toolbar.querySelector('#stpc-search-input').addEventListener('input', (e) => {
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
            renderBoxPanel();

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

                // Inject box button + batch toggle + move up/down into controls area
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

            // Add 📦 Box button to every non-header prompt row
            for (const li of items) {
                if (!li.classList.contains('stpc-category-header')) {
                    const controls = li.querySelector('.prompt_manager_prompt_controls');
                    if (controls) {
                        const boxPromptBtn = document.createElement('span');
                        boxPromptBtn.className = 'stpc-cat-ctrl fa-solid fa-box-archive';
                        boxPromptBtn.title = 'Box this prompt (move to another preset)';
                        boxPromptBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            boxSinglePrompt(li);
                        });
                        controls.prepend(boxPromptBtn);
                    }
                }
            }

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
