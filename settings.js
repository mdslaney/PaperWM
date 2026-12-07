import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { AcceleratorParse } from './acceleratorparse.js';

/**
    Settings utility shared between the running extension and the preference UI.
    settings.js shouldn't depend on other modules (e.g with `imports` for other modules
    at the top).
 */

const KEYBINDINGS_KEY = 'org.gnome.shell.extensions.paperwm.keybindings';
const RESTORE_KEYBINDS_KEY = 'restore-keybinds';

// This is the value mutter uses for the keyvalue of above_tab
const META_KEY_ABOVE_TAB = 0x2f7259c9;

// position to open window at (e.g. to the right of current window)
export const OpenWindowPositions = { RIGHT: 0, LEFT: 1, START: 2, END: 3, DOWN: 4, UP: 5 };

// Animation used when ensuring viewport on a window
export const EnsureViewportAnimation = { NONE: 0, TRANSLATE: 1, FADE: 2 };

export let prefs;
let gsettings, keybindSettings, _overriddingConflicts;
let acceleratorParse;
let chordOverrides = new Set();
export function enable(extension) {
    gsettings = extension.getSettings();
    keybindSettings = extension.getSettings(KEYBINDINGS_KEY);

    acceleratorParse = new AcceleratorParse();
    _overriddingConflicts = false;
    chordOverrides.clear();
    prefs = {};
    [
        'window-gap',
        'vertical-margin',
        'vertical-margin-bottom',
        'horizontal-margin',
        'workspace-colors',
        'default-background',
        'animation-time',
        'drift-speed',
        'drag-drift-speed',
        'default-show-top-bar',
        'swipe-sensitivity',
        'swipe-friction',
        'cycle-width-steps',
        'cycle-height-steps',
        'maximize-width-percent',
        'maximize-within-tiling',
        'minimap-scale',
        'edge-preview-enable',
        'edge-preview-scale',
        'edge-preview-click-enable',
        'edge-preview-timeout-enable',
        'edge-preview-timeout',
        'edge-preview-timeout-continual',
        'window-switcher-preview-scale',
        'winprops',
        'show-workspace-indicator',
        'show-window-position-bar',
        'show-focus-mode-icon',
        'show-open-position-icon',
        'topbar-mouse-scroll-enable',
        'disable-topbar-styling',
        'default-focus-mode',
        'gesture-enabled',
        'gesture-horizontal-fingers',
        'gesture-workspace-fingers',
        'open-window-position',
        'overview-ensure-viewport-animation',
        'overview-min-windows-per-row',
        'overview-max-window-scale',
        'minimap-shade-opacity',
        'selection-border-size',
        'selection-border-radius-top',
        'selection-border-radius-bottom',
        'open-window-position-option-right',
        'open-window-position-option-left',
        'open-window-position-option-start',
        'open-window-position-option-end',
        'open-window-position-option-down',
        'open-window-position-option-up',
    ]
        .forEach(k => setState(null, k));
    prefs.__defineGetter__("minimum_margin", () => {
        return Math.min(15, prefs.horizontal_margin);
    });
    gsettings.connect('changed', setState);

    // connect to settings and update winprops array when it's updated
    gsettings.connect('changed::winprops', () => reloadWinpropsFromGSettings());

    // A intermediate window is created before the prefs dialog is created.
    // Prevent it from being inserted into the tiling causing flickering and general disorder
    defwinprop({
        wm_class: "Gnome-shell-extension-prefs",
        scratch_layer: true,
        focus: true,
    });
    defwinprop({
        wm_class: /gnome-screenshot/i,
        scratch_layer: true,
        focus: true,
    });

    addWinpropsFromGSettings();
}

export function disable() {
    gsettings = null;
    acceleratorParse = null;
    _overriddingConflicts = null;
    prefs = null;
    conflictSettings = null;
}

export function setState($, key) {
    let value = gsettings.get_value(key);
    let name = key.replace(/-/g, '_');
    prefs[name] = value.deep_unpack();
}

export let conflictSettings; // exported
export function getConflictSettings() {
    if (!conflictSettings) {
        // Schemas that may contain conflicting keybindings
        conflictSettings = [];
        addSchemaToConflictSettings('org.gnome.mutter.keybindings');
        addSchemaToConflictSettings('org.gnome.mutter.wayland.keybindings');
        addSchemaToConflictSettings('org.gnome.desktop.wm.keybindings');
        addSchemaToConflictSettings('org.gnome.shell.keybindings');

        // below schemas are checked but may not exist in all distributions
        addSchemaToConflictSettings('org.gnome.settings-daemon.plugins.media-keys', false);
        // ubuntu tiling-assistant (enabled by default on Ubuntu 23.10)
        addSchemaToConflictSettings('org.gnome.shell.extensions.tiling-assistant', false);
    }

    return conflictSettings;
}

/**
 * Adds a Gio.Settings object to conflictSettings.  Fails gracefully.
 * @param {Gio.Settings} schemaId
 */
export function addSchemaToConflictSettings(schemaId, warn = true) {
    try {
        conflictSettings.push(new Gio.Settings({ schema_id: schemaId }));
    }
    catch (e) {
        if (warn) {
            console.warn(`Invalid schema_id '${schemaId}': could not add to keybind conflict checks`);
        }
    }
}

// / Keybindings

export function accelerator_parse(keystr) {
    return acceleratorParse.accelerator_parse(keystr);
}

/**
 * Two keystrings can represent the same key combination
 */
export function keystrToKeycombo(keystr, parse = accelerator_parse) {
    // Above_Tab is a fake keysymbol provided by mutter
    let aboveTab = false;
    if (keystr.match(/Above_Tab/) || keystr.match(/grave/)) {
        keystr = keystr.replace('Above_Tab', 'a');
        aboveTab = true;
    }

    let [, key, mask] = parse(keystr);
    if (aboveTab)
        key = META_KEY_ABOVE_TAB;
    return `${key}|${mask}`; // Since js doesn't have a mapable tuple type
}

export function generateKeycomboMap(settings) {
    let map = {};
    for (let name of settings.list_keys()) {
        let value = settings.get_value(name);
        if (value.get_type_string() !== 'as')
            continue;

        for (let combo of value.deep_unpack().map(stroke => keystrToKeycombo(stroke))) {
            if (combo === '0|0')
                continue;
            if (map[combo]) {
                map[combo].push(name);
            } else {
                map[combo] = [name];
            }
        }
    }
    return map;
}

export function findConflicts(schemas) {
    schemas = schemas || getConflictSettings();
    let conflicts = [];
    const paperMap = generateKeycomboMap(keybindSettings);

    for (let settings of schemas) {
        const against = generateKeycomboMap(settings);
        for (let combo in paperMap) {
            if (against[combo]) {
                conflicts.push({
                    name: paperMap[combo][0],
                    conflicts: against[combo],
                    settings, combo,
                });
            }
        }
    }
    return conflicts;
}

/**
 * Returns / reconstitutes saved overrides list.
 */
export function getSavedOverrides(rootSettings = gsettings) {
    let saveListJson = rootSettings.get_string(RESTORE_KEYBINDS_KEY);
    let saveList;
    try {
        saveList = new Map(Object.entries(JSON.parse(saveListJson)));
    } catch (error) {
        saveList = new Map();
    }
    return saveList;
}

/**
 * Saves an overrides list.
 */
export function saveOverrides(overrides) {
    gsettings.set_string(RESTORE_KEYBINDS_KEY, JSON.stringify(Object.fromEntries(overrides)));
}

export function changingOverrides() {
    return _overriddingConflicts;
}

export function setChordOverrides(overrides) {
    if (overrides.size === chordOverrides.size && [...overrides].every(combo => chordOverrides.has(combo)))
        return false;
    chordOverrides = new Set(overrides);
    overrideConflicts();
    return true;
}

export function getChordPrefixConflicts(rootSettings = gsettings, parse = accelerator_parse) {
    const saved = getSavedOverrides(rootSettings);
    const owners = new Map();

    for (const settings of getConflictSettings()) {
        for (const key of settings.list_keys()) {
            const value = settings.get_value(key);
            if (value.get_type_string() !== 'as')
                continue;

            const override = saved.get(`${settings.schema_id}:${key}`) ?? saved.get(key);
            const bindings = override?.schema_id === settings.schema_id
                ? JSON.parse(override.bind) : value.deep_unpack();
            for (const stroke of bindings) {
                const combo = keystrToKeycombo(stroke, parse);
                if (combo === '0|0')
                    continue;

                const label = settings.settings_schema.get_key(key).get_summary() || key;
                const previous = owners.get(combo) ?? [];
                previous.push({ key, label });
                owners.set(combo, previous);
            }
        }
    }
    return owners;
}

export function conflictKeyChanged(settings, key) {
    if (_overriddingConflicts || settings.get_value(key).get_type_string() !== 'as')
        return;

    // Keep external shortcut edits, including explicit removal of a binding.
    const saveList = getSavedOverrides();
    saveList.delete(`${settings.schema_id}:${key}`);
    if (saveList.get(key)?.schema_id === settings.schema_id)
        saveList.delete(key);
    saveOverrides(saveList);
    return overrideConflicts(key);
}

/**
 * Save the original shortcuts before changing GNOME settings. A native
 * PaperWM shortcut retains the existing whole-action override behavior.
 * A chord prefix only removes that accelerator from the GNOME action.
 */
export function overrideConflicts(checkKey = null) {
    if (_overriddingConflicts)
        return false;

    _overriddingConflicts = true;
    try {
        const previous = getSavedOverrides();
        const native = generateKeycomboMap(keybindSettings);
        const saveList = new Map();
        const changes = [];

        for (const settings of getConflictSettings()) {
            for (const key of settings.list_keys()) {
                const value = settings.get_value(key);
                if (value.get_type_string() !== 'as')
                    continue;

                const id = `${settings.schema_id}:${key}`;
                const saved = previous.get(id) ?? previous.get(key);
                const current = value.deep_unpack();
                const bindings = saved?.schema_id === settings.schema_id ? JSON.parse(saved.bind) : current;
                const combos = bindings.map(stroke => keystrToKeycombo(stroke));
                const remaining = combos.some(combo => native[combo]) ? [] :
                    bindings.filter((_stroke, index) => !chordOverrides.has(combos[index]));
                if (remaining.length !== bindings.length) {
                    saveList.set(id, {
                        key,
                        bind: JSON.stringify(bindings),
                        remaining: JSON.stringify(remaining),
                        schema_id: settings.schema_id,
                    });
                }
                if (remaining.length !== current.length || remaining.some((stroke, i) => stroke !== current[i]))
                    changes.push({ settings, key, remaining });
            }
        }

        if (changes.length)
            saveOverrides(new Map([...previous, ...saveList]));
        changes.forEach(({ settings, key, remaining }) => settings.set_strv(key, remaining));
        saveOverrides(saveList);
        return [...saveList.values()].some(({ key }) => key === checkKey);
    } finally {
        _overriddingConflicts = false;
    }
}

/**
 * Preserve settings edits made while PaperWM was unavailable to restore them.
 */
export function updateOverrides() {
    const saveList = getSavedOverrides();
    for (const [id, saved] of saveList) {
        const settings = getConflictSettings().find(s => s.schema_id === saved.schema_id);
        if (!settings)
            continue;

        const current = settings.get_strv(saved.key ?? id);
        if (JSON.stringify(current) !== (saved.remaining ?? '[]'))
            saveList.delete(id);
    }
    saveOverrides(saveList);
}

export function restoreConflicts() {
    const saveList = getSavedOverrides();
    for (const [id, saved] of saveList) {
        const settings = getConflictSettings().find(s => s.schema_id === saved.schema_id);
        if (!settings)
            continue;

        settings.set_strv(saved.key ?? id, JSON.parse(saved.bind));
        saveList.delete(id);
    }
    saveOverrides(saveList);
}

// / Winprops

/**
   Modelled after notion/ion3's system

   Examples:

   defwinprop({
     wm_class: "Riot",
     scratch_layer: true
   })
*/
export let winprops = [];
export function winprop_match_p(meta_window, prop) {
    let wm_class = meta_window.wm_class || "";
    let title = meta_window.title;
    if (prop.wm_class) {
        if (prop.wm_class instanceof RegExp) {
            if (!wm_class.match(prop.wm_class))
                return false;
        } else if (prop.wm_class !== wm_class) {
            return false;
        }
    }
    if (prop.title) {
        if (prop.title instanceof RegExp) {
            if (!title.match(prop.title))
                return false;
        } else if (prop.title !== title)
            return false;
    }

    return true;
}

export function find_winprop(meta_window)  {
    // sort by title first (prioritise title over wm_class)
    let props = winprops.filter(winprop_match_p.bind(null, meta_window));

    // if matching props found, return first one
    if (props.length > 0) {
        return props[0];
    }

    // fall back, if star (catch-all) winprop exists, return the first one
    let starProps = winprops.filter(w => w.wm_class === "*" || w.title === "*");
    if (starProps.length > 0) {
        return starProps[0];
    }

    return null;
}

export function defwinprop(spec) {
    // process preferredWidth - expects inputs like 50% or 400px
    if (spec.preferredWidth) {
        spec.preferredWidth = {
            // value is first contiguous block of digits
            // eslint-disable-next-line no-new-wrappers
            value: new Number((spec.preferredWidth.match(/\d+/) ?? ['0'])[0]),
            // unit is first contiguous block of apha chars or % char
            unit: (spec.preferredWidth.match(/[a-zA-Z%]+/) ?? ['NO_UNIT'])[0],
        };
    }

    /**
     * we order specs with gsettings rirst ==> gsetting winprops take precedence
     * over winprops defined in user.js.  This was done since gsetting winprops
     * are easier to add/remove (and can be added/removed/edited instantly without
     * restarting shell).
     */
    // add winprop
    winprops.push(spec);

    // now order winprops with gsettings first, then title over wm_class
    winprops.sort((a, b) => {
        let firstresult = 0;
        if (a.gsetting && !b.gsetting) {
            firstresult = -1;
        }
        else if (!a.gsetting && b.gsetting) {
            firstresult = 1;
        }

        // second compare, prioritise title
        let secondresult = 0;
        if (a.title && !b.title) {
            secondresult = -1;
        }
        else if (!a.title && b.title) {
            secondresult = 1;
        }

        return firstresult || secondresult;
    });
}

/**
 * Adds user-defined winprops from gsettings (as defined in
 * org.gnome.shell.extensions.paperwm.winprops) to the winprops array.
 */
export function addWinpropsFromGSettings() {
    // add gsetting (user config) winprops
    gsettings.get_value('winprops').deep_unpack()
        .map(value => JSON.parse(value))
        .forEach(prop => {
            // test if wm_class or title is a regex expression
            if (/^\/.+\/[igmsuy]*$/.test(prop.wm_class)) {
                // extract inner regex and flags from wm_class
                let matches = prop.wm_class.match(/^\/(.+)\/([igmsuy]*)$/);
                let inner = matches[1];
                let flags = matches[2];
                prop.wm_class = new RegExp(inner, flags);
            }
            if (/^\/.+\/[igmsuy]*$/.test(prop.title)) {
                // extract inner regex and flags from title
                let matches = prop.title.match(/^\/(.+)\/([igmsuy]*)$/);
                let inner = matches[1];
                let flags = matches[2];
                prop.title = new RegExp(inner, flags);
            }
            prop.gsetting = true; // set property that is from user gsettings
            defwinprop(prop);
        });
}

/**
 * Removes winprops with the `gsetting:true` property from the winprops array.
 */
export function removeGSettingWinpropsFromArray() {
    winprops = winprops.filter(prop => !prop.gsetting ?? true);
}

/**
 * Effectively reloads winprops from gsettings.
 * This is a convenience function which removes gsetting winprops from winprops
 * array and then adds the currently defined
 * org.gnome.shell.extensions.paperwm.winprops winprops.
 */
export function reloadWinpropsFromGSettings() {
    removeGSettingWinpropsFromArray();
    addWinpropsFromGSettings();
}
