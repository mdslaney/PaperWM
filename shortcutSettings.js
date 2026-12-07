import GLib from 'gi://GLib';

export const KEYBINDINGS_SCHEMA = 'org.gnome.shell.extensions.paperwm.keybindings';
export const SUPPLEMENTAL_SHORTCUTS = 'supplemental-shortcuts';
export const CHORD_OVERRIDES = 'chord-prefix-overrides';

export function splitShortcut(shortcut) {
    return shortcut.trim().split(/\s+/).filter(Boolean);
}

export function readSupplemental(settings) {
    return new Map(Object.entries(settings.get_value(SUPPLEMENTAL_SHORTCUTS).deep_unpack()));
}

export function writeSupplemental(settings, action, shortcuts) {
    const values = readSupplemental(settings);
    const previous = values.get(action);
    if (previous?.length === shortcuts.length && shortcuts.every((shortcut, i) => shortcut === previous[i]))
        return;
    if (shortcuts.length)
        values.set(action, shortcuts);
    else if (!values.delete(action))
        return;
    settings.set_value(SUPPLEMENTAL_SHORTCUTS, new GLib.Variant('a{sas}', Object.fromEntries(values)));
}

export function readPrefixOverrides(settings) {
    const values = settings.get_value(CHORD_OVERRIDES).deep_unpack();
    return Object.keys(values).filter(stroke => values[stroke]);
}

export function allowPrefixOverride(settings, stroke) {
    const values = settings.get_value(CHORD_OVERRIDES).deep_unpack();
    settings.set_value(CHORD_OVERRIDES, new GLib.Variant('a{sb}', { ...values, [stroke]: true }));
}
