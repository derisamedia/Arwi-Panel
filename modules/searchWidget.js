import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

/**
 * Tombol Spotlight Search ala macOS Tahoe / Golden Gate di kanan top bar.
 * Klik untuk membuka GNOME Overview dan langsung memfokuskan kotak pencarian.
 */
export class SearchWidget {
    constructor(settings, onPanelUpdated) {
        this._settings = settings;
        this._onPanelUpdated = onPanelUpdated;
        this._button = null;
        this._focusTimeoutId = 0;
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;

        this._button = new PanelMenu.Button(0.5, 'Spotlight Search', true);
        this._button.add_style_class_name('arwi-search-button');

        const icon = new St.Icon({
            icon_name: 'system-search-symbolic',
            style_class: 'system-status-icon arwi-search-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._button.add_child(icon);

        this._button.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            this._triggerSearch();
            return Clutter.EVENT_STOP;
        });

        this._button.connect('touch-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_END) {
                this._triggerSearch();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        Main.panel.addToStatusArea('arwi-search-widget', this._button, 1, 'right');
        this._onPanelUpdated?.();
    }

    _triggerSearch() {
        if (Main.overview.visible) {
            Main.overview.hide();
            return;
        }

        Main.overview.show();

        if (this._focusTimeoutId) {
            GLib.Source.remove(this._focusTimeoutId);
            this._focusTimeoutId = 0;
        }

        this._focusTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._focusTimeoutId = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            try {
                Main.overview.searchEntry?.grab_key_focus();
            } catch {
                // Abaikan jika struktur searchEntry berbeda
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this._destroyed = true;

        if (this._focusTimeoutId) {
            GLib.Source.remove(this._focusTimeoutId);
            this._focusTimeoutId = 0;
        }

        if (this._button) {
            this._button.destroy();
            this._button = null;
        }
    }
}
