import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {DBusMenuClient} from './dbusMenuClient.js';
import {CanonicalAppMenuRegistrar} from './dbusRegistrar.js';
import {
    KeyShortcutSender,
    buildAdaptiveMenus,
    getDisplayAppName,
    populateAppMenu,
} from './fallbackMenu.js';
import {GtkMenuClient} from './gtkMenuClient.js';

function createStyledMenuItem(label, shortcut, onActivate, options = {}) {
    const {
        enabled = true,
        ornament = PopupMenu.Ornament.NONE,
    } = options;

    const item = new PopupMenu.PopupMenuItem(label);
    item.setOrnament(ornament);
    item.setSensitive(Boolean(enabled));

    if (shortcut) {
        const accelLabel = new St.Label({
            text: shortcut,
            style_class: 'arwi-menu-shortcut',
            opacity: 160,
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        item.add_child(accelLabel);
    }

    if (enabled && onActivate) {
        item.connect('activate', () => {
            onActivate();
        });
    }

    return item;
}

function addStyledMenuItem(menu, label, shortcut, onActivate, options = {}) {
    const item = createStyledMenuItem(label, shortcut, onActivate, options);
    menu.addMenuItem(item);
    return item;
}

/**
 * Pengelola Global Menu ala macOS di bagian kiri top panel GNOME Shell.
 * Tidak mengubah gaya/layout panel bawaan — hanya menambahkan tombol-tombol
 * menu (Nama Aplikasi, File, Edit, View, Window, dst.) ke dalam Main.panel._leftBox.
 */
export class GlobalMenuBar {
    constructor(config) {
        this._config = config;
        this._destroyed = false;

        this._windowTracker = Shell.WindowTracker.get_default();
        this._keySender = new KeyShortcutSender();
        this._registrar = new CanonicalAppMenuRegistrar(() => this._scheduleRefresh());

        this._buttons = [];
        this._trackedWindow = null;
        this._dbusClient = null;
        this._gtkClient = null;
        this._openDBusMenu = null;
        this._populatingDBusSubmenu = false;
        this._currentSignature = '';
        this._refreshIdleId = 0;
        this._refreshDeferred = false;
        this._renderToken = 0;

        this._container = new St.BoxLayout({
            name: 'arwiGlobalMenu',
            style_class: 'arwi-global-menu-box',
            y_expand: true,
        });

        this._insertIntoPanel();
        this._connectSignals();
        this._updateOverviewVisibility(Main.overview.visibleTarget);
        this._scheduleRefresh();
    }

    updateConfig(newConfig) {
        this._config = {...this._config, ...newConfig};
        this._currentSignature = '';
        this._updateOverviewVisibility(Main.overview.visibleTarget);
        this._scheduleRefresh();
    }

    _insertIntoPanel() {
        const leftBox = Main.panel._leftBox;
        const pos = this._config.positionInLeftBox;

        if (typeof pos === 'number' && pos >= 0) {
            const count = leftBox.get_n_children();
            leftBox.insert_child_at_index(this._container, Math.min(pos, count));
        } else {
            leftBox.add_child(this._container);
        }
    }

    _connectSignals() {
        global.display.connectObject(
            'notify::focus-window', () => this._onFocusChanged(),
            this
        );

        this._windowTracker.connectObject(
            'notify::focus-app', () => this._onFocusChanged(),
            this
        );

        Main.overview.connectObject(
            'showing', () => this._updateOverviewVisibility(true),
            'hiding', () => this._updateOverviewVisibility(false),
            this
        );
    }

    _updateOverviewVisibility(inOverview) {
        if (this._config.hideInOverview && inOverview) {
            this._closeAllMenus();
            this._container.hide();
        } else {
            this._container.show();
        }
    }

    _hasOpenMenu() {
        return this._buttons.some(btn => btn.menu?.isOpen);
    }

    _closeAllMenus() {
        for (const btn of this._buttons) {
            try {
                btn.menu?.close({animate: false});
            } catch {
                // Abaikan
            }
        }
    }

    _onFocusChanged() {
        const win = global.display.focus_window;
        if (win !== this._trackedWindow) {
            this._untrackWindow();
            if (win)
                this._trackWindow(win);
        }
        this._scheduleRefresh();
    }

    _trackWindow(win) {
        this._trackedWindow = win;
        win.connectObject(
            'notify::gtk-menubar-object-path', () => this._scheduleRefresh(),
            'notify::gtk-app-menu-object-path', () => this._scheduleRefresh(),
            'notify::gtk-application-object-path', () => this._scheduleRefresh(),
            'notify::gtk-window-object-path', () => this._scheduleRefresh(),
            'notify::gtk-unique-bus-name', () => this._scheduleRefresh(),
            'notify::wm-class', () => this._scheduleRefresh(),
            'unmanaged', () => {
                this._untrackWindow();
                this._scheduleRefresh();
            },
            this
        );
    }

    _untrackWindow() {
        if (!this._trackedWindow)
            return;

        try {
            this._trackedWindow.disconnectObject(this);
        } catch {
            // Abaikan jika jendela sudah dihancurkan
        }
        this._trackedWindow = null;
    }

    _scheduleRefresh() {
        if (this._destroyed || this._refreshIdleId)
            return;

        this._refreshIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshIdleId = 0;
            if (!this._destroyed)
                this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearDBusClient() {
        if (this._dbusClient) {
            this._dbusClient.destroy();
            this._dbusClient = null;
        }
        this._openDBusMenu = null;
    }

    _clearGtkClient() {
        if (this._gtkClient) {
            this._gtkClient.destroy();
            this._gtkClient = null;
        }
    }

    _clearClients() {
        this._clearDBusClient();
        this._clearGtkClient();
    }

    _syncGtkClient(win) {
        if (!win) {
            this._clearGtkClient();
            return null;
        }

        if (this._gtkClient?.matchesWindow(win))
            return this._gtkClient;

        this._clearGtkClient();

        const busName = win.get_gtk_unique_bus_name?.();
        const hasAnyPath = Boolean(
            win.get_gtk_menubar_object_path?.() ||
            win.get_gtk_app_menu_object_path?.() ||
            win.get_gtk_application_object_path?.() ||
            win.get_gtk_window_object_path?.()
        );

        if (!busName || !hasAnyPath)
            return null;

        const client = new GtkMenuClient(win, source => {
            if (source === 'menubar')
                this._scheduleRefresh();
        });

        if (!client.isValid) {
            client.destroy();
            return null;
        }

        this._gtkClient = client;
        return client;
    }

    _onDBusLayoutUpdated(parentId) {
        if (this._destroyed)
            return;

        if (
            this._openDBusMenu &&
            !this._populatingDBusSubmenu &&
            this._openDBusMenu.client === this._dbusClient &&
            this._openDBusMenu.menu?.isOpen &&
            (parentId === this._openDBusMenu.parentId || parentId === -1)
        ) {
            const {menu, client, parentId: openParentId} = this._openDBusMenu;
            this._populateDBusSubmenu(menu, client, openParentId, false);
            return;
        }

        if (parentId === 0 || parentId === -1)
            this._scheduleRefresh();
    }

    _clearButtons() {
        for (const btn of this._buttons) {
            try {
                if (btn.menu)
                    Main.panel.menuManager.removeMenu(btn.menu);
                btn.destroy();
            } catch {
                // Abaikan jika aktor sudah dihancurkan
            }
        }
        this._buttons = [];
    }

    _createTopMenuButton(
        labelText,
        {isAppName = false, onOpen = null, onClose = null, initialPopulate = null} = {}
    ) {
        const btn = new PanelMenu.Button(0.0, labelText, false);
        btn.add_style_class_name('arwi-menu-button');
        if (isAppName)
            btn.add_style_class_name('arwi-app-name-button');

        const displayText = isAppName && labelText.length > this._config.maxAppNameLength
            ? `${labelText.slice(0, this._config.maxAppNameLength - 1)}…`
            : labelText;

        const label = new St.Label({
            text: displayText,
            style_class: isAppName ? 'arwi-app-name-label' : 'arwi-menu-label',
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        btn.add_child(label);

        // PopupMenu.open() langsung mengembalikan false jika menu.isEmpty() === true.
        // Pastikan setiap menu sudah memiliki isi (atau placeholder) sebelum dibuka.
        if (initialPopulate)
            initialPopulate(btn.menu);
        if (btn.menu.isEmpty())
            addStyledMenuItem(btn.menu, 'Loading…', '', null, {enabled: false});

        btn.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                if (onOpen)
                    onOpen(btn.menu);
            } else {
                if (onClose)
                    onClose(btn.menu);
                if (this._refreshDeferred && !this._hasOpenMenu()) {
                    this._refreshDeferred = false;
                    this._scheduleRefresh();
                }
            }
        });

        Main.panel.menuManager.addMenu(btn.menu);
        this._container.add_child(btn.container);
        this._buttons.push(btn);
        return btn;
    }

    async _refresh() {
        // Jangan hancurkan tombol saat pengguna sedang membuka dropdown menu
        if (this._hasOpenMenu()) {
            this._refreshDeferred = true;
            return;
        }
        this._refreshDeferred = false;

        const token = ++this._renderToken;

        const win = global.display.focus_window;
        if (win && win !== this._trackedWindow) {
            this._untrackWindow();
            this._trackWindow(win);
        }

        // Jangan tampilkan apa pun saat di desktop jika showOnDesktop = false
        if (!win && !this._config.showOnDesktop) {
            this._currentSignature = '';
            this._clearClients();
            this._clearButtons();
            return;
        }

        const app = win ? this._windowTracker.get_window_app(win) : null;
        const appName = getDisplayAppName(win, app);

        // Sinkronkan GtkMenuClient lebih awal agar org.gtk.Actions & gtk-app-menu
        // selalu siap dipakai baik di mode GTK Menubar maupun mode Adaptif.
        const gtkClient = this._syncGtkClient(win);

        // 1. Cek Canonical DBusMenu (Electron/VS Code, Qt, LibreOffice, GTK+appmenu-gtk-module)
        const dbusEntry = win ? this._registrar.getMenuForMetaWindow(win) : null;
        if (dbusEntry) {
            let client = this._dbusClient;
            if (
                !client ||
                client.service !== dbusEntry.service ||
                client.objectPath !== dbusEntry.objectPath
            ) {
                this._clearDBusClient();
                client = new DBusMenuClient(
                    dbusEntry.service,
                    dbusEntry.objectPath,
                    parentId => this._onDBusLayoutUpdated(parentId)
                );
                this._dbusClient = client;
            }

            const rootLayout = await client.getLayout(0, 1);
            if (this._destroyed || token !== this._renderToken)
                return;
            if (this._hasOpenMenu()) {
                this._refreshDeferred = true;
                return;
            }

            const topItems = (rootLayout?.children ?? []).filter(
                c => c.visible && c.type !== 'separator' && c.label
            );

            if (topItems.length > 0) {
                const sig = `dbus:${dbusEntry.service}:${dbusEntry.objectPath}:${appName}:${topItems.map(i => `${i.id}:${i.label}`).join('|')}`;
                if (sig !== this._currentSignature) {
                    this._currentSignature = sig;
                    this._renderDBusMenus(win, app, appName, client, topItems);
                }
                return;
            }
        }

        // Tidak ada DBusMenu aktif untuk jendela ini
        this._clearDBusClient();

        // 2. Cek GTK Native Menubar (org.gtk.Menus + org.gtk.Actions)
        if (gtkClient?.hasMenubar) {
            const topMenus = gtkClient.getTopLevelMenus();
            if (topMenus.length > 0) {
                const sig = `gtk:${gtkClient.busName}:${gtkClient.menubarPath}:${appName}:${topMenus.map(m => m.label).join('|')}`;
                if (sig !== this._currentSignature) {
                    this._currentSignature = sig;
                    this._renderGtkMenus(win, app, appName, gtkClient, topMenus);
                }
                return;
            }

            // Gio.DBusMenuModel masih memuat asinkron; biarkan gtkClient hidup agar
            // items-changed memicu refresh saat data tiba, tampilkan menu adaptif sementara.
            this._renderAdaptiveIfChanged(win, app, appName, gtkClient, 'adaptive-wait');
            return;
        }

        // 3. Menu Adaptif Per-Aplikasi + Jembatan org.gtk.Actions asli
        this._renderAdaptiveIfChanged(win, app, appName, gtkClient, 'adaptive');
    }

    _renderAdaptiveIfChanged(win, app, appName, gtkClient, modePrefix) {
        const {profileId, menus} = buildAdaptiveMenus(win, app, this._keySender, gtkClient);
        const winKey = win ? win.get_id?.() ?? appName : 'desktop';
        const sig = `${modePrefix}:${winKey}:${appName}:${profileId}:${menus.map(m => m.label).join('|')}`;
        if (sig !== this._currentSignature) {
            this._currentSignature = sig;
            this._renderAdaptive(win, app, appName, menus);
        }
    }

    _addAppNameButton(win, app, appName) {
        if (!this._config.showAppName)
            return;

        const fillMenu = menu => {
            populateAppMenu(
                menu,
                win,
                app,
                appName,
                addStyledMenuItem,
                this._gtkClient,
                (targetMenu, client, items, depth) => this._appendGtkItems(targetMenu, client, items, depth)
            );
        };

        this._createTopMenuButton(appName, {
            isAppName: true,
            initialPopulate: fillMenu,
            onOpen: fillMenu,
        });
    }

    _renderDBusMenus(win, app, appName, client, topItems) {
        this._clearButtons();
        this._addAppNameButton(win, app, appName);

        const maxItems = this._config.maxMenuItems;
        const visibleItems = topItems.slice(0, maxItems);

        for (const topItem of visibleItems) {
            this._createTopMenuButton(topItem.label, {
                onOpen: menu => {
                    this._openDBusMenu = {menu, client, parentId: topItem.id};
                    client.sendEvent(topItem.id, 'opened');
                    this._populateDBusSubmenu(menu, client, topItem.id, true);
                },
                onClose: menu => {
                    if (this._openDBusMenu?.menu === menu)
                        this._openDBusMenu = null;
                    if (!this._destroyed && client === this._dbusClient)
                        client.sendEvent(topItem.id, 'closed');
                },
            });
        }
    }

    async _populateDBusSubmenu(menu, client, parentId, showLoading = true) {
        this._populatingDBusSubmenu = true;
        try {
            if (showLoading) {
                menu.removeAll();
                addStyledMenuItem(menu, 'Loading…', '', null, {enabled: false});
            }

            await client.aboutToShow(parentId);
            const layout = await client.getLayout(parentId, 3);

            if (this._destroyed || client !== this._dbusClient)
                return;

            menu.removeAll();

            const children = (layout?.children ?? []).filter(c => c.visible);
            if (children.length === 0) {
                addStyledMenuItem(menu, '(Empty)', '', null, {enabled: false});
                return;
            }

            this._appendDBusNodes(menu, client, children, 0);
            if (menu.isEmpty())
                addStyledMenuItem(menu, '(Empty)', '', null, {enabled: false});
        } finally {
            this._populatingDBusSubmenu = false;
        }
    }

    _appendDBusNodes(targetMenu, client, nodes, depth) {
        let lastWasSeparator = true;

        for (const node of nodes) {
            if (!node.visible)
                continue;

            if (node.type === 'separator') {
                if (!lastWasSeparator) {
                    targetMenu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                    lastWasSeparator = true;
                }
                continue;
            }

            if (!node.label)
                continue;

            lastWasSeparator = false;

            const isSubmenu = node.childrenDisplay === 'submenu' || node.children.length > 0;
            if (isSubmenu && depth < 3) {
                const subItem = new PopupMenu.PopupSubMenuMenuItem(node.label);
                subItem.setSensitive(node.enabled);

                if (node.children.length > 0) {
                    this._appendDBusNodes(subItem.menu, client, node.children, depth + 1);
                    if (subItem.menu.isEmpty())
                        addStyledMenuItem(subItem.menu, '(Empty)', '', null, {enabled: false});
                } else {
                    // Placeholder wajib ada agar PopupSubMenu.open() tidak dibatalkan oleh isEmpty()
                    addStyledMenuItem(subItem.menu, 'Loading…', '', null, {enabled: false});

                    // Muat submenu yang belum terambil saat dibuka
                    let loaded = false;
                    subItem.menu.connect('open-state-changed', async (_m, isOpen) => {
                        if (!isOpen || loaded)
                            return;
                        loaded = true;
                        client.sendEvent(node.id, 'opened');
                        await client.aboutToShow(node.id);
                        const subLayout = await client.getLayout(node.id, 2);
                        if (this._destroyed || client !== this._dbusClient)
                            return;
                        subItem.menu.removeAll();
                        this._appendDBusNodes(
                            subItem.menu,
                            client,
                            subLayout?.children ?? [],
                            depth + 1
                        );
                        if (subItem.menu.isEmpty())
                            addStyledMenuItem(subItem.menu, '(Empty)', '', null, {enabled: false});
                    });
                }

                targetMenu.addMenuItem(subItem);
                continue;
            }

            let ornament = PopupMenu.Ornament.NONE;
            if (node.toggleType === 'checkmark' && node.toggleState === 1)
                ornament = PopupMenu.Ornament.CHECK;
            else if (node.toggleType === 'radio' && node.toggleState === 1)
                ornament = PopupMenu.Ornament.DOT;

            addStyledMenuItem(
                targetMenu,
                node.label,
                node.shortcut,
                () => client.sendEvent(node.id, 'clicked'),
                {enabled: node.enabled, ornament}
            );
        }
    }

    _renderGtkMenus(win, app, appName, gtkClient, topMenus) {
        this._clearButtons();
        this._addAppNameButton(win, app, appName);

        const maxItems = this._config.maxMenuItems;
        const visibleMenus = topMenus.slice(0, maxItems);

        for (const entry of visibleMenus) {
            const fillGtkMenu = menu => {
                menu.removeAll();
                const items = gtkClient.readMenuItems(entry.submenu);
                if (items.length === 0) {
                    addStyledMenuItem(menu, '(Empty)', '', null, {enabled: false});
                    return;
                }
                this._appendGtkItems(menu, gtkClient, items, 0);
                if (menu.isEmpty())
                    addStyledMenuItem(menu, '(Empty)', '', null, {enabled: false});
            };

            const btn = this._createTopMenuButton(entry.label, {
                initialPopulate: fillGtkMenu,
                onOpen: fillGtkMenu,
            });

            // Gio.DBusMenuModel memuat submenu secara asinkron setelah get_n_items() pertama;
            // perbarui isi menu secara langsung bila item tiba saat menu terbuka.
            if (entry.submenu) {
                const sigId = entry.submenu.connect('items-changed', () => {
                    if (!this._destroyed && gtkClient === this._gtkClient && btn.menu?.isOpen)
                        fillGtkMenu(btn.menu);
                });
                btn.connect('destroy', () => {
                    try {
                        entry.submenu.disconnect(sigId);
                    } catch {
                        // Abaikan jika model sudah dihancurkan
                    }
                });
            }
        }
    }

    _appendGtkItems(targetMenu, gtkClient, items, depth) {
        for (const entry of items) {
            if (entry.type === 'separator') {
                targetMenu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                continue;
            }

            if (entry.type === 'submenu' && depth < 3) {
                const subItem = new PopupMenu.PopupSubMenuMenuItem(entry.label);
                const fillSubmenu = () => {
                    subItem.menu.removeAll();
                    const subItems = gtkClient.readMenuItems(entry.submenu);
                    if (subItems.length > 0)
                        this._appendGtkItems(subItem.menu, gtkClient, subItems, depth + 1);
                    if (subItem.menu.isEmpty())
                        addStyledMenuItem(subItem.menu, '(Empty)', '', null, {enabled: false});
                };

                fillSubmenu();

                if (entry.submenu) {
                    const sigId = entry.submenu.connect('items-changed', () => {
                        if (!this._destroyed && gtkClient === this._gtkClient && subItem.menu?.isOpen)
                            fillSubmenu();
                    });
                    subItem.connect('destroy', () => {
                        try {
                            entry.submenu.disconnect(sigId);
                        } catch {
                            // Abaikan
                        }
                    });
                }

                targetMenu.addMenuItem(subItem);
                continue;
            }

            let ornament = PopupMenu.Ornament.NONE;
            if (entry.toggleType === 'checkmark' && entry.checked)
                ornament = PopupMenu.Ornament.CHECK;
            else if (entry.toggleType === 'radio' && entry.checked)
                ornament = PopupMenu.Ornament.DOT;

            addStyledMenuItem(
                targetMenu,
                entry.label,
                entry.shortcut,
                () => gtkClient.activateAction(entry.fullAction, entry.target),
                {enabled: entry.enabled, ornament}
            );
        }
    }

    _renderAdaptive(win, app, appName, menus) {
        this._clearButtons();
        this._addAppNameButton(win, app, appName);

        if (!this._config.enableFallbackMenus)
            return;

        for (const entry of menus.slice(0, this._config.maxMenuItems)) {
            const fillAdaptive = menu => {
                entry.populate(menu, addStyledMenuItem);
            };
            this._createTopMenuButton(entry.label, {
                initialPopulate: fillAdaptive,
                onOpen: fillAdaptive,
            });
        }
    }

    destroy() {
        this._destroyed = true;
        this._renderToken++;

        if (this._refreshIdleId) {
            GLib.Source.remove(this._refreshIdleId);
            this._refreshIdleId = 0;
        }

        global.display.disconnectObject(this);
        this._windowTracker.disconnectObject(this);
        Main.overview.disconnectObject(this);

        this._untrackWindow();
        this._clearClients();
        this._clearButtons();

        this._registrar?.destroy();
        this._registrar = null;

        this._keySender?.destroy();
        this._keySender = null;

        this._container?.destroy();
        this._container = null;
    }
}
