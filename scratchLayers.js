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
