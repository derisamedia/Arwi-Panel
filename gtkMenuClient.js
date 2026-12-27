import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {cleanMnemonic} from './dbusMenuClient.js';

/**
 * Format accelerator GTK ("<Primary>s", "<Control><Shift>z") menjadi "Ctrl+S", "Ctrl+Shift+Z".
 *
 * @param {string} accel
 * @returns {string}
 */
function formatGtkAccel(accel) {
    if (!accel || typeof accel !== 'string')
        return '';

    const text = accel
        .replace(/<Primary>/gi, 'Ctrl+')
        .replace(/<Control>/gi, 'Ctrl+')
        .replace(/<Shift>/gi, 'Shift+')
        .replace(/<Alt>/gi, 'Alt+')
        .replace(/<Super>/gi, 'Super+');

    const parts = text.split('+');
    if (parts.length > 0) {
        const last = parts[parts.length - 1];
        if (last.length === 1)
            parts[parts.length - 1] = last.toUpperCase();
        else if (last === 'plus')
            parts[parts.length - 1] = '+';
        else if (last === 'minus')
            parts[parts.length - 1] = '-';
        else if (last === 'Return')
            parts[parts.length - 1] = 'Enter';
        else if (last === 'Escape')
            parts[parts.length - 1] = 'Esc';
    }

    return parts.join('+');
}

/**
 * Klien untuk membaca menubar GTK native (org.gtk.Menus), app-menu GTK,
 * serta jembatan aksi D-Bus asli (org.gtk.Actions: app.* & win.*) dari Meta.Window.
 *
 * Dengan dukungan org.gtk.Actions, aplikasi GNOME/GTK4 modern tanpa menubar
 * (seperti Files/Nautilus, Ptyxis, Text Editor, Papers, Loupe, Calculator, dll.)
 * tetap bisa mengeksekusi aksi D-Bus asli dan mensinkronkan status toggle-nya.
 */
export class GtkMenuClient {
    constructor(win, onChanged) {
        this._onChanged = onChanged;
        this._destroyed = false;
        this._menuModel = null;
        this._appMenuModel = null;
        this._signalDisconnections = [];
        this._actionGroups = new Map();

        const busName = win?.get_gtk_unique_bus_name?.() ?? null;
        const menubarPath = win?.get_gtk_menubar_object_path?.() ?? null;
        const appMenuPath = win?.get_gtk_app_menu_object_path?.() ?? null;
        const appPath = win?.get_gtk_application_object_path?.() ?? null;
        const winPath = win?.get_gtk_window_object_path?.() ?? null;

        this._busName = busName;
        this._menubarPath = menubarPath;
        this._appMenuPath = appMenuPath;
        this._appPath = appPath;
        this._winPath = winPath;

        if (!busName || (!menubarPath && !appMenuPath && !appPath && !winPath))
            return;

        const conn = Gio.DBus.session;

        if (menubarPath) {
            try {
                this._menuModel = Gio.DBusMenuModel.get(conn, busName, menubarPath);
                const sigId = this._menuModel.connect('items-changed', () => {
                    if (!this._destroyed && this._onChanged)
                        this._onChanged('menubar');
                });
                this._signalDisconnections.push(() => this._menuModel?.disconnect(sigId));
            } catch {
                this._menuModel = null;
            }
        }

        if (appMenuPath) {
            try {
                this._appMenuModel = Gio.DBusMenuModel.get(conn, busName, appMenuPath);
                // Pemicu muat asinkron agar isi app menu siap sebelum tombol diklik
                this._appMenuModel.get_n_items();
                const sigId = this._appMenuModel.connect('items-changed', () => {
                    if (!this._destroyed && this._onChanged)
                        this._onChanged('appmenu');
                });
                this._signalDisconnections.push(() => this._appMenuModel?.disconnect(sigId));
            } catch {
                this._appMenuModel = null;
            }
        }

        if (appPath)
            this._attachActionGroup(conn, busName, appPath, 'app');

        if (winPath)
            this._attachActionGroup(conn, busName, winPath, 'win');
    }

    _attachActionGroup(conn, busName, objectPath, prefix) {
        try {
            const group = Gio.DBusActionGroup.get(conn, busName, objectPath);
            this._actionGroups.set(prefix, group);
            // Panggil list_actions() agar GIO segera mengambil DescribeAll secara asinkron
            group.list_actions();
        } catch {
            // Abaikan jika action group tidak tersedia
        }
    }

    get isValid() {
        return this._menuModel !== null || this._appMenuModel !== null || this._actionGroups.size > 0;
    }

    get hasMenubar() {
        return this._menuModel !== null;
    }

    get hasAppMenu() {
        return this._appMenuModel !== null;
    }

    get hasActions() {
        return this._actionGroups.size > 0;
    }

    get busName() {
        return this._busName;
    }

    get menubarPath() {
        return this._menubarPath;
    }

    matchesWindow(win) {
        if (!win)
            return false;

        return (
            this._busName === (win.get_gtk_unique_bus_name?.() ?? null) &&
            this._menubarPath === (win.get_gtk_menubar_object_path?.() ?? null) &&
            this._appMenuPath === (win.get_gtk_app_menu_object_path?.() ?? null) &&
            this._appPath === (win.get_gtk_application_object_path?.() ?? null) &&
            this._winPath === (win.get_gtk_window_object_path?.() ?? null)
        );
    }

    /**
     * Ambil daftar menu level atas (mis. File, Edit, View, ...).
     *
     * @returns {Array<{label: string, submenu: Gio.MenuModel}>}
     */
    getTopLevelMenus() {
        if (!this._menuModel)
            return [];

        const menus = [];
        this._collectTopLevel(this._menuModel, menus);
        return menus;
    }

    /**
     * Baca item-item dari gtk-app-menu-object-path (jika diekspor aplikasi).
     *
     * @returns {Array<object>}
     */
    getAppMenuItems() {
        if (!this._appMenuModel)
            return [];
        return this.readMenuItems(this._appMenuModel);
    }

    _collectTopLevel(model, outMenus) {
        const n = model.get_n_items();
        for (let i = 0; i < n; i++) {
            const section = model.get_item_link(i, Gio.MENU_LINK_SECTION);
            if (section) {
                this._collectTopLevel(section, outMenus);
                continue;
            }

            const submenu = model.get_item_link(i, Gio.MENU_LINK_SUBMENU);
            const labelVar = model.get_item_attribute_value(
                i,
                Gio.MENU_ATTRIBUTE_LABEL,
                GLib.VariantType.new('s')
            );
            const label = cleanMnemonic(labelVar ? labelVar.get_string()[0] : '');

            if (submenu && label)
                outMenus.push({label, submenu});
        }
    }

    /**
     * Baca item-item di dalam sebuah Gio.MenuModel menjadi struktur siap render.
     *
     * @param {Gio.MenuModel} model
     * @returns {Array<object>}
     */
    readMenuItems(model) {
        if (!model)
            return [];

        const items = [];
        const n = model.get_n_items();

        for (let i = 0; i < n; i++) {
            const section = model.get_item_link(i, Gio.MENU_LINK_SECTION);
            if (section) {
                if (items.length > 0 && items[items.length - 1].type !== 'separator')
                    items.push({type: 'separator'});

                const sectionItems = this.readMenuItems(section);
                items.push(...sectionItems);

                if (sectionItems.length > 0 && i < n - 1)
                    items.push({type: 'separator'});
                continue;
            }

            const labelVar = model.get_item_attribute_value(
                i,
                Gio.MENU_ATTRIBUTE_LABEL,
                GLib.VariantType.new('s')
            );
            const label = cleanMnemonic(labelVar ? labelVar.get_string()[0] : '');
            if (!label)
                continue;

            const submenu = model.get_item_link(i, Gio.MENU_LINK_SUBMENU);
            if (submenu) {
                items.push({
                    type: 'submenu',
                    label,
                    submenu,
                });
                continue;
            }

            const actionVar = model.get_item_attribute_value(
                i,
                Gio.MENU_ATTRIBUTE_ACTION,
                GLib.VariantType.new('s')
            );
            const fullAction = actionVar ? actionVar.get_string()[0] : '';
            const target = model.get_item_attribute_value(i, Gio.MENU_ATTRIBUTE_TARGET, null);

            const accelVar = model.get_item_attribute_value(
                i,
                'accel',
                GLib.VariantType.new('s')
            );
            const shortcut = formatGtkAccel(accelVar ? accelVar.get_string()[0] : '');

            const actionInfo = this.inspectAction(fullAction, target, true);

            items.push({
                type: 'item',
                label,
                shortcut,
                fullAction,
                target,
                enabled: actionInfo.enabled,
                toggleType: actionInfo.toggleType,
                checked: actionInfo.checked,
            });
        }

        // Rapikan separator di awal/akhir atau berurutan
        const cleaned = [];
        for (const item of items) {
            if (item.type === 'separator') {
                if (cleaned.length === 0 || cleaned[cleaned.length - 1].type === 'separator')
                    continue;
            }
            cleaned.push(item);
        }
        if (cleaned.length > 0 && cleaned[cleaned.length - 1].type === 'separator')
            cleaned.pop();

        return cleaned;
    }

    _splitAction(fullAction) {
        if (!fullAction || !fullAction.includes('.'))
            return [null, null];

        const dotIdx = fullAction.indexOf('.');
        return [fullAction.slice(0, dotIdx), fullAction.slice(dotIdx + 1)];
    }

    /**
     * Cek secara ketat apakah action (mis. "win.show-hidden-files" atau "app.preferences")
     * benar-benar diekspor oleh aplikasi aktif melalui org.gtk.Actions.
     *
     * @param {string} fullAction
     * @returns {boolean}
     */
    hasAction(fullAction) {
        if (this._destroyed)
            return false;

        const [prefix, name] = this._splitAction(fullAction);
        if (!prefix || !name)
            return false;

        const group = this._actionGroups.get(prefix);
        if (!group)
            return false;

        try {
            return Boolean(group.has_action(name));
        } catch {
            return false;
        }
    }

    /**
     * Cari kandidat action pertama yang benar-benar tersedia di aplikasi aktif.
     *
     * @param {Array<string|{name: string, target?: GLib.Variant|null}>} candidates
     * @returns {{name: string, target: GLib.Variant|null}|null}
     */
    findAvailableAction(candidates) {
        if (this._destroyed || !Array.isArray(candidates))
            return null;

        for (const candidate of candidates) {
            const name = typeof candidate === 'string' ? candidate : candidate?.name;
            const target = typeof candidate === 'string' ? null : (candidate?.target ?? null);
            if (name && this.hasAction(name))
                return {name, target};
        }

        return null;
    }

    /**
     * Inspeksi status enabled & toggle sebuah action GTK.
     *
     * @param {string} fullAction
     * @param {GLib.Variant|null} [target]
     * @param {boolean} [optimisticIfMissing]
     * @returns {{available: boolean, enabled: boolean, toggleType: string, checked: boolean}}
     */
    inspectAction(fullAction, target = null, optimisticIfMissing = false) {
        const [prefix, name] = this._splitAction(fullAction);
        if (!prefix || !name)
            return {available: false, enabled: false, toggleType: '', checked: false};

        const group = this._actionGroups.get(prefix);
        if (!group) {
            return {
                available: false,
                enabled: optimisticIfMissing,
                toggleType: '',
                checked: false,
            };
        }

        try {
            if (!group.has_action(name)) {
                return {
                    available: false,
                    enabled: optimisticIfMissing,
                    toggleType: '',
                    checked: false,
                };
            }

            const enabled = group.get_action_enabled(name);
            const state = group.get_action_state(name);
            let toggleType = '';
            let checked = false;

            if (state) {
                if (state.is_of_type(GLib.VariantType.new('b'))) {
                    toggleType = 'checkmark';
                    checked = state.get_boolean();
                } else if (target && state.equal(target)) {
                    toggleType = 'radio';
                    checked = true;
                } else if (target) {
                    toggleType = 'radio';
                    checked = false;
                }
            }

            return {available: true, enabled, toggleType, checked};
        } catch {
            return {
                available: false,
                enabled: optimisticIfMissing,
                toggleType: '',
                checked: false,
            };
        }
    }

    activateAction(fullAction, target = null) {
        if (this._destroyed)
            return false;

        const [prefix, name] = this._splitAction(fullAction);
        if (!prefix || !name)
            return false;

        const group = this._actionGroups.get(prefix);
        if (!group)
            return false;

        try {
            group.activate_action(name, target ?? null);
            return true;
        } catch (e) {
            console.warn(`[Arwi Panel] Gagal menjalankan aksi GTK ${fullAction}: ${e.message}`);
            return false;
        }
    }

    destroy() {
        this._destroyed = true;
        for (const disconnect of this._signalDisconnections) {
            try {
                disconnect();
            } catch {
                // Abaikan jika model sudah dihancurkan
            }
        }
        this._signalDisconnections = [];
        this._menuModel = null;
        this._appMenuModel = null;
        this._actionGroups.clear();
        this._onChanged = null;
    }
}
