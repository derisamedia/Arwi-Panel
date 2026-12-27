import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

/**
 * Widget mini Now Playing (MPRIS) opsional di top bar ala macOS Control Center.
 */
export class MediaWidget {
    constructor(settings, onPanelUpdated) {
        this._settings = settings;
        this._onPanelUpdated = onPanelUpdated;
        this._button = null;
        this._label = null;
        this._titleItem = null;
        this._artistItem = null;
        this._playPauseIcon = null;
        this._activeBusName = null;
        this._pollId = 0;
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;

        this._button = new PanelMenu.Button(0.5, 'Arwi Media', false);
        this._button.add_style_class_name('arwi-media-button');

        const box = new St.BoxLayout({
            style_class: 'arwi-widget-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const icon = new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            style_class: 'system-status-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._label = new St.Label({
            text: '',
            style_class: 'arwi-media-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        box.add_child(icon);
        box.add_child(this._label);
        this._button.add_child(box);

        this._buildMenu();

        Main.panel.addToStatusArea('arwi-media-widget', this._button, 0, 'right');
        this._onPanelUpdated?.();

        this._refreshAsync();
        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this._refreshAsync();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _buildMenu() {
        const menu = this._button.menu;

        this._titleItem = new PopupMenu.PopupMenuItem('Not Playing', {reactive: false});
        this._titleItem.label.add_style_class_name('arwi-system-header-title');
        menu.addMenuItem(this._titleItem);

        this._artistItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._artistItem.label.add_style_class_name('arwi-system-header-subtitle');
        this._artistItem.hide();
        menu.addMenuItem(this._artistItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const ctrlItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const ctrlBox = new St.BoxLayout({
            style_class: 'arwi-media-controls-box',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });

        const makeCtrlBtn = (iconName, method) => {
            const btn = new St.Button({
                style_class: 'button arwi-media-ctrl-btn',
                can_focus: true,
            });
            const ic = new St.Icon({icon_name: iconName, icon_size: 16});
            btn.set_child(ic);
            btn.connect('clicked', () => this._callPlayerMethod(method));
            return {btn, ic};
        };

        const prev = makeCtrlBtn('media-skip-backward-symbolic', 'Previous');
        const play = makeCtrlBtn('media-playback-start-symbolic', 'PlayPause');
        const next = makeCtrlBtn('media-skip-forward-symbolic', 'Next');

        this._playPauseIcon = play.ic;
        ctrlBox.add_child(prev.btn);
        ctrlBox.add_child(play.btn);
        ctrlBox.add_child(next.btn);

        ctrlItem.add_child(ctrlBox);
        menu.addMenuItem(ctrlItem);
    }

    _callPlayerMethod(methodName) {
        if (!this._activeBusName)
            return;

        Gio.DBus.session.call(
            this._activeBusName,
            MPRIS_PATH,
            PLAYER_IFACE,
            methodName,
            null,
            null,
            Gio.DBusCallFlags.NONE,
            1500,
            null,
            () => {
                if (!this._destroyed)
                    this._refreshAsync();
            }
        );
    }

    _refreshAsync() {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            1500,
            null,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const variant = conn.call_finish(res);
                    const [names] = variant.deepUnpack();
                    const players = names.filter(n => n.startsWith(MPRIS_PREFIX));
                    if (players.length === 0) {
                        this._setIdle();
                        return;
                    }
                    this._inspectPlayers(players, 0, null);
                } catch {
                    this._setIdle();
                }
            }
        );
    }

    _inspectPlayers(players, index, fallbackState) {
        if (this._destroyed)
            return;

        if (index >= players.length) {
            if (fallbackState)
                this._applyPlayerState(fallbackState);
            else
                this._setIdle();
            return;
        }

        const busName = players[index];
        Gio.DBus.session.call(
            busName,
            MPRIS_PATH,
            'org.freedesktop.DBus.Properties',
            'GetAll',
            new GLib.Variant('(s)', [PLAYER_IFACE]),
            new GLib.VariantType('(a{sv})'),
            Gio.DBusCallFlags.NONE,
            1500,
            null,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const [props] = conn.call_finish(res).deepUnpack();
                    const status = props.PlaybackStatus?.deepUnpack?.() ?? 'Stopped';
                    const meta = props.Metadata?.deepUnpack?.() ?? {};
                    const title = meta['xesam:title']?.deepUnpack?.() ?? '';
                    const artists = meta['xesam:artist']?.deepUnpack?.();
                    const artist = Array.isArray(artists) ? artists.join(', ') : '';

                    const state = {busName, status, title, artist};
                    if (status === 'Playing') {
                        this._applyPlayerState(state);
                        return;
                    }

                    const nextFallback = fallbackState || (title ? state : null);
                    this._inspectPlayers(players, index + 1, nextFallback);
                } catch {
                    this._inspectPlayers(players, index + 1, fallbackState);
                }
            }
        );
    }

    _applyPlayerState({busName, status, title, artist}) {
        this._activeBusName = busName;
        this._button?.show();

        const displayTitle = title || 'Playing Media';
        this._label?.set_text(displayTitle);
        this._titleItem?.label.set_text(displayTitle);

        if (artist) {
            this._artistItem?.label.set_text(artist);
            this._artistItem?.show();
        } else {
            this._artistItem?.hide();
        }

        if (this._playPauseIcon) {
            this._playPauseIcon.icon_name = status === 'Playing'
                ? 'media-playback-pause-symbolic'
                : 'media-playback-start-symbolic';
        }
    }

    _setIdle() {
        this._activeBusName = null;
        this._label?.set_text('');
        this._titleItem?.label.set_text('Not Playing');
        this._artistItem?.hide();
        if (this._playPauseIcon)
            this._playPauseIcon.icon_name = 'media-playback-start-symbolic';
    }

    disable() {
        this._destroyed = true;

        if (this._pollId) {
            GLib.Source.remove(this._pollId);
            this._pollId = 0;
        }

        if (this._button) {
            this._button.destroy();
            this._button = null;
        }
        this._label = null;
        this._titleItem = null;
        this._artistItem = null;
        this._playPauseIcon = null;
        this._activeBusName = null;
    }
}
