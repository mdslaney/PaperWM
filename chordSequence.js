import { splitShortcut } from './shortcutSettings.js';

const accelerator = /^(?:<(?:shift|control|ctrl|primary|alt|super|hyper|meta)>)*[^<>\s]+$/i;

export function parseSequence(text, parse, keyCombo) {
    const strokes = splitShortcut(text);
    if (strokes.length < 2)
        return null;

    const parsed = [];
    for (const [index, stroke] of strokes.entries()) {
        if (!accelerator.test(stroke))
            return null;

        const [valid, key, mask] = parse(stroke === 'Above_Tab' || stroke.endsWith('>Above_Tab')
            ? stroke.replace('Above_Tab', 'grave') : stroke);
        if (!valid || (index > 0 && (key === 0xff1b || stroke.endsWith('Above_Tab'))))
            return null;

        parsed.push({ stroke, key, mask, combo: keyCombo(stroke) });
    }
    return parsed;
}

export function sequenceRelation(left, right) {
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        if (left[i].combo !== right[i].combo)
            return null;
    }
    return left.length === right.length ? 'duplicate' : 'prefix';
}

export function matchStroke(edges, key, modifiers, carried) {
    return edges.get(`${key}|${modifiers}`) ??
        edges.get(`${key}|${modifiers & ~carried}`);
}
