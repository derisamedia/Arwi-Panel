import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {resolveAdaptiveAppMenus} from './appProfiles.js';

/**
 * Pengirim pintasan keyboard virtual (Clutter.VirtualInputDevice) agar menu
 * adaptif seperti Copy, Paste, Undo, Save, Find, Zoom berfungsi nyata di Wayland.
 */
export class KeyShortcutSender {
    constructor() {
        this._virtualKeyboard = null;
        this._pendingTimers = new Set();
        this._destroyed = false;
    }

    _ensureDevice() {
        if (this._virtualKeyboard || this._destroyed)
            return this._virtualKeyboard;

        try {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._virtualKeyboard = seat.create_virtual_device(
                Clutter.InputDeviceType.KEYBOARD_DEVICE
            );
        } catch (e) {
            console.warn(`[Arwi Panel] Tidak bisa membuat virtual keyboard: ${e.message}`);
            this._virtualKeyboard = null;
        }

        return this._virtualKeyboard;
    }

    /**
     * Fokuskan kembali jendela target lalu kirim kombinasi tombol setelah popup menu tertutup.
     *
     * @param {import('gi://Meta').default.Window|null} win
     * @param {number[]} keyvals Urutan modifier lalu tombol utama, mis. [KEY_Control_L, KEY_c]
     */
    sendToWindow(win, keyvals) {
        if (this._destroyed || !keyvals || keyvals.length === 0)
            return;

        // Tunggu popup menu selesai ditutup dan modal grab dilepas oleh PopupMenuManager
        const focusTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._pendingTimers.delete(focusTimerId);
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;

            if (win) {
                try {
                    if (global.display.focus_window !== win)
                        win.activate(global.get_current_time());
                } catch {
                    // Jendela mungkin sudah ditutup
                }
            }

            const keyTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                this._pendingTimers.delete(keyTimerId);
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;

                const device = this._ensureDevice();
                if (!device)
                    return GLib.SOURCE_REMOVE;

                const eventTime = Clutter.get_current_event_time();
                let timeUs = eventTime > 0 ? eventTime * 1000 : GLib.get_monotonic_time();
                try {
                    for (const keyval of keyvals) {
                        device.notify_keyval(timeUs, keyval, Clutter.KeyState.PRESSED);
                        timeUs += 1000;
                    }

                    timeUs += 4000;
                    for (let i = keyvals.length - 1; i >= 0; i--) {
                        device.notify_keyval(timeUs, keyvals[i], Clutter.KeyState.RELEASED);
                        timeUs += 1000;
                    }
                } catch (e) {
                    console.warn(`[Arwi Panel] Gagal mengirim pintasan keyboard: ${e.message}`);
                }

                return GLib.SOURCE_REMOVE;
            });

            this._pendingTimers.add(keyTimerId);
            return GLib.SOURCE_REMOVE;
        });

        this._pendingTimers.add(focusTimerId);
    }

    destroy() {
        this._destroyed = true;
        for (const id of this._pendingTimers)
            GLib.Source.remove(id);
        this._pendingTimers.clear();
        this._virtualKeyboard = null;
    }
}

function launchFirstAvailableApp(desktopIds) {
    const appSystem = Shell.AppSystem.get_default();
    for (const id of desktopIds) {
        const app = appSystem.lookup_app(id);
        if (app) {
            app.open_new_window(-1);
            return true;
        }
    }
    return false;
}

/**
 * Ambil nama aplikasi yang rapi untuk tombol pertama (tebal) di kiri panel.
 *
 * @param {import('gi://Meta').default.Window|null} win
 * @param {import('gi://Shell').default.App|null} app
 * @returns {string}
 */
export function getDisplayAppName(win, app) {
    if (app) {
        const name = app.get_name?.();
        if (name && name.trim())
            return name.trim();
    }

    if (win) {
        const wmClass = win.get_wm_class?.();
        if (wmClass && wmClass.trim())
            return wmClass.trim();

        const title = win.get_title?.();
        if (title && title.trim())
            return title.trim();
    }

    return 'Desktop';
}

/**
 * Bangun isi dropdown untuk tombol Nama Aplikasi (tebal, paling kiri ala macOS).
 * Jika aplikasi mengekspor gtk-app-menu atau org.gtk.Actions (about/preferences/shortcuts),
 * item-item asli tersebut otomatis disinkronkan ke dalam dropdown ini.
 *
 * @param {PopupMenu.PopupMenu} menu
 * @param {import('gi://Meta').default.Window|null} win
 * @param {import('gi://Shell').default.App|null} app
 * @param {string} appName
 * @param {Function} addItem
 * @param {import('./gtkMenuClient.js').GtkMenuClient|null} [gtkClient]
 * @param {Function|null} [appendGtkItems]
 */
export function populateAppMenu(
    menu,
    win,
    app,
    appName,
    addItem,
    gtkClient = null,
    appendGtkItems = null
) {
    menu.removeAll();

    if (!win) {
        addItem(menu, 'About System', '', () => {
            launchFirstAvailableApp(['org.gnome.Settings.desktop', 'gnome-control-center.desktop']);
        });
        addItem(menu, 'Activities Overview', 'Super', () => {
            Main.overview.toggle();
        });
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        addItem(menu, 'Lock Screen', 'Super+L', () => {
            Main.screenShield?.lock(true);
        });
        return;
    }

    const winTitle = win.get_title?.()?.trim();
    if (winTitle && winTitle !== appName) {
        const truncated = winTitle.length > 42 ? `${winTitle.slice(0, 41)}…` : winTitle;
        addItem(menu, truncated, '', null, {enabled: false});
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    // 1. Jika aplikasi mengekspor gtk-app-menu-object-path asli, tampilkan langsung
    let addedNativeAppSection = false;
    if (gtkClient?.hasAppMenu && appendGtkItems) {
        const nativeAppItems = gtkClient.getAppMenuItems();
        if (nativeAppItems.length > 0) {
            appendGtkItems(menu, gtkClient, nativeAppItems, 0);
            addedNativeAppSection = true;
        }
    }

    // 2. Jika tidak ada gtk-app-menu, sinkronkan aksi standar org.gtk.Actions (About, Preferences, Shortcuts)
    if (!addedNativeAppSection && gtkClient?.hasActions) {
        const nativeCandidates = [
            {
                label: `About ${appName}`,
                shortcut: '',
                actions: ['app.about', 'win.about', 'app.show-about', 'win.show-about'],
            },
            {
                label: 'Preferences…',
                shortcut: 'Ctrl+,',
                actions: ['app.preferences', 'win.preferences', 'app.settings', 'win.settings'],
            },
            {
                label: 'Keyboard Shortcuts',
                shortcut: 'Ctrl+?',
                actions: ['win.show-help-overlay', 'app.shortcuts', 'win.shortcuts'],
            },
        ];

        for (const entry of nativeCandidates) {
            const matched = gtkClient.findAvailableAction(entry.actions);
            if (!matched)
                continue;

            const info = gtkClient.inspectAction(matched.name, matched.target);
            addItem(
                menu,
                entry.label,
                entry.shortcut,
                () => gtkClient.activateAction(matched.name, matched.target),
                {enabled: info.enabled}
            );
            addedNativeAppSection = true;
        }
    }

    if (addedNativeAppSection)
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    if (app?.can_open_new_window?.()) {
        addItem(menu, 'New Window', '', () => {
            const newWinAction = gtkClient?.findAvailableAction(['app.new-window', 'win.new-window']);
            if (newWinAction && gtkClient.activateAction(newWinAction.name, newWinAction.target))
                return;
            app.open_new_window(-1);
        });
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    addItem(menu, `Hide ${appName}`, '', () => {
        try {
            win.minimize();
        } catch {
            // Abaikan
        }
    });

    addItem(menu, `Quit ${appName}`, 'Ctrl+Q', () => {
        try {
            const quitAction = gtkClient?.findAvailableAction(['app.quit']);
            if (quitAction && gtkClient.activateAction(quitAction.name, quitAction.target))
                return;
            if (app)
                app.request_quit();
            else
                win.delete(global.get_current_time());
        } catch {
            // Abaikan
        }
    });
}

/**
 * Bangun daftar menu adaptif yang sinkron dengan aplikasi aktif
 * (menggabungkan profil khusus aplikasi + aksi D-Bus GTK asli jika tersedia).
 *
 * @param {import('gi://Meta').default.Window|null} win
 * @param {import('gi://Shell').default.App|null} app
 * @param {KeyShortcutSender} keySender
 * @param {import('./gtkMenuClient.js').GtkMenuClient|null} [gtkClient]
 * @returns {{profileId: string, menus: Array<{label: string, populate: Function}>}}
 */
export function buildAdaptiveMenus(win, app, keySender, gtkClient = null) {
    if (!win) {
        return {
            profileId: 'desktop',
            menus: buildDesktopFallbackMenus(),
        };
    }

    const {id, menus} = resolveAdaptiveAppMenus(win, app);
    const ctx = {win, app, keySender, gtkClient};

    return {
        profileId: id,
        menus: menus.map(entry => ({
            label: entry.label,
            populate: (menu, addItem) => entry.populate(menu, addItem, ctx),
        })),
    };
}

// Alias kompatibilitas dengan nama lama
export function buildFallbackMenus(win, app, keySender, gtkClient = null) {
    return buildAdaptiveMenus(win, app, keySender, gtkClient).menus;
}

function buildDesktopFallbackMenus() {
    return [
        {
            label: 'File',
            populate: (menu, addItem) => {
                menu.removeAll();
                addItem(menu, 'Open Files', '', () => {
                    launchFirstAvailableApp(['org.gnome.Nautilus.desktop']);
                });
                addItem(menu, 'Open Terminal', '', () => {
                    launchFirstAvailableApp([
                        'org.gnome.Ptyxis.desktop',
                        'org.gnome.Console.desktop',
                        'org.gnome.Terminal.desktop',
                    ]);
                });
            },
        },
        {
            label: 'View',
            populate: (menu, addItem) => {
                menu.removeAll();
                addItem(menu, 'Activities Overview', 'Super', () => {
                    Main.overview.toggle();
                });
                addItem(menu, 'Show Applications', 'Super+A', () => {
                    Main.overview.showApps();
                });
            },
        },
        {
            label: 'Window',
            populate: (menu, addItem) => {
                menu.removeAll();
                const workspace = global.workspace_manager.get_active_workspace();
                const windows = workspace.list_windows().filter(w => !w.skip_taskbar);

                if (windows.length === 0) {
                    addItem(menu, 'No Open Windows', '', null, {enabled: false});
                    return;
                }

                for (const w of windows) {
                    const rawTitle = w.get_title?.()?.trim() || 'Untitled Window';
                    const title = rawTitle.length > 42 ? `${rawTitle.slice(0, 41)}…` : rawTitle;
                    addItem(menu, title, '', () => {
                        try {
                            w.activate(global.get_current_time());
                        } catch {
                            // Abaikan
                        }
                    });
                }
            },
        },
    ];
}
