import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as WindowMenu from 'resource:///org/gnome/shell/ui/windowMenu.js';

import { Keybindings, Settings, Utils, Tiling, Topbar } from './imports.js';
import { Easer } from './utils.js';
import { DEFAULT_LAYER, SCRATCH_LAYERS, layerActions, readLayers } from './scratchLayers.js';

let originalBuildMenu;
let float, scratchFrame; // symbols used for expando properties on metawindow
const membership = new WeakMap();
let settings, layerSettingsId, actionsByLayer;

export function enable(extension) {
    settings = extension.getSettings();
    actionsByLayer = new Map();
    layerSettingsId = settings.connect(`changed::${SCRATCH_LAYERS}`, syncLayers);
    syncLayers();
    originalBuildMenu = WindowMenu.WindowMenu.prototype._buildMenu;
    float = Symbol();
    scratchFrame = Symbol();
    WindowMenu.WindowMenu.prototype._buildMenu =
        function (window) {
            let item;
            item = this.addAction(_('Scratch'), () => {
                toggle(window);
            });
            if (isScratchWindow(window))
                item.setOrnament(PopupMenu.Ornament.CHECK);

            originalBuildMenu.call(this, window);
        };
}

export function disable() {
    settings.disconnect(layerSettingsId);
    for (const actions of actionsByLayer.values())
        actions.forEach(Keybindings.unregisterDynamicAction);
    actionsByLayer = null;
    settings = null;
    WindowMenu.WindowMenu.prototype._buildMenu = originalBuildMenu;
    originalBuildMenu = null;
    float = null;
    scratchFrame = null;
}

function syncLayers() {
    const desired = new Set(readLayers(settings));
    for (const [layer, actions] of actionsByLayer) {
        if (desired.has(layer))
            continue;

        // Enumeration includes hidden and currently unfocused windows.
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (membership.get(window) === layer)
                membership.delete(window);
        }
        actions.forEach(Keybindings.unregisterDynamicAction);
        actionsByLayer.delete(layer);
    }

    for (const layer of desired) {
        if (actionsByLayer.has(layer))
            continue;
        const { move, toggle } = layerActions(layer, _);
        actionsByLayer.set(layer, [
            Keybindings.registerDynamicAction(move.id, move.label, window => moveToLayer(window, layer),
                { mutterFlags: Meta.KeyBindingFlags.PER_WINDOW }),
            Keybindings.registerDynamicAction(toggle.id, toggle.label, () => toggleScratch(layer)),
        ]);
    }
}

function windowLayer(window) {
    const layer = membership.get(window);
    return actionsByLayer?.has(layer) ? layer : DEFAULT_LAYER;
}

function moveToLayer(window, layer) {
    makeScratch(window, layer);
    if (window.has_focus())
        Tiling.spaces.activeSpace.setSelectionInactive();
}

/**
   Tween window to "frame-coordinate" (targetX, targetY).
   The frame is moved once the tween is done.

   The actual window actor (not clone) is tweened to ensure it's on top of the
   other windows/clones (clones if the space animates)
 */
export function easeScratch(metaWindow, targetX, targetY, params = {}) {
    const complete = params?.onComplete ?? function() {};
    const f = metaWindow.get_frame_rect();
    const b = metaWindow.get_buffer_rect();
    const dx = f.x - b.x;
    const dy = f.y - b.y;

    Easer.addEase(metaWindow.get_compositor_private(), {
        x: targetX - dx,
        y: targetY - dy,
        time: Settings.prefs.animation_time,
        onComplete: () => {
            metaWindow.move_frame(true, targetX, targetY);
            complete();
        },
    });
}

export function makeScratch(metaWindow, layer) {
    if (layer !== undefined) {
        if (actionsByLayer.has(layer))
            membership.set(metaWindow, layer);
        else
            membership.delete(metaWindow);
    } else if (!actionsByLayer.has(membership.get(metaWindow))) {
        membership.delete(metaWindow);
    }

    let fromNonScratch = !metaWindow[float];
    let fromTiling = false;
    // Relevant when called while navigating. Use the position the user actually sees.
    let windowPositionSeen;

    if (fromNonScratch) {
        // Figure out some stuff before the window is removed from the tiling
        let space = Tiling.spaces.spaceOfWindow(metaWindow);
        fromTiling = (space?.indexOf(metaWindow) ?? -1) > -1;
        if (fromTiling) {
            windowPositionSeen = metaWindow.clone
                .get_transformed_position()
                .map(Math.round);
        }
    }

    metaWindow[float] = true;
    metaWindow.make_above();
    metaWindow.stick();  // NB! Removes the window from the tiling (synchronously)

    if (!metaWindow.minimized)
        Tiling.showWindow(metaWindow);

    if (fromTiling) {
        let f = metaWindow.get_frame_rect();
        let targetFrame = null;

        if (metaWindow[scratchFrame]) {
            let sf = metaWindow[scratchFrame];
            if (Utils.monitorOfPoint(sf.x, sf.y) === Tiling.focusMonitor()) {
                targetFrame = sf;
            }
        }

        if (!targetFrame) {
            // Default to moving the window slightly down and reducing the height
            let vDisplacement = 30;
            let [x, y] = windowPositionSeen;  // The window could be non-placable so can't use frame

            targetFrame = new Mtk.Rectangle({
                x, y: y + vDisplacement,
                width: f.width,
                height: Math.min(f.height - vDisplacement, Math.floor(f.height * 0.9)),
            });
        }

        if (!metaWindow.minimized) {
            metaWindow.move_resize_frame(true, f.x, f.y,
                targetFrame.width, targetFrame.height);
            easeScratch(
                metaWindow,
                targetFrame.x,
                targetFrame.y,
                {
                    onComplete: () => {
                        delete metaWindow[scratchFrame];
                        if (isScratchWindow(metaWindow) && !metaWindow.minimized)
                            Main.activateWindow(metaWindow);
                    },
                });
        } else {
            // Can't restore the scratch geometry immediately since it distort the minimize animation
            // ASSUMPTION: minimize animation is not disabled and not already done
            let actor = metaWindow.get_compositor_private();
            let signal = actor.connect('effects-completed', () => {
                metaWindow.move_resize_frame(true, targetFrame.x, targetFrame.y,
                    targetFrame.width, targetFrame.height);
                actor.disconnect(signal);
            });
        }
    }

    Tiling.focusMonitor()?.clickOverlay?.hide();
}

export function unmakeScratch(metaWindow) {
    if (!metaWindow[scratchFrame])
        metaWindow[scratchFrame] = metaWindow.get_frame_rect();
    metaWindow[float] = false;
    membership.delete(metaWindow);
    metaWindow.unmake_above();
    metaWindow.unstick();
}

export function toggle(metaWindow) {
    if (isScratchWindow(metaWindow)) {
        unmakeScratch(metaWindow);
    } else {
        moveToLayer(metaWindow, DEFAULT_LAYER);
    }
}

export function isScratchWindow(metaWindow) {
    return metaWindow && metaWindow[float];
}

/** Return scratch windows in MRU order */
export function getScratchWindows(layer) {
    return global.display.get_tab_list(Meta.TabList.NORMAL, null)
        .filter(window => isScratchWindow(window) && (layer === undefined || windowLayer(window) === layer));
}

export function isScratchActive(layer = DEFAULT_LAYER) {
    return getScratchWindows(layer).some(window => !window.minimized);
}

export function toggleScratch(layer = DEFAULT_LAYER) {
    if (isScratchActive(layer))
        hide(layer);
    else
        show(false, layer);
}

export function toggleScratchWindow() {
    let focus = global.display.focus_window;
    if (isScratchWindow(focus) && windowLayer(focus) === DEFAULT_LAYER)
        hide();
    else
        show(true);
}

export function show(top, layer = DEFAULT_LAYER) {
    let windows = getScratchWindows(layer).filter(window => window.get_compositor_private());
    if (windows.length === 0) {
        return;
    }
    if (top)
        windows = windows.slice(0, 1);

    Topbar.fixTopBar();

    windows.slice().reverse()
        .map(function(meta_window) {
            meta_window.unminimize();
            meta_window.make_above();
            meta_window.get_compositor_private().show();
        });
    windows[0].activate(global.get_current_time());

    let monitor = Tiling.focusMonitor();
    monitor?.clickOverlay?.hide();
}

export function hide(layer = DEFAULT_LAYER) {
    let windows = getScratchWindows(layer);
    windows.map(function(meta_window) {
        meta_window.minimize();
    });
}

export function animateWindows() {
    let ws = getScratchWindows().filter(w => !w.minimized);
    ws = global.display.sort_windows_by_stacking(ws);
    for (let w of ws) {
        // let parent = w.clone.get_parent();
        // parent && parent.remove_child(w.clone);
        Utils.actor_remove_parent(w.clone);

        Main.uiGroup.insert_child_above(w.clone, global.window_group);
        let f = w.get_frame_rect();
        w.clone.set_position(f.x, f.y);
        Tiling.animateWindow(w);
    }
}

export function showWindows() {
    let ws = getScratchWindows().filter(w => !w.minimized);
    ws.forEach(Tiling.showWindow);
}
