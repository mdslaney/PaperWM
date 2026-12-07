import { writeSupplemental } from './shortcutSettings.js';

export const SCRATCH_LAYERS = 'scratch-layers';
export const DEFAULT_LAYER = 'default';

export function isNamedLayer(id) {
    return /^[a-z0-9][a-z0-9_-]*$/.test(id) && id !== DEFAULT_LAYER;
}

export function readLayers(settings) {
    return [...new Set(settings.get_strv(SCRATCH_LAYERS).filter(isNamedLayer))];
}

export function layerActions(id, translate) {
    return {
        move: {
            id: `move-to-scratch-layer:${id}`,
            label: translate('Move window to scratch layer %s').replace('%s', id),
        },
        toggle: {
            id: `toggle-scratch-layer:${id}`,
            label: translate('Toggle scratch layer %s').replace('%s', id),
        },
    };
}

export function removeLayer(settings, keybindings, layer) {
    const layers = readLayers(settings);
    if (!layers.includes(layer))
        return;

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
    settings.set_strv(SCRATCH_LAYERS, layers.filter(id => id !== layer));
}
