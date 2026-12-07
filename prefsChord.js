import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import * as Settings from './settings.js';
import { allowPrefixOverride, readPrefixOverrides, splitShortcut } from './shortcutSettings.js';
import { parseSequence, sequenceRelation } from './chordSequence.js';

export function recordChord(parent, settings, rootSettings, model, acceleratorParse, saveChord) {
    const parse = stroke => acceleratorParse.accelerator_parse(stroke);
    const keyCombo = stroke => Settings.keystrToKeycombo(stroke, parse);
    const parseChord = text => parseSequence(text, parse, keyCombo);
    const owners = Settings.getChordPrefixConflicts(rootSettings, parse);
    const strokes = [];
    const labels = [];
    const pressed = new Set();
    let prefix;
    let carried = 0;

    const dialog = new Gtk.Dialog({
        title: 'Record a chord',
        transient_for: parent,
        modal: true,
        default_width: 440,
    });
    dialog.add_button('Cancel', Gtk.ResponseType.CANCEL);
    const save = dialog.add_button('Save', Gtk.ResponseType.OK);
    save.sensitive = false;

    const content = dialog.get_content_area();
    content.spacing = 12;
    content.margin_top = content.margin_bottom = content.margin_start = content.margin_end = 18;

    const instructions = new Gtk.Label({
        label: 'Press at least two keys in sequence. Use Ctrl+Enter to save or Escape to cancel.',
        wrap: true,
        xalign: 0,
    });
    const preview = new Gtk.Label({ xalign: 0 });
    const status = new Gtk.Label({ wrap: true, xalign: 0, visible: false });
    const override = new Gtk.CheckButton({ label: 'Use this prefix in PaperWM', visible: false });
    for (const widget of [instructions, preview, status, override])
        content.append(widget);
    const restart = new Gtk.Button({ label: 'Start over', halign: Gtk.Align.START });
    content.append(restart);

    function validate() {
        preview.label = labels.join('  →  ');
        save.sensitive = false;
        prefix = null;
        override.visible = false;
        status.visible = false;
        if (strokes.length === 0)
            return;

        const firstCombo = keyCombo(strokes[0]);
        const bindings = Array.from({ length: model.get_n_items() }, (_, index) => model.get_item(index));
        const existing = bindings.flatMap(binding => [...binding.combos]
            .filter(combo => !combo.disabled)
            .map(combo => ({ shortcut: combo.source ?? combo.keystr, action: binding.description })));

        const single = existing.find(({ shortcut }) =>
            splitShortcut(shortcut).length === 1 && keyCombo(shortcut) === firstCombo);
        if (single) {
            status.label = `This prefix is already assigned to ${single.action}.`;
            status.visible = true;
            return;
        }

        const sequence = parseChord(strokes.join(' '));
        if (!sequence)
            return;
        const collision = existing.find(({ shortcut }) => {
            const other = parseChord(shortcut);
            return other && sequenceRelation(sequence, other);
        });
        if (collision) {
            status.label = `This sequence overlaps a chord for ${collision.action}.`;
            status.visible = true;
            return;
        }

        const conflicts = owners.get(firstCombo);
        if (conflicts && !readPrefixOverrides(settings).some(stroke => keyCombo(stroke) === firstCombo)) {
            prefix = strokes[0];
            status.label = `GNOME uses this prefix for ${conflicts.map(item => item.label).join(', ')}.`;
            status.visible = true;
            override.visible = true;
            save.sensitive = override.active;
        } else {
            save.sensitive = true;
        }
    }

    override.connect('toggled', validate);
    restart.connect('clicked', () => {
        strokes.length = 0;
        labels.length = 0;
        carried = 0;
        override.active = false;
        validate();
    });

    const controller = new Gtk.EventControllerKey({ propagation_phase: Gtk.PropagationPhase.CAPTURE });
    controller.connect('key-pressed', (controller, symbol, code, mods) => {
        if (symbol === Gdk.KEY_Escape) {
            dialog.response(Gtk.ResponseType.CANCEL);
            return Gdk.EVENT_STOP;
        }

        const modifiers = mods & Gtk.accelerator_get_default_mod_mask() & ~Gdk.ModifierType.LOCK_MASK;
        if (symbol === Gdk.KEY_Return && modifiers === Gdk.ModifierType.CONTROL_MASK) {
            if (save.sensitive)
                dialog.response(Gtk.ResponseType.OK);
            return Gdk.EVENT_STOP;
        }
        if (controller.get_current_event().is_modifier() || pressed.has(code))
            return Gdk.EVENT_STOP;

        pressed.add(code);
        const key = symbol === Gdk.KEY_ISO_Left_Tab ? Gdk.KEY_Tab : Gdk.keyval_to_lower(symbol);
        const mask = modifiers & ~carried;
        if (strokes.length === 0 &&
            (!Gtk.accelerator_valid(key, mask) ||
                (!(mask & ~Gdk.ModifierType.SHIFT_MASK) && Gdk.keyval_to_unicode(key)))) {
            status.label = 'Choose a global shortcut for the first stroke.';
            status.visible = true;
            return Gdk.EVENT_STOP;
        }

        strokes.push(Gtk.accelerator_name(key, mask));
        labels.push(Gtk.accelerator_get_label(key, mask));
        carried = modifiers;
        validate();
        return Gdk.EVENT_STOP;
    });
    controller.connect('key-released', (_controller, symbol, code, mods) => {
        pressed.delete(code);
        const released = new Map([
            [Gdk.KEY_Shift_L, Gdk.ModifierType.SHIFT_MASK], [Gdk.KEY_Shift_R, Gdk.ModifierType.SHIFT_MASK],
            [Gdk.KEY_Control_L, Gdk.ModifierType.CONTROL_MASK], [Gdk.KEY_Control_R, Gdk.ModifierType.CONTROL_MASK],
            [Gdk.KEY_Alt_L, Gdk.ModifierType.ALT_MASK], [Gdk.KEY_Alt_R, Gdk.ModifierType.ALT_MASK],
            [Gdk.KEY_Super_L, Gdk.ModifierType.SUPER_MASK], [Gdk.KEY_Super_R, Gdk.ModifierType.SUPER_MASK],
            [Gdk.KEY_Meta_L, Gdk.ModifierType.META_MASK], [Gdk.KEY_Meta_R, Gdk.ModifierType.META_MASK],
            [Gdk.KEY_Hyper_L, Gdk.ModifierType.HYPER_MASK], [Gdk.KEY_Hyper_R, Gdk.ModifierType.HYPER_MASK],
        ]);
        carried &= mods & ~(released.get(symbol) ?? 0);
    });
    dialog.add_controller(controller);
    dialog.connect('response', (_dialog, response) => {
        if (response === Gtk.ResponseType.OK && save.sensitive) {
            if (prefix)
                allowPrefixOverride(settings, prefix);
            saveChord(strokes.join(' '));
        }
        dialog.get_surface()?.restore_system_shortcuts();
        dialog.destroy();
    });

    dialog.present();
    dialog.get_surface()?.inhibit_system_shortcuts(null);
}
