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

function promptName(li) {
    const el = li.querySelector('.completion_prompt_manager_prompt_name');
    if (!el) return '';
    return (el.getAttribute('data-pm-name') || el.textContent || '').trim();
}

function isCollapsed(key) {
    const s = settings();
    return key in s.collapsed ? !!s.collapsed[key] : !!s.startCollapsed;
}

function clean(list) {
    list.querySelectorAll('.stc-toggle').forEach(n => n.remove());
    list.querySelectorAll('li').forEach(li => {
        li.classList.remove('stc-divider', 'stc-child', 'stc-hidden', 'stc-collapsed');
        delete li.dataset.stcKey;
    });
}

function apply() {
    queued = false;
    const list = document.getElementById('completion_prompt_manager_list');
    if (!list) return;

    observer?.disconnect();
    try {
        if (!settings().enabled) { clean(list); return; }

        const re = dividerRegex();
        const rows = [...list.children].filter(li => li.classList.contains('completion_prompt_manager_prompt'));

        let current = null;   // { li, key, count }
        for (const li of rows) {
            const name = promptName(li);
            if (name && re.test(name)) {
                if (current) setCount(current);
                current = { li, key: name, count: 0 };
                li.classList.add('stc-divider');
                li.classList.remove('stc-child', 'stc-hidden');
                li.dataset.stcKey = name;
                li.classList.toggle('stc-collapsed', isCollapsed(name));
                if (!li.querySelector('.stc-toggle')) {
                    const t = document.createElement('span');
                    t.className = 'stc-toggle';
                    t.title = 'Show / hide this category';
                    t.innerHTML = '<i class="fa-solid fa-chevron-right"></i><span class="stc-count"></span>';
                    li.insertBefore(t, li.querySelector('.completion_prompt_manager_prompt_name') || li.firstChild);
                }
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

function setCount({ li, count }) {
    const c = li.querySelector('.stc-count');
    if (c) c.textContent = `(${count})`;
}

function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(apply);
}

function observe() {
    const target = document.getElementById('completion_prompt_manager') || document.body;
    if (!observer) observer = new MutationObserver(schedule);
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

    // Tap the arrow / count on a divider row to fold it.
    $(document).on('click', '.stc-toggle', function (e) {
        e.preventDefault();
        e.stopPropagation();
        const li = this.closest('li');
        const key = li?.dataset.stcKey;
        if (!key) return;
        settings().collapsed[key] = !isCollapsed(key);
        saveSettingsDebounced();
        apply();
    });

    observe();
    apply();
});
