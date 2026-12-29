import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

function launchDetached(argv) {
    try {
        const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        void proc;
        return true;
    } catch {
        return false;
    }
}

function launchFirstAvailable(candidates) {
    for (const argv of candidates) {
        if (GLib.find_program_in_path(argv[0]) && launchDetached(argv))
            return true;
    }
    return false;
}

function readSystemSummary() {
    let osName = 'Linux';
    try {
        const [ok, bytes] = GLib.file_get_contents('/etc/os-release');
        if (ok && bytes) {
            const text = new TextDecoder().decode(bytes);
            const match = text.match(/^PRETTY_NAME=(?:"([^"]+)"|([^\n]+))/m);
            if (match)
                osName = (match[1] || match[2] || osName).trim();
        }
    } catch {
        // Abaikan
    }

    let memGb = '';
    try {
        const [ok, bytes] = GLib.file_get_contents('/proc/meminfo');
        if (ok && bytes) {
            const text = new TextDecoder().decode(bytes);
            const match = text.match(/^MemTotal:\s+(\d+)\s+kB/m);
            if (match) {
                const gb = Math.round(Number.parseInt(match[1], 10) / (1024 * 1024));
                memGb = `${gb} GB RAM`;
            }
        }
    } catch {
        // Abaikan
    }

    let cpuModel = '';
    try {
        const [ok, bytes] = GLib.file_get_contents('/proc/cpuinfo');
        if (ok && bytes) {
            const text = new TextDecoder().decode(bytes);
            const match = text.match(/^model name\s*:\s*(.+)$/m);
            if (match) {
                cpuModel = match[1]
                    .replace(/\(R\)|\(TM\)|CPU|Processor|@\s*[\d.]+\s*GHz/gi, '')
                    .replace(/\s+/g, ' ')
                    .trim();
                if (cpuModel.length > 34)
                    cpuModel = `${cpuModel.slice(0, 33)}…`;
            }
        }
    } catch {
        // Abaikan
    }

    const subtitleParts = [cpuModel, memGb].filter(Boolean);
    return {
        title: osName,
        subtitle: subtitleParts.join(' • ') || 'GNOME Shell 51',
    };
}

/**
 * Mengatur tata letak top panel ala macOS Tahoe / Golden Gate:
 * - Menyembunyikan tombol Activities
 * - Menambahkan System Logo Menu di paling kiri
 * - Memindahkan jam ke kanan (menggantikan Frippery Move Clock) + format tanggal/jam macOS
 * - Menambahkan ikon Control Center ala macOS pada tombol Quick Settings
 */
export class PanelLayoutManager {
    constructor(settings, extension) {
        this._settings = settings;
        this._extension = extension;
        this._systemButton = null;
        this._ccIcon = null;
        this._clockSignalId = 0;
        this._clockTimerId = 0;
        this._clockTextSignalId = 0;
        this._updatingClock = false;
        this._originalActivitiesVisible = true;
        this._activitiesHiddenByUs = false;
        this._clockMovedByUs = false;
        this._notifLayoutModified = false;
        this._origCalendarColXExpand = null;
        this._originalBannerAlignment = null;
        this._bannerAlignmentModified = false;
        this._panelAlive = false;
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;
        this._panelAlive = Boolean(Main.panel);
        if (Main.panel) {
            Main.panel.connectObject(
                'destroy', () => {
                    this._panelAlive = false;
                },
                this
            );
        }
        this._applyActivities();
        this._applySystemLogo();
        this._applyClockPosition();
        this._applyClockFormat();
        this._applyNotificationPosition();
        this._applyNotificationBannerPosition();
        this._applyControlCenterIcon();
    }

    onSettingsChanged(key) {
        if (this._destroyed)
            return;

        switch (key) {
        case 'hide-activities-button':
            this._applyActivities();
            break;
        case 'enable-system-logo':
        case 'system-logo-style':
        case 'system-logo-custom-path':
            this._applySystemLogo();
            break;
        case 'clock-position':
            this._applyClockPosition();
            break;
        case 'clock-format-macos':
        case 'clock-use-24h':
        case 'clock-show-seconds':
        case 'clock-custom-format':
            this._applyClockFormat();
            break;
        case 'notification-position':
            this._applyNotificationPosition();
            break;
        case 'notification-banner-position':
            this._applyNotificationBannerPosition();
            break;
        case 'enable-control-center-icon':
            this._applyControlCenterIcon();
            break;
        default:
            break;
        }
    }

    _applyActivities() {
        const activities = Main.panel?.statusArea?.activities;
        const container = activities?.container ?? activities;
        if (!container)
            return;

        const hide = this._settings.get_boolean('hide-activities-button');
        if (hide) {
            if (!this._activitiesHiddenByUs)
                this._originalActivitiesVisible = container.visible;
            container.hide();
            this._activitiesHiddenByUs = true;
        } else if (this._activitiesHiddenByUs) {
            if (this._originalActivitiesVisible)
                container.show();
            this._activitiesHiddenByUs = false;
        }
    }

    _resolveLogoGIcon() {
        const style = this._settings.get_string('system-logo-style');

        if (style === 'custom') {
            const customPath = this._settings.get_string('system-logo-custom-path').trim();
            if (customPath && GLib.file_test(customPath, GLib.FileTest.EXISTS))
                return Gio.icon_new_for_string(customPath);
        }

        if (style === 'distro')
            return Gio.ThemedIcon.new_from_names([
                'distributor-logo-symbolic',
                'fedora-logo-icon',
                'start-here-symbolic',
            ]);

        if (style === 'gnome')
            return Gio.ThemedIcon.new_from_names([
                'start-here-symbolic',
                'view-app-grid-symbolic',
            ]);

        const assetPath = GLib.build_filenamev([
            this._extension.path,
            'assets',
            'arwi-logo-symbolic.svg',
        ]);
        if (GLib.file_test(assetPath, GLib.FileTest.EXISTS))
            return Gio.icon_new_for_string(assetPath);

        return Gio.ThemedIcon.new('start-here-symbolic');
    }

    _destroySystemLogo() {
        if (!this._systemButton)
            return;

        try {
            if (this._systemButton.menu)
                Main.panel.menuManager.removeMenu(this._systemButton.menu);
            this._systemButton.destroy();
        } catch {
            // Abaikan
        }
        this._systemButton = null;
    }

    _applySystemLogo() {
        this._destroySystemLogo();

        if (!this._settings.get_boolean('enable-system-logo'))
            return;

        const btn = new PanelMenu.Button(0.0, 'Arwi System Menu', false);
        btn.add_style_class_name('arwi-system-logo-button');

        const icon = new St.Icon({
            gicon: this._resolveLogoGIcon(),
            style_class: 'system-status-icon arwi-system-logo-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        btn.add_child(icon);

        this._populateSystemMenu(btn.menu);

        Main.panel.menuManager.addMenu(btn.menu);
        Main.panel._leftBox.insert_child_at_index(btn.container, 0);
        this._systemButton = btn;
    }

    _populateSystemMenu(menu) {
        const summary = readSystemSummary();
        const headerItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const headerBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        headerBox.add_child(new St.Label({
            text: summary.title,
            style_class: 'arwi-system-header-title',
        }));
        headerBox.add_child(new St.Label({
            text: summary.subtitle,
            style_class: 'arwi-system-header-subtitle',
        }));
        headerItem.add_child(headerBox);
        menu.addMenuItem(headerItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const addAction = (label, callback) => {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => {
                try {
                    callback();
                } catch (e) {
                    console.warn(`[Arwi Panel] Gagal menjalankan aksi '${label}':`, e.message);
                }
            });
            menu.addMenuItem(item);
        };

        addAction('About This System…', () => {
            launchFirstAvailable([
                ['gnome-control-center', 'system'],
                ['gnome-control-center', 'info-overview'],
                ['gnome-control-center'],
            ]);
        });

        addAction('System Settings…', () => {
            launchFirstAvailable([['gnome-control-center']]);
        });

        addAction('App Store / Software…', () => {
            launchFirstAvailable([
                ['gnome-software'],
                ['pamac-manager'],
                ['discover'],
            ]);
        });

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        addAction('Arwi Panel Preferences…', () => {
            this._extension.openPreferences();
        });

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        addAction('Force Quit / System Monitor…', () => {
            launchFirstAvailable([
                ['gnome-system-monitor'],
                ['missioncenter'],
                ['resources'],
            ]);
        });

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const sysActions = SystemActions.getDefault();
        addAction('Sleep', () => sysActions.activateSuspend());
        addAction('Restart…', () => sysActions.activateRestart());
        addAction('Shut Down…', () => sysActions.activatePowerOff());

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        addAction('Lock Screen', () => sysActions.activateLockScreen());
        addAction('Log Out…', () => sysActions.activateLogout());
    }

    _moveDateMenuTo(box, index = -1) {
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const container = dateMenu?.container;
        if (!container || !box)
            return;

        const currentParent = container.get_parent();
        if (currentParent === box) {
            if (index === -1)
                box.set_child_at_index(container, box.get_n_children() - 1);
            else
                box.set_child_at_index(container, Math.min(index, box.get_n_children() - 1));
            return;
        }

        if (currentParent)
            currentParent.remove_child(container);

        if (index === -1)
            box.add_child(container);
        else
            box.insert_child_at_index(container, Math.min(index, box.get_n_children()));
    }

    _applyClockPosition() {
        const position = this._settings.get_string('clock-position');
        if (position === 'right') {
            this._moveDateMenuTo(Main.panel._rightBox, -1);
            this._clockMovedByUs = true;
        } else if (position === 'left') {
            const idx = this._systemButton ? 1 : 0;
            this._moveDateMenuTo(Main.panel._leftBox, idx);
            this._clockMovedByUs = true;
        } else {
            this._moveDateMenuTo(Main.panel._centerBox, 0);
            this._clockMovedByUs = false;
        }
    }

    _stopClockFormatListeners() {
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        if (this._clockSignalId && dateMenu?._clock) {
            try {
                dateMenu._clock.disconnect(this._clockSignalId);
            } catch {
                // Abaikan
            }
            this._clockSignalId = 0;
        }
        if (this._clockTextSignalId && dateMenu?._clockDisplay) {
            try {
                dateMenu._clockDisplay.disconnect(this._clockTextSignalId);
            } catch {
                // Abaikan
            }
            this._clockTextSignalId = 0;
        }
        if (this._clockTimerId) {
            GLib.Source.remove(this._clockTimerId);
            this._clockTimerId = 0;
        }
    }

    _formatCurrentClockText() {
        const custom = this._settings.get_string('clock-custom-format').trim();
        const use24h = this._settings.get_boolean('clock-use-24h');
        const showSeconds = this._settings.get_boolean('clock-show-seconds');

        let fmt = custom;
        if (!fmt) {
            if (use24h)
                fmt = showSeconds ? '%a %b %-d  %H:%M:%S' : '%a %b %-d  %H:%M';
            else
                fmt = showSeconds ? '%a %b %-d  %-I:%M:%S %p' : '%a %b %-d  %-I:%M %p';
        }

        try {
            const now = GLib.DateTime.new_now_local();
            const formatted = now?.format(fmt);
            if (formatted && formatted.length > 0)
                return formatted;
        } catch {
            // Abaikan format tidak valid
        }

        return null;
    }

    _syncClockDisplayText() {
        if (this._destroyed || this._updatingClock)
            return;

        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const label = dateMenu?._clockDisplay;
        if (!label)
            return;

        const text = this._formatCurrentClockText();
        if (!text || label.get_text() === text)
            return;

        this._updatingClock = true;
        try {
            label.set_text(text);
        } finally {
            this._updatingClock = false;
        }
    }

    _applyClockFormat() {
        this._stopClockFormatListeners();

        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const label = dateMenu?._clockDisplay;
        if (!label)
            return;

        if (!this._settings.get_boolean('clock-format-macos')) {
            // Kembalikan teks jam asli dari GNOME WallClock
            try {
                if (dateMenu._clock?.clock)
                    label.set_text(dateMenu._clock.clock);
            } catch {
                // Abaikan
            }
            return;
        }

        this._syncClockDisplayText();

        if (dateMenu._clock) {
            this._clockSignalId = dateMenu._clock.connect('notify::clock', () => {
                this._syncClockDisplayText();
            });
        }

        // Tangkap bila GNOME Shell menimpa label teks jam saat update internal
        this._clockTextSignalId = label.connect('notify::text', () => {
            if (!this._updatingClock)
                this._syncClockDisplayText();
        });

        const showSeconds = this._settings.get_boolean('clock-show-seconds');
        const intervalSec = showSeconds ? 1 : 15;
        this._clockTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, intervalSec, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this._syncClockDisplayText();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _getDateMenuLayoutActors() {
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const messageList = dateMenu?._messageList;
        const calendarArea = messageList?.get_parent?.();
        if (!dateMenu || !messageList || !calendarArea)
            return null;

        const calendarColumn = calendarArea
            .get_children()
            .find(child => child !== messageList);
        if (!calendarColumn)
            return null;

        return {dateMenu, messageList, calendarArea, calendarColumn};
    }

    _clearNotificationLayoutClasses(dateMenu, calendarArea) {
        for (const cls of ['arwi-notif-below', 'arwi-notif-above', 'arwi-notif-right', 'arwi-notif-left'])
            calendarArea.remove_style_class_name(cls);
        dateMenu.menu?.box?.remove_style_class_name('arwi-datemenu-vertical');
    }

    _applyNotificationPosition() {
        const actors = this._getDateMenuLayoutActors();
        if (!actors)
            return;

        const {dateMenu, messageList, calendarArea, calendarColumn} = actors;
        const position = this._settings.get_string('notification-position');

        if (this._origCalendarColXExpand === null)
            this._origCalendarColXExpand = calendarColumn.x_expand;

        this._clearNotificationLayoutClasses(dateMenu, calendarArea);

        if (position === 'below') {
            calendarArea.orientation = Clutter.Orientation.VERTICAL;
            calendarColumn.x_expand = true;
            calendarArea.set_child_at_index(calendarColumn, 0);
            calendarArea.set_child_at_index(messageList, 1);
            calendarArea.add_style_class_name('arwi-notif-below');
            dateMenu.menu?.box?.add_style_class_name('arwi-datemenu-vertical');
            this._notifLayoutModified = true;
        } else if (position === 'above') {
            calendarArea.orientation = Clutter.Orientation.VERTICAL;
            calendarColumn.x_expand = true;
            calendarArea.set_child_at_index(messageList, 0);
            calendarArea.set_child_at_index(calendarColumn, 1);
            calendarArea.add_style_class_name('arwi-notif-above');
            dateMenu.menu?.box?.add_style_class_name('arwi-datemenu-vertical');
            this._notifLayoutModified = true;
        } else if (position === 'right') {
            calendarArea.orientation = Clutter.Orientation.HORIZONTAL;
            calendarColumn.x_expand = this._origCalendarColXExpand;
            calendarArea.set_child_at_index(calendarColumn, 0);
            calendarArea.set_child_at_index(messageList, 1);
            calendarArea.add_style_class_name('arwi-notif-right');
            this._notifLayoutModified = true;
        } else {
            // 'left' = bawaan GNOME Shell (notifikasi di kiri, kalender di kanan)
            calendarArea.orientation = Clutter.Orientation.HORIZONTAL;
            calendarColumn.x_expand = this._origCalendarColXExpand;
            calendarArea.set_child_at_index(messageList, 0);
            calendarArea.set_child_at_index(calendarColumn, 1);
            calendarArea.add_style_class_name('arwi-notif-left');
            this._notifLayoutModified = false;
        }

        calendarArea.queue_relayout();
    }

    _restoreNotificationPosition() {
        const actors = this._getDateMenuLayoutActors();
        if (!actors)
            return;

        const {dateMenu, messageList, calendarArea, calendarColumn} = actors;
        this._clearNotificationLayoutClasses(dateMenu, calendarArea);

        if (this._notifLayoutModified) {
            calendarArea.orientation = Clutter.Orientation.HORIZONTAL;
            if (this._origCalendarColXExpand !== null)
                calendarColumn.x_expand = this._origCalendarColXExpand;
            calendarArea.set_child_at_index(messageList, 0);
            calendarArea.set_child_at_index(calendarColumn, 1);
            calendarArea.queue_relayout();
            this._notifLayoutModified = false;
        }
        this._origCalendarColXExpand = null;
    }

    _applyNotificationBannerPosition() {
        const messageTray = Main.messageTray;
        if (!messageTray)
            return;

        if (this._originalBannerAlignment === null)
            this._originalBannerAlignment = messageTray.bannerAlignment;

        const position = this._settings.get_string('notification-banner-position');
        let align = Clutter.ActorAlign.END;
        if (position === 'left')
            align = Clutter.ActorAlign.START;
        else if (position === 'center')
            align = Clutter.ActorAlign.CENTER;

        messageTray.bannerAlignment = align;
        this._bannerAlignmentModified = true;
    }

    _restoreNotificationBannerPosition() {
        const messageTray = Main.messageTray;
        if (this._bannerAlignmentModified && messageTray && this._originalBannerAlignment !== null) {
            messageTray.bannerAlignment = this._originalBannerAlignment;
            this._bannerAlignmentModified = false;
        }
        this._originalBannerAlignment = null;
    }

    _removeControlCenterIcon() {
        if (!this._ccIcon)
            return;

        try {
            this._ccIcon.destroy();
        } catch {
            // Abaikan
        }
        this._ccIcon = null;
    }

    _applyControlCenterIcon() {
        this._removeControlCenterIcon();

        if (!this._settings.get_boolean('enable-control-center-icon'))
            return;

        const qs = Main.panel?.statusArea?.quickSettings;
        const indicators = qs?._indicators;
        if (!indicators)
            return;

        const assetPath = GLib.build_filenamev([
            this._extension.path,
            'assets',
            'control-center-symbolic.svg',
        ]);
        const gicon = GLib.file_test(assetPath, GLib.FileTest.EXISTS)
            ? Gio.icon_new_for_string(assetPath)
            : Gio.ThemedIcon.new('emblem-system-symbolic');

        this._ccIcon = new St.Icon({
            gicon,
            style_class: 'system-status-icon arwi-cc-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });

        indicators.add_child(this._ccIcon);
    }

    /**
     * Pindahkan jam ke paling kanan setelah widget baru ditambahkan ke _rightBox,
     * agar jam selalu berada di posisi paling kanan seperti macOS.
     */
    ensureClockAtEnd() {
        if (this._destroyed)
            return;
        if (this._settings.get_string('clock-position') === 'right')
            this._moveDateMenuTo(Main.panel._rightBox, -1);
    }

    disable() {
        this._destroyed = true;

        this._stopClockFormatListeners();

        if (!this._panelAlive || !Main.panel) {
            this._ccIcon = null;
            this._systemButton = null;
            this._clockMovedByUs = false;
            this._activitiesHiddenByUs = false;
            return;
        }

        try {
            Main.panel.disconnectObject(this);
        } catch {
            // Abaikan
        }

        try {
            const dateMenu = Main.panel?.statusArea?.dateMenu;
            if (dateMenu?._clockDisplay && dateMenu?._clock?.clock)
                dateMenu._clockDisplay.set_text(dateMenu._clock.clock);
        } catch {
            // Abaikan
        }

        try {
            this._restoreNotificationPosition();
        } catch {
            // Abaikan
        }

        try {
            this._restoreNotificationBannerPosition();
        } catch {
            // Abaikan
        }

        if (this._clockMovedByUs) {
            try {
                this._moveDateMenuTo(Main.panel._centerBox, 0);
            } catch {
                // Abaikan
            }
            this._clockMovedByUs = false;
        }

        this._removeControlCenterIcon();
        this._destroySystemLogo();

        if (this._activitiesHiddenByUs) {
            try {
                const activities = Main.panel?.statusArea?.activities;
                const container = activities?.container ?? activities;
                if (container && this._originalActivitiesVisible)
                    container.show();
            } catch {
                // Abaikan
            }
            this._activitiesHiddenByUs = false;
        }
        this._panelAlive = false;
    }
}
