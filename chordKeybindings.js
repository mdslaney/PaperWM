import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Keybindings from './keybindings.js';
import * as Settings from './settings.js';
import * as Utils from './utils.js';
import { KEYBINDINGS_SCHEMA, readPrefixOverrides, readSupplemental } from './shortcutSettings.js';
import { matchStroke, parseSequence } from './chordSequence.js';

const TIMEOUT_MS = 2000;
const display = global.display;

let settings, signals, grabs, refreshId, pending, failures, modifierKeys, shortcutMask, unwatch;

export function enable(extension) {
    settings = extension.getSettings(KEYBINDINGS_SCHEMA);
    signals = new Utils.Signals();
    grabs = new Map();
    failures = new Set();

    const { SHIFT_MASK, CONTROL_MASK, MOD1_MASK, SUPER_MASK, META_MASK, HYPER_MASK } = Clutter.ModifierType;
    modifierKeys = new Map([
        [Clutter.KEY_Shift_L, SHIFT_MASK], [Clutter.KEY_Shift_R, SHIFT_MASK],
        [Clutter.KEY_Control_L, CONTROL_MASK], [Clutter.KEY_Control_R, CONTROL_MASK],
        [Clutter.KEY_Alt_L, MOD1_MASK], [Clutter.KEY_Alt_R, MOD1_MASK],
        [Clutter.KEY_Super_L, SUPER_MASK], [Clutter.KEY_Super_R, SUPER_MASK],
        [Clutter.KEY_Meta_L, META_MASK], [Clutter.KEY_Meta_R, META_MASK],
        [Clutter.KEY_Hyper_L, HYPER_MASK], [Clutter.KEY_Hyper_R, HYPER_MASK],
        [Clutter.KEY_Caps_Lock, 0], [Clutter.KEY_Num_Lock, 0], [Clutter.KEY_Scroll_Lock, 0],
        [Clutter.KEY_ISO_Level3_Shift, 0], [Clutter.KEY_Mode_switch, 0],
    ]);
    shortcutMask = rawModifiers(SHIFT_MASK | CONTROL_MASK | MOD1_MASK | SUPER_MASK | META_MASK | HYPER_MASK);

    signals.connect(settings, 'changed', queueRefresh);
    for (const other of Settings.getConflictSettings())
        signals.connect(other, 'changed', () => {
            if (!Settings.changingOverrides())
                queueRefresh();
        });
    unwatch = Keybindings.watchActions(queueRefresh);
    signals.connect(display, 'accelerator-activated', (_display, id) => {
        const prefix = [...grabs.values()].find(grab => grab.id === id);
        if (prefix)
            begin(prefix);
    });
    signals.connect(Main.overview, 'showing', cancel);
    signals.connect(Main.sessionMode, 'updated', () => {
        if (Main.sessionMode.isLocked)
            cancel();
    });
    queueRefresh();
}

export function disable() {
    cancel();
    unwatch();
    signals.destroy();
    Utils.timeout_remove(refreshId);
    refreshId = null;
    for (const { id } of grabs.values())
        display.ungrab_accelerator(id);

    Settings.setChordOverrides(new Set());
    grabs.clear();
    settings = null;
}

function rawModifiers(mask) {
    // Modifier mapping can report unavailable virtual modifiers on some layouts.
    // The lower byte contains the real XKB modifiers.
    let result = mask & 0xff;
    for (const virtual of [Clutter.ModifierType.SUPER_MASK, Clutter.ModifierType.HYPER_MASK,
        Clutter.ModifierType.META_MASK]) {
        if (!(mask & virtual))
            continue;
        try {
            result |= Keybindings.devirtualizeMask(virtual) & 0xff;
        } catch {
            // Newer Clutter versions no longer expose virtual modifier mapping.
            // Super normally uses the physical Mod4 bit in the event state.
            if (virtual === Clutter.ModifierType.SUPER_MASK)
                result |= Clutter.ModifierType.MOD4_MASK;
            else
                result |= virtual;
        }
    }
    return result;
}

function queueRefresh() {
    scheduleRefresh(GLib.PRIORITY_DEFAULT_IDLE - 1);
}

function scheduleRefresh(priority) {
    if (refreshId)
        return;
    refreshId = GLib.idle_add(priority, () => {
        refreshId = null;
        refresh();
        return GLib.SOURCE_REMOVE;
    });
}

function buildPrefixes(reserved) {
    const configured = readSupplemental(settings);
    const prefixes = new Map();
    for (const action of Keybindings.listActions()) {
        for (const text of configured.get(action.name) ?? []) {
            const sequence = parseSequence(text, Settings.accelerator_parse, Settings.keystrToKeycombo);
            if (!sequence || reserved.has(sequence[0].combo))
                continue;

            const [first, ...rest] = sequence;
            let prefix = prefixes.get(first.combo);
            if (!prefix) {
                prefix = { stroke: first.stroke, mask: rawModifiers(first.mask), edges: new Map() };
                prefixes.set(first.combo, prefix);
            }

            let node = prefix;
            for (const { key, mask } of rest) {
                const stroke = `${Clutter.keyval_convert_case(key)[0]}|${rawModifiers(mask)}`;
                if (!node.edges.has(stroke))
                    node.edges.set(stroke, { edges: new Map() });
                node = node.edges.get(stroke);
            }
            // Ambiguous entries can be written directly via GSettings.
            // Suppress duplicate leaves and leave longer, unambiguous sequences usable.
            node.action = node.action || node.duplicate ? null : action;
            node.duplicate = !node.action;
        }
    }

    for (const [combo, prefix] of prefixes) {
        if (!prune(prefix))
            prefixes.delete(combo);
    }
    return prefixes;
}

function prune(node) {
    for (const [stroke, child] of node.edges) {
        if (!prune(child))
            node.edges.delete(stroke);
    }
    if (node.edges.size > 0)
        node.action = null;
    return node.edges.size > 0 || Boolean(node.action);
}

function refresh() {
    const prefixes = buildPrefixes(Keybindings.singleStrokeBindings());
    const overrides = new Set(readPrefixOverrides(settings).map(stroke => Settings.keystrToKeycombo(stroke)));
    const owners = Settings.getChordPrefixConflicts();
    const requested = new Set([...prefixes.keys()].filter(combo => overrides.has(combo)));
    const nextFailures = new Set();

    for (const [combo, grab] of grabs) {
        if (prefixes.has(combo) && (requested.has(combo) || !owners.has(combo)))
            continue;
        cancel();
        display.ungrab_accelerator(grab.id);
        grabs.delete(combo);
    }
    if (Settings.setChordOverrides(requested)) {
        // Mutter applies its GSettings accelerator changes on an idle source.
        // Wait until after that source has rebuilt its keybinding table.
        scheduleRefresh(GLib.PRIORITY_LOW);
        return;
    }

    for (const [combo, prefix] of prefixes) {
        const current = grabs.get(combo);
        if (current) {
            // Update the tree on live edits and invalidate an in-progress sequence.
            if (pending?.prefix === current && pending.signature !== signature(prefix))
                cancel();
            Object.assign(current, prefix);
            continue;
        }

        const blocked = !requested.has(combo) && owners.has(combo);
        const id = blocked ? Meta.KeyBindingAction.NONE : Utils.grab_accelerator(prefix.stroke, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
        if (id === Meta.KeyBindingAction.NONE) {
            requested.delete(combo);
            nextFailures.add(combo);
            if (!failures.has(combo)) {
                const owner = owners.get(combo)?.map(item => item.label).join(', ');
                Main.notifyError(_('PaperWM could not register a chord prefix'),
                    owner ? `${prefix.stroke} · ${owner}` : prefix.stroke);
            }
            continue;
        }
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(id), Shell.ActionMode.NORMAL);
        grabs.set(combo, { ...prefix, id });
    }
    Settings.setChordOverrides(requested);
    failures = nextFailures;
}

function signature(node) {
    return JSON.stringify([...node.edges].map(([stroke, child]) => [
        stroke, child.action?.name, signature(child),
    ]));
}

function begin(prefix) {
    if (pending)
        return;

    const actor = new St.Widget({ reactive: true, can_focus: true });
    Main.uiGroup.add_child(actor);
    const grab = Main.pushModal(actor);
    if (!grab || grab.is_revoked?.() ||
        (grab.get_seat_state && !(grab.get_seat_state() & Clutter.GrabState.KEYBOARD))) {
        if (grab)
            Main.popModal(grab);
        actor.destroy();
        return;
    }

    pending = {
        actor, grab, prefix, node: prefix, context: Keybindings.captureContext(),
        signature: signature(prefix), carried: prefix.mask, pressed: new Set(),
    };
    actor.connect('key-press-event', onPress);
    actor.connect('key-release-event', onRelease);
    if (grab.is_revoked)
        pending.revoked = grab.connect('notify::revoked', cancel);
    restartTimeout();
}

function restartTimeout() {
    Utils.timeout_remove(pending.timeout);
    pending.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT_MS, () => {
        pending.timeout = null;
        cancel();
        return GLib.SOURCE_REMOVE;
    });
}

function onPress(_actor, event) {
    const symbol = event.get_key_symbol();
    const code = event.get_key_code();
    if (pending.terminal || modifierKeys.has(symbol) || pending.pressed.has(code) ||
        event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
        return Clutter.EVENT_STOP;

    pending.pressed.add(code);
    const mods = rawModifiers(event.get_state()) & shortcutMask;
    const key = Clutter.keyval_convert_case(symbol)[0];
    const next = symbol === Clutter.KEY_Escape ? null :
        matchStroke(pending.node.edges, key, mods, pending.carried);

    if (!next || next.action) {
        pending.terminal = code;
        pending.action = next?.action;
    } else {
        pending.node = next;
        pending.carried = mods;
    }
    restartTimeout();
    return Clutter.EVENT_STOP;
}

function onRelease(_actor, event) {
    const code = event.get_key_code();
    pending.pressed.delete(code);

    const modifier = modifierKeys.get(event.get_key_symbol()) ?? 0;
    pending.carried &= ~rawModifiers(modifier);
    if (pending.terminal === code) {
        const { action, context } = pending;
        cancel();
        if (action)
            Keybindings.invokeAction(action, context);
    }
    return Clutter.EVENT_STOP;
}

function cancel() {
    if (!pending)
        return;

    const { actor, grab, revoked, timeout } = pending;
    pending = null;
    Utils.timeout_remove(timeout);
    if (revoked)
        grab.disconnect(revoked);
    Main.popModal(grab);
    actor.destroy();
}
