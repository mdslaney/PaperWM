import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { KEYBINDINGS_SCHEMA, writeSupplemental } from './shortcutSettings.js';
import { SCRATCH_LAYERS, isNamedLayer, layerActions, readLayers } from './scratchLayers.js';

export function addScratchLayers(extension, page, keybindingsPane, winpropsPane) {
    const settings = extension.getSettings();
    const keybindings = extension.getSettings(KEYBINDINGS_SCHEMA);
    const group = new Adw.PreferencesGroup({
        title: 'Scratch Layers',
        description: 'Assign layer shortcuts in Keybindings and route new windows in Winprops.',
    });
    page.add(group);

    const addRow = new Adw.EntryRow({ title: 'New layer ID' });
    const add = new Gtk.Button({ label: 'Add', valign: Gtk.Align.CENTER, sensitive: false });
    addRow.add_suffix(add);
    addRow.activatable_widget = add;
    group.add(addRow);

    let rows = [];
    function refresh() {
        const layers = readLayers(settings);
        winpropsPane.setScratchLayers(layers);
        keybindingsPane.setDynamicActions('scratch', layers.flatMap(layer =>
            Object.values(layerActions(layer, text => text))));

        rows.forEach(row => group.remove(row));
        rows = layers.map(layer => {
            const row = new Adw.ActionRow({ title: layer });
            const remove = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                tooltip_text: `Remove scratch layer ${layer}`,
                valign: Gtk.Align.CENTER,
            });
            remove.add_css_class('flat');
            remove.connect('clicked', () => {
                const winprops = settings.get_strv('winprops');
                const updated = winprops.map(value => {
                    try {
                        const rule = JSON.parse(value);
                        return rule?.scratch_layer === layer
                            ? JSON.stringify({ ...rule, scratch_layer: true }) : value;
                    } catch {
                        return value;
                    }
                });
                if (updated.some((rule, index) => rule !== winprops[index]))
                    settings.set_strv('winprops', updated);

                for (const { id } of Object.values(layerActions(layer, text => text)))
                    writeSupplemental(keybindings, id, []);
                settings.set_strv(SCRATCH_LAYERS, readLayers(settings).filter(id => id !== layer));
            });
            row.add_suffix(remove);
            group.add(row);
            return row;
        });
    }

    const layerId = () => addRow.text.trim().toLowerCase();
    addRow.connect('changed', () => {
        const id = layerId();
        add.sensitive = isNamedLayer(id) && !readLayers(settings).includes(id);
    });
    add.connect('clicked', () => {
        const id = layerId();
        const layers = readLayers(settings);
        if (isNamedLayer(id) && !layers.includes(id)) {
            settings.set_strv(SCRATCH_LAYERS, [...layers, id]);
            addRow.text = '';
        }
    });
    const watch = settings.connect(`changed::${SCRATCH_LAYERS}`, refresh);
    group.connect('unrealize', () => settings.disconnect(watch));
    refresh();
}
