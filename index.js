/**
 * Prompt Categories - collapsible dropdown groups for SillyTavern's
 * Chat Completion prompt list. Purely visual: it never edits, renames,
 * reorders or toggles any prompt, and never changes what is sent to the model.
 *
 * A "divider" is any prompt whose name matches a pattern (default: starts
 * with ===, ━━━, --- or ———). Every prompt below a divider, up to the next
 * divider, becomes that category's content.
 */
import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const KEY = 'promptCategories';
const DEFAULT_PATTERN = '^\\s*(={3,}|━+|-{3,}|—{3,})';
const DEFAULTS = { enabled: true, startCollapsed: true, pattern: DEFAULT_PATTERN, collapsed: {} };

let observer = null;
let queued = false;
let cachedSrc = null;
let cachedRe = null;

function settings() {
    const s = (extension_settings[KEY] ??= {});
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (s[k] === undefined) s[k] = structuredClone(v);
    }
    return s;
}

function dividerRegex() {
    const src = settings().pattern || DEFAULT_PATTERN;
    if (src === cachedSrc && cachedRe) return cachedRe;
    cachedSrc = src;
    try { cachedRe = new RegExp(src, 'u'); }
    catch { cachedRe = new RegExp(DEFAULT_PATTERN, 'u'); }
    return cachedRe;
}

function nameEl(li) {
    return li.querySelector('.completion_prompt_manager_prompt_name');
}

// The element that holds the visible prompt title (inside the name cell).
function labelEl(li) {
    const el = nameEl(li);
    if (!el) return null;
    return el.querySelector('a.prompt-manager-inspect-action')
        || [...el.querySelectorAll('span')].find(n => !n.classList.contains('fa-solid') && n.textContent.trim())
        || null;
}

function promptName(li) {
    if (li.dataset.stcOrig) return li.dataset.stcOrig;
    const el = nameEl(li);
    if (!el) return '';
    return (el.getAttribute('data-pm-name') || el.textContent || '').trim();
}

// "========= ⚙️ Core =========" -> "⚙️ Core" (display only)
function cleanLabel(n) {
    return n.replace(/^[\s=━—\-]+/u, '').replace(/[\s=━—\-]+$/u, '').trim() || n;
}

function isCollapsed(key) {
    const s = settings();
    return key in s.collapsed ? !!s.collapsed[key] : !!s.startCollapsed;
}

function clean(list) {
    list.querySelectorAll('.stc-chev, .stc-count').forEach(n => n.remove());
    list.querySelectorAll('li').forEach(li => {
        const lab = labelEl(li);
        if (lab && lab.dataset.stcText) { lab.textContent = lab.dataset.stcText; delete lab.dataset.stcText; }
        li.classList.remove('stc-divider', 'stc-child', 'stc-hidden', 'stc-collapsed');
        delete li.dataset.stcKey;
        delete li.dataset.stcOrig;
    });
}

function apply() {
    queued = false;
    const list = document.getElementById('completion_prompt_manager_list');
    if (!list) return;

    // Never touch the list while a row is being dragged (this is what froze it).
    if (isDragging(list)) { schedule(250); return; }

    // Safety valve: if something keeps re-triggering us, back off instead of freezing the page.
    const now = Date.now();
    burst = burst.filter(t => now - t < 1000);
    if (burst.length > 15) { schedule(1000); return; }
    burst.push(now);

    observer?.disconnect();
    try {
        if (!settings().enabled) { clean(list); return; }

        const re = dividerRegex();
        const rows = [...list.children].filter(li =>
            li.classList.contains('completion_prompt_manager_prompt')
            && !li.classList.contains('ui-sortable-helper')
            && !li.classList.contains('ui-sortable-placeholder'));

        let current = null;   // { li, key, count }
        for (const li of rows) {
            const name = promptName(li);
            if (name && re.test(name)) {
                if (current) setCount(current);
                current = { li, key: name, count: 0 };
                li.classList.add('stc-divider');
                li.classList.remove('stc-child', 'stc-hidden');
                li.dataset.stcKey = name;
                li.dataset.stcOrig = name;
                li.classList.toggle('stc-collapsed', isCollapsed(name));
                decorate(li, name);
            } else if (current) {
                current.count++;
                li.classList.add('stc-child');
                li.classList.remove('stc-divider');
                li.classList.toggle('stc-hidden', isCollapsed(current.key));
            } else {
                li.classList.remove('stc-child', 'stc-hidden', 'stc-divider');
            }
        }
        if (current) setCount(current);
    } finally {
        observe();
    }
}

// Everything lives INSIDE the name cell, so SillyTavern's 3-column row grid is untouched.
function decorate(li, name) {
    const cell = nameEl(li);
    if (!cell) return;
    if (!cell.querySelector('.stc-chev')) {
        const chev = document.createElement('i');
        chev.className = 'fa-solid fa-chevron-right stc-chev';
        cell.insertBefore(chev, cell.firstChild);
    }
    if (!cell.querySelector('.stc-count')) {
        const c = document.createElement('b');
        c.className = 'stc-count';
        cell.appendChild(c);
    }
    const lab = labelEl(li);
    if (lab && !lab.dataset.stcText) {
        lab.dataset.stcText = lab.textContent;
        lab.textContent = cleanLabel(name);
    }
}

function setCount({ li, count }) {
    const c = li.querySelector('.stc-count');
    if (c) c.textContent = String(count);
}

let timer = null;
let burst = [];

function isDragging(list) {
    return !!list.querySelector('.ui-sortable-helper, .ui-sortable-placeholder');
}

function schedule(delay = 60) {
    if (timer) return;
    timer = setTimeout(() => { timer = null; apply(); }, delay);
}

function observe() {
    const target = document.getElementById('completion_prompt_manager') || document.body;
    if (!observer) observer = new MutationObserver(() => schedule());
    observer.observe(target, { childList: true, subtree: true });
}

function setAll(collapsed) {
    const s = settings();
    document.querySelectorAll('#completion_prompt_manager_list li.stc-divider').forEach(li => {
        s.collapsed[li.dataset.stcKey] = collapsed;
    });
    saveSettingsDebounced();
    apply();
}

function buildSettings() {
    const s = settings();
    const html = `
    <div class="stc-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Prompt Categories</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label"><input id="stc_enabled" type="checkbox" ${s.enabled ? 'checked' : ''}><span>Enable categories</span></label>
                <label class="checkbox_label"><input id="stc_start_collapsed" type="checkbox" ${s.startCollapsed ? 'checked' : ''}><span>New categories start collapsed</span></label>
                <small>Divider name pattern (regex)</small>
                <input id="stc_pattern" class="text_pole" type="text" value="">
                <div class="stc-buttons">
                    <div id="stc_collapse_all" class="menu_button">Collapse all</div>
                    <div id="stc_expand_all" class="menu_button">Expand all</div>
                    <div id="stc_reset_pattern" class="menu_button">Reset pattern</div>
                </div>
                <small>Visual only. Never edits or reorders your prompts.</small>
            </div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);
    $('#stc_pattern').val(s.pattern);

    $('#stc_enabled').on('change', function () { s.enabled = this.checked; saveSettingsDebounced(); apply(); });
    $('#stc_start_collapsed').on('change', function () { s.startCollapsed = this.checked; saveSettingsDebounced(); apply(); });
    $('#stc_pattern').on('input', function () { s.pattern = this.value; saveSettingsDebounced(); apply(); });
    $('#stc_reset_pattern').on('click', () => { s.pattern = DEFAULT_PATTERN; $('#stc_pattern').val(DEFAULT_PATTERN); saveSettingsDebounced(); apply(); });
    $('#stc_collapse_all').on('click', () => setAll(true));
    $('#stc_expand_all').on('click', () => setAll(false));
}

jQuery(() => {
    settings();
    buildSettings();

    // Tap a category title to fold it. Capture phase so it wins over the title's "edit" link;
    // the pencil icon still opens the editor.
    document.addEventListener('click', (e) => {
        const cell = e.target.closest?.('#completion_prompt_manager_list li.stc-divider .completion_prompt_manager_prompt_name');
        if (!cell) return;
        const li = cell.closest('li');
        const key = li?.dataset.stcKey;
        if (!key) return;
        e.preventDefault();
        e.stopPropagation();
        settings().collapsed[key] = !isCollapsed(key);
        saveSettingsDebounced();
        apply();
    }, true);

    // After a drop, re-apply once SillyTavern has finished re-rendering.
    $(document).on('sortstop', '#completion_prompt_manager_list', () => schedule(300));

    observe();
    apply();
});
