import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Keybindings from './keybindings.js';
import * as Utils from './utils.js';
import { findCommands } from './paletteSearch.js';
import { KEYBINDINGS_SCHEMA } from './shortcutSettings.js';

export const ACTION = 'open-command-palette';
let signals, palette;

export function enable(extension) {
    const settings = extension.getSettings(KEYBINDINGS_SCHEMA);
    Keybindings.registerNativeAction(ACTION, settings, show);
    signals = new Utils.Signals();
    signals.connect(Main.overview, 'showing', close);
    signals.connect(Main.layoutManager, 'monitors-changed', close);
    signals.connect(Main.sessionMode, 'updated', () => {
        if (Main.sessionMode.isLocked)
            close();
    });
}

export function disable() {
    close();
    signals.destroy();
    signals = null;
}

function show(window, space, { binding }) {
    if (palette)
        return;

    // Mutter passes no window for global keybindings.
    if (!binding?.explicit)
        window = Keybindings.captureContext().window;

    const monitor = Main.layoutManager.monitors[window?.get_monitor()] ?? space?.monitor;
    if (!monitor)
        return;
    const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
    const actor = new St.BoxLayout({
        vertical: true,
        reactive: true,
        style_class: 'popup-menu-content paperwm-command-palette',
        width: Math.max(1, Math.min(workArea.width - 32, 620)),
    });
    const entry = new St.Entry({
        can_focus: true,
        hint_text: _('Search PaperWM actions'),
        style_class: 'search-entry',
        x_expand: true,
    });
    entry.accessible_name = _('Search PaperWM actions');

    const list = new St.BoxLayout({ vertical: true });
    const scroll = new St.ScrollView({
        style_class: 'paperwm-command-results',
        clip_to_allocation: true,
        overlay_scrollbars: true,
        x_expand: true,
    });
    scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
    if (scroll.set_child)
        scroll.set_child(list);
    else
        scroll.add_actor(list);

    const empty = new St.Label({ text: _('No matching actions'), style_class: 'paperwm-command-empty' });
    actor.add_child(entry);
    actor.add_child(scroll);
    actor.add_child(empty);

    Main.uiGroup.add_child(actor);
    actor.set_position(
        Math.round(workArea.x + (workArea.width - actor.width) / 2),
        workArea.y + Math.round(workArea.height * 0.12));
    const grab = Main.pushModal(actor);
    if (!grab || grab.is_revoked?.() ||
        (grab.get_seat_state && !(grab.get_seat_state() & Clutter.GrabState.KEYBOARD))) {
        if (grab)
            Main.popModal(grab);
        actor.destroy();
        return;
    }

    const context = { window, space };
    const commands = Keybindings.listActions()
        .filter(action => action.name !== ACTION)
        .map(action => ({
            id: action.name,
            label: Keybindings.actionLabel(action),
            shortcuts: Keybindings.actionShortcuts(action),
            action,
        }));

    palette = {
        actor, entry, list, scroll, empty, grab, context, commands,
        adjustment: scroll.vadjustment ?? scroll.get_vscroll_bar().get_adjustment(),
        maxHeight: Math.round(workArea.height * 0.58),
        rows: [], selected: -1,
    };
    if (grab.is_revoked)
        palette.revoked = grab.connect('notify::revoked', close);
    if (window) {
        palette.windowClosed = window.connect('unmanaged', () => {
            window.disconnect(palette.windowClosed);
            palette.windowClosed = null;
            context.window = null;
            render();
        });
    }
    actor.connect('captured-event', onEvent);
    entry.clutter_text.connect('text-changed', render);
    render();
    global.stage.set_key_focus(entry.clutter_text);
}

function close() {
    if (!palette)
        return;
    const { actor, grab, revoked, context, windowClosed } = palette;
    palette = null;
    if (revoked)
        grab.disconnect(revoked);
    if (windowClosed)
        context.window.disconnect(windowClosed);
    Main.popModal(grab);
    actor.destroy();
}

function execute(command) {
    const { context } = palette;
    close();
    Keybindings.invokeAction(command.action, context);
}

function onEvent(_actor, event) {
    const type = event.type();
    if (type === Clutter.EventType.KEY_RELEASE &&
        palette.endKey === event.get_key_code()) {
        const command = palette.runSelected && palette.rows[palette.selected]?.command;
        if (command)
            execute(command);
        else if (!palette.runSelected)
            close();
        else
            palette.endKey = null;
        return Clutter.EVENT_STOP;
    }
    if (type !== Clutter.EventType.KEY_PRESS)
        return Clutter.EVENT_PROPAGATE;

    switch (event.get_key_symbol()) {
    case Clutter.KEY_Escape:
    case Clutter.KEY_Return:
    case Clutter.KEY_KP_Enter:
        palette.endKey = event.get_key_code();
        palette.runSelected = event.get_key_symbol() !== Clutter.KEY_Escape;
        return Clutter.EVENT_STOP;
    case Clutter.KEY_Up:
        selectNext(-1);
        return Clutter.EVENT_STOP;
    case Clutter.KEY_Down:
        selectNext(1);
        return Clutter.EVENT_STOP;
    default:
        return Clutter.EVENT_PROPAGATE;
    }
}

function render() {
    const { entry, list, scroll, empty, commands, context, maxHeight, adjustment } = palette;
    list.destroy_all_children();
    palette.selected = -1;
    palette.rows = findCommands(commands, entry.text).map(command => {
        const enabled = Keybindings.canInvoke(command.action, context);
        const title = new St.Label({ text: command.label, x_expand: true });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const content = new St.BoxLayout({ x_expand: true });
        content.add_child(title);
        if (command.shortcuts.length) {
            const keys = new St.Label({
                style_class: 'paperwm-command-shortcut',
                text: command.shortcuts.map(formatShortcut).join('  ·  '),
            });
            keys.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            content.add_child(keys);
        }
        const row = new St.Button({
            child: content,
            x_expand: true,
            reactive: enabled,
            style_class: 'paperwm-command',
        });
        row.label_actor = title;
        if (enabled)
            row.connect('clicked', () => execute(command));
        else
            row.add_style_pseudo_class('disabled');
        list.add_child(row);
        return { row, command, enabled };
    });
    empty.visible = palette.rows.length === 0;
    scroll.visible = palette.rows.length > 0;
    scroll.height = Math.min(maxHeight, list.get_preferred_height(scroll.width)[1]);
    adjustment.value = 0;
    selectNext(1);
}

function selectNext(direction) {
    const { rows, selected, adjustment } = palette;
    let index = selected;
    do {
        index += direction;
    } while (index >= 0 && index < rows.length && !rows[index].enabled);

    if (index < 0 || index >= rows.length)
        return;
    rows[selected]?.row.remove_style_pseudo_class('selected');
    const row = rows[index].row;
    row.add_style_pseudo_class('selected');
    palette.selected = index;
    const allocation = row.get_allocation_box();
    adjustment.clamp_page(allocation.y1, allocation.y2);
}

function formatShortcut(shortcut) {
    return shortcut.split(/\s+/).map(stroke => stroke.replace(/<([^>]+)>/g, '$1+')).join(' → ');
}
