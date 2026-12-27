import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * Menampilkan wallpaper sistem aktif dengan efek blur lembut pada latar
 * GNOME Overview (tombol Super) & Menu Aplikasi (App Grid), mengikuti
 * perubahan wallpaper dan konfigurasi multi-monitor secara otomatis.
 */
export class OverviewWallpaper {
    constructor(settings) {
        this._settings = settings;
        this._backgroundGroup = null;
        this._bgManagers = [];
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;

        if (!Main.layoutManager?.overviewGroup)
            return;

        this._backgroundGroup = new Clutter.Actor({
            name: 'arwiOverviewBackgroundGroup',
            reactive: false,
        });
        Main.layoutManager.overviewGroup.insert_child_at_index(this._backgroundGroup, 0);

        Main.layoutManager.connectObject(
            'monitors-changed', () => this._updateBackgrounds(),
            this
        );

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        themeContext.connectObject(
            'notify::scale-factor', () => this._updateEffects(),
            this
        );

        this._updateBackgrounds();
    }

    onSettingsChanged() {
        if (!this._destroyed)
            this._updateEffects();
    }

    _destroyBgManagers() {
        for (const bgManager of this._bgManagers) {
            try {
                bgManager.destroy();
            } catch {
                // Abaikan
            }
        }
        this._bgManagers = [];

        if (this._backgroundGroup) {
            try {
                this._backgroundGroup.destroy_all_children();
            } catch {
                // Abaikan
            }
        }
    }

    _createBackground(monitorIndex) {
        const monitor = Main.layoutManager.monitors[monitorIndex];
        if (!monitor || !this._backgroundGroup)
            return;

        const widget = new St.Widget({
            style_class: 'arwi-overview-background',
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            clip_to_allocation: true,
            effect: new Shell.BlurEffect({
                name: 'blur',
                mode: Shell.BlurMode.ACTOR,
            }),
        });

        const bgManager = new Background.BackgroundManager({
            container: widget,
            monitorIndex,
            controlPosition: false,
        });

        this._bgManagers.push(bgManager);
        this._backgroundGroup.add_child(widget);
    }

    _updateBackgrounds() {
        if (this._destroyed || !this._backgroundGroup)
            return;

        this._destroyBgManagers();

        const monitorCount = Main.layoutManager.monitors.length;
        for (let i = 0; i < monitorCount; i++)
            this._createBackground(i);

        this._updateEffects();
    }

    _updateEffects() {
        if (this._destroyed || !this._backgroundGroup)
            return;

        const radius = clamp(this._settings.get_int('overview-blur-radius'), 0, 90);
        const brightness = clamp(this._settings.get_int('overview-blur-brightness'), 30, 100) / 100;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor ?? 1;

        for (const widget of this._backgroundGroup.get_children()) {
            const effect = widget.get_effect('blur');
            if (!effect)
                continue;

            const needEffect = radius > 0 || brightness < 0.999;
            effect.enabled = needEffect;
            if (needEffect) {
                effect.set({
                    brightness,
                    radius: radius * scaleFactor,
                });
            }
        }
    }

    disable() {
        this._destroyed = true;

        try {
            Main.layoutManager?.disconnectObject(this);
        } catch {
            // Abaikan
        }

        try {
            St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        } catch {
            // Abaikan
        }

        this._destroyBgManagers();

        if (this._backgroundGroup) {
            try {
                this._backgroundGroup.destroy();
            } catch {
                // Abaikan
            }
            this._backgroundGroup = null;
        }
    }
}
