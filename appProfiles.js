import Clutter from 'gi://Clutter';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const CTRL = Clutter.KEY_Control_L;
const SHIFT = Clutter.KEY_Shift_L;
const ALT = Clutter.KEY_Alt_L;

const SEP = Object.freeze({sep: true});

function collectAppIdentifiers(win, app) {
    const raw = [
        app?.get_id?.(),
        win?.get_gtk_application_id?.(),
        win?.get_wm_class?.(),
        win?.get_wm_class_instance?.(),
    ];

    return raw
        .filter(Boolean)
        .map(s => String(s).toLowerCase().replace(/\.desktop$/, '').trim())
        .filter(Boolean);
}

function matchesAny(ids, patterns) {
    for (const id of ids) {
        for (const pattern of patterns) {
            if (typeof pattern === 'string') {
                if (id === pattern || id.includes(pattern))
                    return true;
            } else if (pattern.test(id)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Bangun bagian standar "Window" (Minimize, Maximize, Always on Top, Always on Visible Workspace,
 * serta daftar semua jendela terbuka dari aplikasi aktif).
 *
 * @param {object} ctx
 * @returns {Array<object>}
 */
function buildWindowMenuItems(ctx) {
    const {win, app} = ctx;
    const isMaximized = Boolean(win?.is_maximized?.());
    const isAbove = Boolean(win?.is_above?.());
    const isSticky = Boolean(win?.is_on_all_workspaces?.());

    const items = [
        {
            label: 'Minimize',
            run: () => {
                try {
                    win?.minimize();
                } catch {
                    // Abaikan
                }
            },
        },
        {
            label: isMaximized ? 'Unmaximize' : 'Maximize',
            run: () => {
                try {
                    if (win?.is_maximized?.())
                        win.unmaximize();
                    else
                        win?.maximize();
                } catch {
                    // Abaikan
                }
            },
        },
        SEP,
        {
            label: 'Always on Top',
            ornament: isAbove ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE,
            run: () => {
                try {
                    if (win?.is_above?.())
                        win.unmake_above();
                    else
                        win?.make_above();
                } catch {
                    // Abaikan
                }
            },
        },
        {
            label: 'Always on Visible Workspace',
            ornament: isSticky ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE,
            run: () => {
                try {
                    if (win?.is_on_all_workspaces?.())
                        win.unstick();
                    else
                        win?.stick();
                } catch {
                    // Abaikan
                }
            },
        },
    ];

    const appWindows = app?.get_windows?.().filter(w => !w.skip_taskbar) ?? [];
    if (appWindows.length > 0) {
        items.push(SEP);
        for (const w of appWindows) {
            const rawTitle = w.get_title?.()?.trim() || 'Untitled Window';
            const title = rawTitle.length > 42 ? `${rawTitle.slice(0, 41)}…` : rawTitle;
            items.push({
                label: title,
                ornament: w === win ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE,
                run: () => {
                    try {
                        w.activate(global.get_current_time());
                    } catch {
                        // Abaikan
                    }
                },
            });
        }
    }

    return items;
}

function makeFullscreenItem(win, shortcut = 'F11') {
    const isFullscreen = Boolean(win?.is_fullscreen?.());
    return {
        label: isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen',
        shortcut,
        gtkActions: ['win.fullscreen', 'win.toggle-fullscreen'],
        run: () => {
            try {
                if (win?.is_fullscreen?.())
                    win.unmake_fullscreen();
                else
                    win?.make_fullscreen();
            } catch {
                // Abaikan
            }
        },
    };
}

function makeCloseWindowItem(win, shortcut = 'Ctrl+W') {
    return {
        label: 'Close Window',
        shortcut,
        gtkActions: ['win.close'],
        run: () => {
            try {
                win?.delete(global.get_current_time());
            } catch {
                // Abaikan
            }
        },
    };
}

function makeNewWindowItem(app, win, keySender, shortcut = 'Ctrl+N', keys = [CTRL, Clutter.KEY_n]) {
    return {
        label: 'New Window',
        shortcut,
        gtkActions: ['app.new-window', 'win.new-window'],
        run: () => {
            if (app?.can_open_new_window?.())
                app.open_new_window(-1);
            else
                keySender.sendToWindow(win, keys);
        },
    };
}

function renderSpecItems(menu, items, ctx, addItem) {
    menu.removeAll();
    const {win, keySender, gtkClient} = ctx;

    let lastWasSep = true;

    for (const spec of items) {
        if (spec.sep) {
            if (!lastWasSep) {
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                lastWasSep = true;
            }
            continue;
        }

        // Cek apakah item punya aksi GTK D-Bus asli yang tersedia di aplikasi aktif
        const matchedAction = gtkClient && spec.gtkActions
            ? gtkClient.findAvailableAction(spec.gtkActions)
            : null;

        if (spec.onlyIfGtkAction && !matchedAction)
            continue;

        let enabled = spec.enabled !== false;
        let ornament = spec.ornament ?? PopupMenu.Ornament.NONE;

        if (matchedAction) {
            const info = gtkClient.inspectAction(matchedAction.name, matchedAction.target);
            if (info.available) {
                enabled = info.enabled;
                if (info.toggleType === 'checkmark' && info.checked)
                    ornament = PopupMenu.Ornament.CHECK;
                else if (info.toggleType === 'radio' && info.checked)
                    ornament = PopupMenu.Ornament.DOT;
            }
        }

        const onActivate = () => {
            if (matchedAction && gtkClient?.activateAction(matchedAction.name, matchedAction.target))
                return;
            if (spec.run) {
                spec.run(ctx);
                return;
            }
            if (spec.keys && spec.keys.length > 0)
                keySender.sendToWindow(win, spec.keys);
        };

        addItem(menu, spec.label, spec.shortcut ?? '', onActivate, {enabled, ornament});
        lastWasSep = false;
    }

    // Hapus separator menggantung di bagian akhir jika ada
    const menuItems = menu._getMenuItems?.() ?? [];
    if (menuItems.length > 0 && menuItems[menuItems.length - 1] instanceof PopupMenu.PopupSeparatorMenuItem)
        menuItems[menuItems.length - 1].destroy();
}

function makeMenuDef(label, getItems) {
    return {
        label,
        populate: (menu, addItem, ctx) => {
            renderSpecItems(menu, getItems(ctx), ctx, addItem);
        },
    };
}

/**
 * Daftar profil menu adaptif per aplikasi.
 * Dipakai saat aplikasi tidak mengekspor DBusMenu/GTK Menubar penuh.
 */
const APP_PROFILES = [
    // 1. Visual Studio Code / VSCodium / Cursor / Windsurf (mode custom titlebar)
    {
        id: 'vscode',
        match: [
            'com.microsoft.vscode',
            'vscode',
            /^(code|code-oss|code-insiders)$/,
            'codium',
            /^(cursor|windsurf)$/,
        ],
        buildMenus: () => [
            makeMenuDef('File', ({win, app, keySender}) => [
                {label: 'New Text File', shortcut: 'Ctrl+N', keys: [CTRL, Clutter.KEY_n]},
                makeNewWindowItem(app, win, keySender, 'Ctrl+Shift+N', [CTRL, SHIFT, Clutter.KEY_N]),
                SEP,
                {label: 'Open File…', shortcut: 'Ctrl+O', keys: [CTRL, Clutter.KEY_o]},
                SEP,
                {label: 'Save', shortcut: 'Ctrl+S', keys: [CTRL, Clutter.KEY_s]},
                {label: 'Save As…', shortcut: 'Ctrl+Shift+S', keys: [CTRL, SHIFT, Clutter.KEY_S]},
                SEP,
                {label: 'Close Editor', shortcut: 'Ctrl+W', keys: [CTRL, Clutter.KEY_w]},
                makeCloseWindowItem(win, ''),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Shift+Z', keys: [CTRL, SHIFT, Clutter.KEY_Z]},
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                SEP,
                {label: 'Find', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
                {label: 'Replace', shortcut: 'Ctrl+H', keys: [CTRL, Clutter.KEY_h]},
                {label: 'Find in Files', shortcut: 'Ctrl+Shift+F', keys: [CTRL, SHIFT, Clutter.KEY_F]},
                {label: 'Replace in Files', shortcut: 'Ctrl+Shift+H', keys: [CTRL, SHIFT, Clutter.KEY_H]},
                SEP,
                {label: 'Toggle Line Comment', shortcut: 'Ctrl+/', keys: [CTRL, Clutter.KEY_slash]},
            ]),
            makeMenuDef('Selection', () => [
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Move Line Up', shortcut: 'Alt+↑', keys: [ALT, Clutter.KEY_Up]},
                {label: 'Move Line Down', shortcut: 'Alt+↓', keys: [ALT, Clutter.KEY_Down]},
                {label: 'Copy Line Up', shortcut: 'Ctrl+Shift+Alt+↑', keys: [CTRL, SHIFT, ALT, Clutter.KEY_Up]},
                {label: 'Copy Line Down', shortcut: 'Ctrl+Shift+Alt+↓', keys: [CTRL, SHIFT, ALT, Clutter.KEY_Down]},
                SEP,
                {label: 'Add Next Occurrence', shortcut: 'Ctrl+D', keys: [CTRL, Clutter.KEY_d]},
                {label: 'Select All Occurrences', shortcut: 'Ctrl+Shift+L', keys: [CTRL, SHIFT, Clutter.KEY_L]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Command Palette…', shortcut: 'Ctrl+Shift+P', keys: [CTRL, SHIFT, Clutter.KEY_P]},
                SEP,
                {label: 'Explorer', shortcut: 'Ctrl+Shift+E', keys: [CTRL, SHIFT, Clutter.KEY_E]},
                {label: 'Search', shortcut: 'Ctrl+Shift+F', keys: [CTRL, SHIFT, Clutter.KEY_F]},
                {label: 'Source Control', shortcut: 'Ctrl+Shift+G', keys: [CTRL, SHIFT, Clutter.KEY_G]},
                {label: 'Extensions', shortcut: 'Ctrl+Shift+X', keys: [CTRL, SHIFT, Clutter.KEY_X]},
                SEP,
                {label: 'Toggle Primary Side Bar', shortcut: 'Ctrl+B', keys: [CTRL, Clutter.KEY_b]},
                {label: 'Toggle Panel', shortcut: 'Ctrl+J', keys: [CTRL, Clutter.KEY_j]},
                {label: 'Word Wrap', shortcut: 'Alt+Z', keys: [ALT, Clutter.KEY_z]},
                SEP,
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_equal]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Reset Zoom', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Go', () => [
                {label: 'Back', shortcut: 'Alt+←', keys: [ALT, Clutter.KEY_Left]},
                {label: 'Forward', shortcut: 'Alt+→', keys: [ALT, Clutter.KEY_Right]},
                SEP,
                {label: 'Go to File…', shortcut: 'Ctrl+P', keys: [CTRL, Clutter.KEY_p]},
                {label: 'Go to Symbol in Editor…', shortcut: 'Ctrl+Shift+O', keys: [CTRL, SHIFT, Clutter.KEY_O]},
                {label: 'Go to Line/Column…', shortcut: 'Ctrl+G', keys: [CTRL, Clutter.KEY_g]},
                {label: 'Go to Definition', shortcut: 'F12', keys: [Clutter.KEY_F12]},
            ]),
            makeMenuDef('Run', () => [
                {label: 'Start Debugging', shortcut: 'F5', keys: [Clutter.KEY_F5]},
                {label: 'Run Without Debugging', shortcut: 'Ctrl+F5', keys: [CTRL, Clutter.KEY_F5]},
                {label: 'Stop Debugging', shortcut: 'Shift+F5', keys: [SHIFT, Clutter.KEY_F5]},
                SEP,
                {label: 'Toggle Breakpoint', shortcut: 'F9', keys: [Clutter.KEY_F9]},
            ]),
            makeMenuDef('Terminal', () => [
                {label: 'New Terminal', shortcut: 'Ctrl+Shift+`', keys: [CTRL, SHIFT, Clutter.KEY_asciitilde]},
                {label: 'Split Terminal', shortcut: 'Ctrl+Shift+5', keys: [CTRL, SHIFT, Clutter.KEY_percent]},
                SEP,
                {label: 'Toggle Terminal', shortcut: 'Ctrl+`', keys: [CTRL, Clutter.KEY_grave]},
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 2. Google Chrome / Chromium / Brave / Edge / Vivaldi / Opera
    {
        id: 'chrome',
        match: ['google-chrome', 'com.google.chrome', 'chromium', 'brave', 'microsoft-edge', 'vivaldi', 'opera'],
        buildMenus: () => [
            makeMenuDef('File', ({win, app, keySender}) => [
                {label: 'New Tab', shortcut: 'Ctrl+T', keys: [CTRL, Clutter.KEY_t]},
                makeNewWindowItem(app, win, keySender),
                {label: 'New Incognito Window', shortcut: 'Ctrl+Shift+N', keys: [CTRL, SHIFT, Clutter.KEY_N]},
                {label: 'Reopen Closed Tab', shortcut: 'Ctrl+Shift+T', keys: [CTRL, SHIFT, Clutter.KEY_T]},
                SEP,
                {label: 'Open File…', shortcut: 'Ctrl+O', keys: [CTRL, Clutter.KEY_o]},
                {label: 'Save Page As…', shortcut: 'Ctrl+S', keys: [CTRL, Clutter.KEY_s]},
                {label: 'Print…', shortcut: 'Ctrl+P', keys: [CTRL, Clutter.KEY_p]},
                SEP,
                {label: 'Close Tab', shortcut: 'Ctrl+W', keys: [CTRL, Clutter.KEY_w]},
                makeCloseWindowItem(win, 'Ctrl+Shift+W'),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Shift+Z', keys: [CTRL, SHIFT, Clutter.KEY_Z]},
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                {label: 'Paste Without Formatting', shortcut: 'Ctrl+Shift+V', keys: [CTRL, SHIFT, Clutter.KEY_V]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Find…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Reload This Page', shortcut: 'Ctrl+R', keys: [CTRL, Clutter.KEY_r]},
                {label: 'Hard Reload', shortcut: 'Ctrl+Shift+R', keys: [CTRL, SHIFT, Clutter.KEY_R]},
                {label: 'Stop Loading', shortcut: 'Esc', keys: [Clutter.KEY_Escape]},
                SEP,
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Actual Size', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                {label: 'Developer Tools', shortcut: 'Ctrl+Shift+I', keys: [CTRL, SHIFT, Clutter.KEY_I]},
                {label: 'View Page Source', shortcut: 'Ctrl+U', keys: [CTRL, Clutter.KEY_u]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('History', () => [
                {label: 'Back', shortcut: 'Alt+←', keys: [ALT, Clutter.KEY_Left]},
                {label: 'Forward', shortcut: 'Alt+→', keys: [ALT, Clutter.KEY_Right]},
                SEP,
                {label: 'Show Full History', shortcut: 'Ctrl+H', keys: [CTRL, Clutter.KEY_h]},
                {label: 'Downloads', shortcut: 'Ctrl+J', keys: [CTRL, Clutter.KEY_j]},
                SEP,
                {label: 'Clear Browsing Data…', shortcut: 'Ctrl+Shift+Del', keys: [CTRL, SHIFT, Clutter.KEY_Delete]},
            ]),
            makeMenuDef('Bookmarks', () => [
                {label: 'Bookmark This Tab…', shortcut: 'Ctrl+D', keys: [CTRL, Clutter.KEY_d]},
                {label: 'Bookmark All Tabs…', shortcut: 'Ctrl+Shift+D', keys: [CTRL, SHIFT, Clutter.KEY_D]},
                SEP,
                {label: 'Bookmark Manager', shortcut: 'Ctrl+Shift+O', keys: [CTRL, SHIFT, Clutter.KEY_O]},
                {label: 'Toggle Bookmarks Bar', shortcut: 'Ctrl+Shift+B', keys: [CTRL, SHIFT, Clutter.KEY_B]},
            ]),
            makeMenuDef('Tab', () => [
                {label: 'Focus Address Bar', shortcut: 'Ctrl+L', keys: [CTRL, Clutter.KEY_l]},
                {label: 'Search Tabs…', shortcut: 'Ctrl+Shift+A', keys: [CTRL, SHIFT, Clutter.KEY_A]},
                SEP,
                {label: 'Next Tab', shortcut: 'Ctrl+Tab', keys: [CTRL, Clutter.KEY_Tab]},
                {label: 'Previous Tab', shortcut: 'Ctrl+Shift+Tab', keys: [CTRL, SHIFT, Clutter.KEY_ISO_Left_Tab]},
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 3. Mozilla Firefox / Zen / LibreWolf / Floorp
    {
        id: 'firefox',
        match: ['firefox', 'org.mozilla.firefox', 'librewolf', 'floorp', 'zen-browser', 'app.zen_browser'],
        buildMenus: () => [
            makeMenuDef('File', ({win, app, keySender}) => [
                {label: 'New Tab', shortcut: 'Ctrl+T', keys: [CTRL, Clutter.KEY_t]},
                makeNewWindowItem(app, win, keySender),
                {label: 'New Private Window', shortcut: 'Ctrl+Shift+P', keys: [CTRL, SHIFT, Clutter.KEY_P]},
                {label: 'Reopen Closed Tab', shortcut: 'Ctrl+Shift+T', keys: [CTRL, SHIFT, Clutter.KEY_T]},
                SEP,
                {label: 'Open File…', shortcut: 'Ctrl+O', keys: [CTRL, Clutter.KEY_o]},
                {label: 'Save Page As…', shortcut: 'Ctrl+S', keys: [CTRL, Clutter.KEY_s]},
                {label: 'Print…', shortcut: 'Ctrl+P', keys: [CTRL, Clutter.KEY_p]},
                SEP,
                {label: 'Close Tab', shortcut: 'Ctrl+W', keys: [CTRL, Clutter.KEY_w]},
                makeCloseWindowItem(win, 'Ctrl+Shift+W'),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Shift+Z', keys: [CTRL, SHIFT, Clutter.KEY_Z]},
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Find in Page…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Reload', shortcut: 'Ctrl+R', keys: [CTRL, Clutter.KEY_r]},
                {label: 'Force Reload', shortcut: 'Ctrl+Shift+R', keys: [CTRL, SHIFT, Clutter.KEY_R]},
                SEP,
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Actual Size', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                {label: 'Reader View', shortcut: 'Ctrl+Alt+R', keys: [CTRL, ALT, Clutter.KEY_r]},
                {label: 'Web Developer Tools', shortcut: 'Ctrl+Shift+I', keys: [CTRL, SHIFT, Clutter.KEY_I]},
                {label: 'Page Source', shortcut: 'Ctrl+U', keys: [CTRL, Clutter.KEY_u]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('History', () => [
                {label: 'Back', shortcut: 'Alt+←', keys: [ALT, Clutter.KEY_Left]},
                {label: 'Forward', shortcut: 'Alt+→', keys: [ALT, Clutter.KEY_Right]},
                SEP,
                {label: 'History Sidebar', shortcut: 'Ctrl+H', keys: [CTRL, Clutter.KEY_h]},
                {label: 'Downloads', shortcut: 'Ctrl+Shift+Y', keys: [CTRL, SHIFT, Clutter.KEY_Y]},
            ]),
            makeMenuDef('Bookmarks', () => [
                {label: 'Bookmark Current Tab', shortcut: 'Ctrl+D', keys: [CTRL, Clutter.KEY_d]},
                {label: 'Bookmarks Sidebar', shortcut: 'Ctrl+B', keys: [CTRL, Clutter.KEY_b]},
                {label: 'Manage Bookmarks', shortcut: 'Ctrl+Shift+O', keys: [CTRL, SHIFT, Clutter.KEY_O]},
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 4. GNOME Files (Nautilus) — terintegrasi langsung dengan aksi D-Bus Nautilus
    {
        id: 'nautilus',
        match: ['org.gnome.nautilus', 'nautilus'],
        buildMenus: () => [
            makeMenuDef('File', ({win, app, keySender}) => [
                makeNewWindowItem(app, win, keySender),
                {
                    label: 'New Tab',
                    shortcut: 'Ctrl+T',
                    gtkActions: ['win.new-tab'],
                    keys: [CTRL, Clutter.KEY_t],
                },
                {
                    label: 'New Folder…',
                    shortcut: 'Ctrl+Shift+N',
                    gtkActions: ['view.new-folder', 'win.new-folder'],
                    keys: [CTRL, SHIFT, Clutter.KEY_N],
                },
                SEP,
                {label: 'Rename…', shortcut: 'F2', keys: [Clutter.KEY_F2]},
                {label: 'Properties', shortcut: 'Alt+Enter', keys: [ALT, Clutter.KEY_Return]},
                {label: 'Move to Trash', shortcut: 'Del', keys: [Clutter.KEY_Delete]},
                SEP,
                {
                    label: 'Close Tab',
                    shortcut: 'Ctrl+W',
                    gtkActions: ['win.close-current-view'],
                    keys: [CTRL, Clutter.KEY_w],
                },
                makeCloseWindowItem(win, ''),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', gtkActions: ['win.undo'], keys: [CTRL, Clutter.KEY_z]},
                {
                    label: 'Redo',
                    shortcut: 'Ctrl+Shift+Z',
                    gtkActions: ['win.redo'],
                    keys: [CTRL, SHIFT, Clutter.KEY_Z],
                },
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Search', shortcut: 'Ctrl+F', gtkActions: ['win.search'], keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {
                    label: 'Show Hidden Files',
                    shortcut: 'Ctrl+H',
                    gtkActions: ['win.show-hidden-files', 'view.show-hidden-files'],
                    keys: [CTRL, Clutter.KEY_h],
                },
                {
                    label: 'Toggle Sidebar',
                    shortcut: 'F9',
                    gtkActions: ['win.show-hide-sidebar'],
                    keys: [Clutter.KEY_F9],
                },
                SEP,
                {label: 'List View', shortcut: 'Ctrl+1', keys: [CTRL, Clutter.KEY_1]},
                {label: 'Grid View', shortcut: 'Ctrl+2', keys: [CTRL, Clutter.KEY_2]},
                {label: 'Reload', shortcut: 'Ctrl+R', gtkActions: ['win.reload'], keys: [CTRL, Clutter.KEY_r]},
                SEP,
                {label: 'Zoom In', shortcut: 'Ctrl++', gtkActions: ['win.zoom-in'], keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', gtkActions: ['win.zoom-out'], keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Normal Size', shortcut: 'Ctrl+0', gtkActions: ['win.zoom-standard'], keys: [CTRL, Clutter.KEY_0]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Go', () => [
                {label: 'Back', shortcut: 'Alt+←', gtkActions: ['win.back'], keys: [ALT, Clutter.KEY_Left]},
                {label: 'Forward', shortcut: 'Alt+→', gtkActions: ['win.forward'], keys: [ALT, Clutter.KEY_Right]},
                {label: 'Parent Folder', shortcut: 'Alt+↑', gtkActions: ['win.up'], keys: [ALT, Clutter.KEY_Up]},
                {label: 'Home', shortcut: 'Alt+Home', gtkActions: ['win.go-home'], keys: [ALT, Clutter.KEY_Home]},
                SEP,
                {
                    label: 'Enter Location…',
                    shortcut: 'Ctrl+L',
                    gtkActions: ['win.enter-location'],
                    keys: [CTRL, Clutter.KEY_l],
                },
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 5. Terminal (GNOME Ptyxis, Console, GNOME Terminal, Kitty, Alacritty, WezTerm, Ghostty)
    {
        id: 'terminal',
        match: [
            'org.gnome.ptyxis',
            'ptyxis',
            'org.gnome.console',
            /(^|[.-])kgx$/,
            'gnome-terminal',
            /(^|[.-])kitty$/,
            'alacritty',
            'wezterm',
            'ghostty',
            /(^|[.-])tilix$/,
            /(^|[.-])foot$/,
            'konsole',
        ],
        buildMenus: () => [
            makeMenuDef('Shell', ({win, app, keySender}) => [
                {
                    label: 'New Tab',
                    shortcut: 'Ctrl+Shift+T',
                    gtkActions: ['win.new-tab', 'win.new-terminal'],
                    keys: [CTRL, SHIFT, Clutter.KEY_T],
                },
                makeNewWindowItem(app, win, keySender, 'Ctrl+Shift+N', [CTRL, SHIFT, Clutter.KEY_N]),
                SEP,
                {
                    label: 'Close Tab',
                    shortcut: 'Ctrl+Shift+W',
                    gtkActions: ['win.close-tab'],
                    keys: [CTRL, SHIFT, Clutter.KEY_W],
                },
                makeCloseWindowItem(win, ''),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Copy', shortcut: 'Ctrl+Shift+C', keys: [CTRL, SHIFT, Clutter.KEY_C]},
                {label: 'Paste', shortcut: 'Ctrl+Shift+V', keys: [CTRL, SHIFT, Clutter.KEY_V]},
                SEP,
                {
                    label: 'Find…',
                    shortcut: 'Ctrl+Shift+F',
                    gtkActions: ['win.search'],
                    keys: [CTRL, SHIFT, Clutter.KEY_F],
                },
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Zoom In', shortcut: 'Ctrl++', gtkActions: ['win.zoom-in'], keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', gtkActions: ['win.zoom-out'], keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Reset Zoom', shortcut: 'Ctrl+0', gtkActions: ['win.zoom-one', 'win.zoom-reset'], keys: [CTRL, Clutter.KEY_0]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 6. GNOME Text Editor / Gedit
    {
        id: 'texteditor',
        match: ['org.gnome.texteditor', 'gnome-text-editor', 'gedit'],
        buildMenus: () => [
            makeMenuDef('File', ({win, app, keySender}) => [
                {label: 'New Document', shortcut: 'Ctrl+T', gtkActions: ['win.new-draft', 'win.new-tab'], keys: [CTRL, Clutter.KEY_t]},
                makeNewWindowItem(app, win, keySender),
                {label: 'Open…', shortcut: 'Ctrl+O', gtkActions: ['win.open'], keys: [CTRL, Clutter.KEY_o]},
                SEP,
                {label: 'Save', shortcut: 'Ctrl+S', gtkActions: ['win.save', 'page.save'], keys: [CTRL, Clutter.KEY_s]},
                {label: 'Save As…', shortcut: 'Ctrl+Shift+S', gtkActions: ['win.save-as', 'page.save-as'], keys: [CTRL, SHIFT, Clutter.KEY_S]},
                {label: 'Print…', shortcut: 'Ctrl+P', gtkActions: ['win.print', 'page.print'], keys: [CTRL, Clutter.KEY_p]},
                SEP,
                {label: 'Close Tab', shortcut: 'Ctrl+W', gtkActions: ['win.close-page'], keys: [CTRL, Clutter.KEY_w]},
                makeCloseWindowItem(win, ''),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Shift+Z', keys: [CTRL, SHIFT, Clutter.KEY_Z]},
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Find…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
                {label: 'Find and Replace…', shortcut: 'Ctrl+H', keys: [CTRL, Clutter.KEY_h]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Toggle Sidebar', shortcut: 'F9', keys: [Clutter.KEY_F9]},
                SEP,
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Actual Size', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 7. GNOME Papers / Evince (PDF & Document Viewer)
    {
        id: 'papers',
        match: ['org.gnome.papers', 'papers', 'evince'],
        buildMenus: () => [
            makeMenuDef('File', ({win}) => [
                {label: 'Open…', shortcut: 'Ctrl+O', gtkActions: ['win.open'], keys: [CTRL, Clutter.KEY_o]},
                {label: 'Save a Copy…', shortcut: 'Ctrl+S', gtkActions: ['win.save-as'], keys: [CTRL, Clutter.KEY_s]},
                {label: 'Print…', shortcut: 'Ctrl+P', gtkActions: ['win.print'], keys: [CTRL, Clutter.KEY_p]},
                SEP,
                {label: 'Properties', shortcut: 'Alt+Enter', gtkActions: ['win.show-properties'], keys: [ALT, Clutter.KEY_Return]},
                SEP,
                makeCloseWindowItem(win),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Find…', shortcut: 'Ctrl+F', gtkActions: ['win.find'], keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Toggle Sidebar', shortcut: 'F9', gtkActions: ['win.show-side-pane'], keys: [Clutter.KEY_F9]},
                SEP,
                {label: 'Zoom In', shortcut: 'Ctrl++', gtkActions: ['win.zoom-in'], keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', gtkActions: ['win.zoom-out'], keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Actual Size', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                {label: 'Presentation Mode', shortcut: 'F5', gtkActions: ['win.presentation'], keys: [Clutter.KEY_F5]},
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Go', () => [
                {label: 'Previous Page', shortcut: 'PgUp', keys: [Clutter.KEY_Page_Up]},
                {label: 'Next Page', shortcut: 'PgDn', keys: [Clutter.KEY_Page_Down]},
                SEP,
                {label: 'First Page', shortcut: 'Ctrl+Home', keys: [CTRL, Clutter.KEY_Home]},
                {label: 'Last Page', shortcut: 'Ctrl+End', keys: [CTRL, Clutter.KEY_End]},
                {label: 'Select Page', shortcut: 'Ctrl+L', keys: [CTRL, Clutter.KEY_l]},
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 8. GNOME Loupe / Eye of GNOME (Image Viewer)
    {
        id: 'loupe',
        match: ['org.gnome.loupe', /(^|[.-])loupe$/, /(^|[.-])eog$/],
        buildMenus: () => [
            makeMenuDef('File', ({win}) => [
                {label: 'Open…', shortcut: 'Ctrl+O', gtkActions: ['win.open'], keys: [CTRL, Clutter.KEY_o]},
                {label: 'Print…', shortcut: 'Ctrl+P', gtkActions: ['win.print'], keys: [CTRL, Clutter.KEY_p]},
                SEP,
                {label: 'Image Properties', shortcut: 'Alt+Enter', gtkActions: ['win.toggle-properties'], keys: [ALT, Clutter.KEY_Return]},
                {label: 'Move to Trash', shortcut: 'Del', keys: [Clutter.KEY_Delete]},
                SEP,
                makeCloseWindowItem(win),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Copy Image', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                SEP,
                {label: 'Rotate Left', shortcut: 'Ctrl+Shift+R', gtkActions: ['win.rotate-ccw'], keys: [CTRL, SHIFT, Clutter.KEY_R]},
                {label: 'Rotate Right', shortcut: 'Ctrl+R', gtkActions: ['win.rotate-cw'], keys: [CTRL, Clutter.KEY_r]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Best Fit', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Go', () => [
                {label: 'Previous Image', shortcut: '←', keys: [Clutter.KEY_Left]},
                {label: 'Next Image', shortcut: '→', keys: [Clutter.KEY_Right]},
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 9. Video Players (VLC, GNOME Showtime, Totem, MPV)
    {
        id: 'video',
        match: [/(^|[.-])vlc$/, 'org.gnome.showtime', 'showtime', /(^|[.-])totem$/, /(^|[.-])mpv$/, 'celluloid'],
        buildMenus: () => [
            makeMenuDef('Media', ({win}) => [
                {label: 'Open File…', shortcut: 'Ctrl+O', gtkActions: ['win.open'], keys: [CTRL, Clutter.KEY_o]},
                SEP,
                makeCloseWindowItem(win),
            ]),
            makeMenuDef('Playback', () => [
                {label: 'Play / Pause', shortcut: 'Space', keys: [Clutter.KEY_space]},
                SEP,
                {label: 'Toggle Mute', shortcut: 'M', keys: [Clutter.KEY_m]},
                {label: 'Seek Backward', shortcut: '←', keys: [Clutter.KEY_Left]},
                {label: 'Seek Forward', shortcut: '→', keys: [Clutter.KEY_Right]},
            ]),
            makeMenuDef('View', ({win}) => [
                makeFullscreenItem(win, 'F'),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 10. Office Suites (LibreOffice / ONLYOFFICE saat tanpa DBusMenu)
    {
        id: 'office',
        match: ['libreoffice', 'soffice', 'onlyoffice'],
        buildMenus: () => [
            makeMenuDef('File', ({win, app, keySender}) => [
                makeNewWindowItem(app, win, keySender),
                {label: 'Open…', shortcut: 'Ctrl+O', keys: [CTRL, Clutter.KEY_o]},
                SEP,
                {label: 'Save', shortcut: 'Ctrl+S', keys: [CTRL, Clutter.KEY_s]},
                {label: 'Save As…', shortcut: 'Ctrl+Shift+S', keys: [CTRL, SHIFT, Clutter.KEY_S]},
                {label: 'Print…', shortcut: 'Ctrl+P', keys: [CTRL, Clutter.KEY_p]},
                SEP,
                makeCloseWindowItem(win),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Y', keys: [CTRL, Clutter.KEY_y]},
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Find…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
                {label: 'Find & Replace…', shortcut: 'Ctrl+H', keys: [CTRL, Clutter.KEY_h]},
            ]),
            makeMenuDef('Format', () => [
                {label: 'Bold', shortcut: 'Ctrl+B', keys: [CTRL, Clutter.KEY_b]},
                {label: 'Italic', shortcut: 'Ctrl+I', keys: [CTRL, Clutter.KEY_i]},
                {label: 'Underline', shortcut: 'Ctrl+U', keys: [CTRL, Clutter.KEY_u]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 11. GNOME Settings
    {
        id: 'settings',
        match: ['org.gnome.settings', 'gnome-control-center'],
        buildMenus: () => [
            makeMenuDef('Edit', () => [
                {label: 'Search Settings…', shortcut: 'Ctrl+F', gtkActions: ['win.search'], keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Back', shortcut: 'Alt+←', keys: [ALT, Clutter.KEY_Left]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 12. GNOME Calculator
    {
        id: 'calculator',
        match: ['org.gnome.calculator', 'gnome-calculator'],
        buildMenus: () => [
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Shift+Z', keys: [CTRL, SHIFT, Clutter.KEY_Z]},
                SEP,
                {label: 'Copy Result', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                SEP,
                {label: 'Clear', shortcut: 'Esc', keys: [Clutter.KEY_Escape]},
            ]),
            makeMenuDef('Mode', () => [
                {label: 'Basic Mode', shortcut: 'Ctrl+Alt+B', keys: [CTRL, ALT, Clutter.KEY_b]},
                {label: 'Advanced Mode', shortcut: 'Ctrl+Alt+A', keys: [CTRL, ALT, Clutter.KEY_a]},
                {label: 'Financial Mode', shortcut: 'Ctrl+Alt+F', keys: [CTRL, ALT, Clutter.KEY_f]},
                {label: 'Programming Mode', shortcut: 'Ctrl+Alt+P', keys: [CTRL, ALT, Clutter.KEY_p]},
                {label: 'Keyboard Mode', shortcut: 'Ctrl+Alt+K', keys: [CTRL, ALT, Clutter.KEY_k]},
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 13. GNOME Calendar
    {
        id: 'calendar',
        match: ['org.gnome.calendar', 'gnome-calendar'],
        buildMenus: () => [
            makeMenuDef('File', ({win}) => [
                {label: 'New Event…', shortcut: 'Ctrl+N', gtkActions: ['win.new-event'], keys: [CTRL, Clutter.KEY_n]},
                SEP,
                makeCloseWindowItem(win),
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Go to Today', shortcut: 'Ctrl+T', gtkActions: ['win.today'], keys: [CTRL, Clutter.KEY_t]},
                {label: 'Previous Period', shortcut: 'Alt+←', keys: [ALT, Clutter.KEY_Left]},
                {label: 'Next Period', shortcut: 'Alt+→', keys: [ALT, Clutter.KEY_Right]},
                SEP,
                {label: 'Search Events…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 14. GNOME Software / Extension Manager
    {
        id: 'software',
        match: ['org.gnome.software', 'com.mattjakeman.extensionmanager', 'extension-manager'],
        buildMenus: () => [
            makeMenuDef('Edit', () => [
                {label: 'Search…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Reload', shortcut: 'Ctrl+R', keys: [CTRL, Clutter.KEY_r]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },

    // 15. Chat / Messaging Apps (WhatsApp, Telegram, Discord, Slack)
    {
        id: 'chat',
        match: ['whatsapp', 'telegram', 'discord', 'slack', 'element', 'signal'],
        buildMenus: () => [
            makeMenuDef('File', ({win}) => [
                makeCloseWindowItem(win),
            ]),
            makeMenuDef('Edit', () => [
                {label: 'Undo', shortcut: 'Ctrl+Z', keys: [CTRL, Clutter.KEY_z]},
                {label: 'Redo', shortcut: 'Ctrl+Shift+Z', keys: [CTRL, SHIFT, Clutter.KEY_Z]},
                SEP,
                {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
                {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
                {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
                {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
                SEP,
                {label: 'Search Chats…', shortcut: 'Ctrl+F', keys: [CTRL, Clutter.KEY_f]},
            ]),
            makeMenuDef('View', ({win}) => [
                {label: 'Zoom In', shortcut: 'Ctrl++', keys: [CTRL, Clutter.KEY_plus]},
                {label: 'Zoom Out', shortcut: 'Ctrl+-', keys: [CTRL, Clutter.KEY_minus]},
                {label: 'Actual Size', shortcut: 'Ctrl+0', keys: [CTRL, Clutter.KEY_0]},
                SEP,
                makeFullscreenItem(win),
            ]),
            makeMenuDef('Window', buildWindowMenuItems),
        ],
    },
];

const GENERIC_PROFILE = {
    id: 'generic',
    buildMenus: () => [
        makeMenuDef('File', ({win, app, keySender}) => [
            makeNewWindowItem(app, win, keySender),
            {label: 'New Tab', shortcut: 'Ctrl+T', gtkActions: ['win.new-tab'], keys: [CTRL, Clutter.KEY_t]},
            {label: 'Open…', shortcut: 'Ctrl+O', gtkActions: ['win.open', 'app.open'], keys: [CTRL, Clutter.KEY_o]},
            SEP,
            {label: 'Save', shortcut: 'Ctrl+S', gtkActions: ['win.save'], keys: [CTRL, Clutter.KEY_s]},
            {label: 'Save As…', shortcut: 'Ctrl+Shift+S', gtkActions: ['win.save-as'], keys: [CTRL, SHIFT, Clutter.KEY_S]},
            SEP,
            {label: 'Print…', shortcut: 'Ctrl+P', gtkActions: ['win.print'], keys: [CTRL, Clutter.KEY_p]},
            SEP,
            makeCloseWindowItem(win),
        ]),
        makeMenuDef('Edit', () => [
            {label: 'Undo', shortcut: 'Ctrl+Z', gtkActions: ['win.undo'], keys: [CTRL, Clutter.KEY_z]},
            {label: 'Redo', shortcut: 'Ctrl+Shift+Z', gtkActions: ['win.redo'], keys: [CTRL, SHIFT, Clutter.KEY_Z]},
            SEP,
            {label: 'Cut', shortcut: 'Ctrl+X', keys: [CTRL, Clutter.KEY_x]},
            {label: 'Copy', shortcut: 'Ctrl+C', keys: [CTRL, Clutter.KEY_c]},
            {label: 'Paste', shortcut: 'Ctrl+V', keys: [CTRL, Clutter.KEY_v]},
            {label: 'Select All', shortcut: 'Ctrl+A', keys: [CTRL, Clutter.KEY_a]},
            SEP,
            {label: 'Find…', shortcut: 'Ctrl+F', gtkActions: ['win.find', 'win.search'], keys: [CTRL, Clutter.KEY_f]},
        ]),
        makeMenuDef('View', ({win}) => [
            {label: 'Zoom In', shortcut: 'Ctrl++', gtkActions: ['win.zoom-in'], keys: [CTRL, Clutter.KEY_plus]},
            {label: 'Zoom Out', shortcut: 'Ctrl+-', gtkActions: ['win.zoom-out'], keys: [CTRL, Clutter.KEY_minus]},
            {label: 'Actual Size', shortcut: 'Ctrl+0', gtkActions: ['win.zoom-reset', 'win.zoom-standard'], keys: [CTRL, Clutter.KEY_0]},
            SEP,
            makeFullscreenItem(win),
        ]),
        makeMenuDef('Window', buildWindowMenuItems),
    ],
};

/**
 * Deteksi profil menu adaptif terbaik untuk aplikasi yang sedang fokus.
 *
 * @param {import('gi://Meta').default.Window|null} win
 * @param {import('gi://Shell').default.App|null} app
 * @returns {{id: string, menus: Array<{label: string, populate: Function}>}}
 */
export function resolveAdaptiveAppMenus(win, app) {
    const ids = collectAppIdentifiers(win, app);

    for (const profile of APP_PROFILES) {
        if (matchesAny(ids, profile.match)) {
            return {
                id: profile.id,
                menus: profile.buildMenus(),
            };
        }
    }

    return {
        id: GENERIC_PROFILE.id,
        menus: GENERIC_PROFILE.buildMenus(),
    };
}
