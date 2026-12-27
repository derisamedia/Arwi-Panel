import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

function makePreview(text, maxLen) {
    const singleLine = text.replace(/\s+/g, ' ').trim();
    if (singleLine.length <= maxLen)
        return singleLine;
    return `${singleLine.slice(0, Math.max(8, maxLen - 1))}…`;
}

/**
 * Widget Clipboard History terintegrasi (pengganti Clipboard Indicator).
 * Memantau clipboard native Wayland/X11 secara ringan lewat Meta.Selection.
 */
export class ClipboardWidget {
    constructor(settings, onPanelUpdated) {
        this._settings = settings;
        this._onPanelUpdated = onPanelUpdated;
        this._button = null;
        this._clipboard = null;
        this._selection = null;
        this._ownerChangedId = 0;
        this._history = [];
        this._paused = false;
        this._searchQuery = '';
        this._listSection = null;
        this._searchEntry = null;
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;
        this._clipboard = St.Clipboard.get_default();
        this._selection = global.display.get_selection();

        this._button = new PanelMenu.Button(0.5, 'Arwi Clipboard', false);
        this._button.add_style_class_name('arwi-clipboard-button');

        const icon = new St.Icon({
            icon_name: 'edit-paste-symbolic',
            style_class: 'system-status-icon arwi-clipboard-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._button.add_child(icon);

        this._buildMenuShell();

        this._button.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._searchQuery = '';
                if (this._searchEntry)
                    this._searchEntry.set_text('');
                this._renderHistoryItems();
            }
        });

        this._ownerChangedId = this._selection.connect(
            'owner-changed',
            (_selection, selectionType) => {
                if (this._destroyed || this._paused)
                    return;
                if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD)
                    return;
                this._captureCurrentClipboard();
            }
        );

        // Tangkap isi clipboard saat ini saat pertama kali aktif
        this._captureCurrentClipboard();

        Main.panel.addToStatusArea('arwi-clipboard-widget', this._button, 0, 'right');
        this._onPanelUpdated?.();
    }

    onSettingsChanged() {
        const maxItems = this._settings.get_int('clipboard-max-items');
        if (this._history.length > maxItems)
            this._history = this._history.slice(0, maxItems);
        if (this._button?.menu?.isOpen)
            this._renderHistoryItems();
    }

    _captureCurrentClipboard() {
        if (!this._clipboard || this._destroyed)
            return;

        try {
            this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                if (this._destroyed || this._paused)
                    return;
                if (!text || text.trim().length === 0)
                    return;

                const existingIdx = this._history.indexOf(text);
                if (existingIdx !== -1)
                    this._history.splice(existingIdx, 1);

                this._history.unshift(text);

                const maxItems = this._settings.get_int('clipboard-max-items');
                if (this._history.length > maxItems)
                    this._history.length = maxItems;

                if (this._button?.menu?.isOpen)
                    this._renderHistoryItems();
            });
        } catch (e) {
            console.warn('[Arwi Panel] Gagal membaca clipboard:', e.message);
        }
    }

    _buildMenuShell() {
        const menu = this._button.menu;

        // Kotak pencarian cepat
        const searchItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const searchBox = new St.BoxLayout({
            style_class: 'arwi-clipboard-search-box',
            x_expand: true,
        });
        this._searchEntry = new St.Entry({
            hint_text: 'Cari riwayat clipboard…',
            style_class: 'arwi-clipboard-search-entry',
            can_focus: true,
            x_expand: true,
        });
        this._searchEntry.clutter_text.connect('text-changed', () => {
            this._searchQuery = this._searchEntry.get_text().toLowerCase().trim();
            this._renderHistoryItems();
        });
        searchBox.add_child(this._searchEntry);
        searchItem.add_child(searchBox);
        menu.addMenuItem(searchItem);

        // Section daftar riwayat
        this._listSection = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._listSection);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Toggle Pause Recording
        const pauseItem = new PopupMenu.PopupSwitchMenuItem('Pause Recording', this._paused);
        pauseItem.connect('toggled', (_item, state) => {
            this._paused = state;
        });
        menu.addMenuItem(pauseItem);

        // Tombol Clear History
        const clearItem = new PopupMenu.PopupMenuItem('Clear History');
        clearItem.connect('activate', () => {
            this._history = [];
            this._renderHistoryItems();
        });
        menu.addMenuItem(clearItem);
    }

    _renderHistoryItems() {
        if (!this._listSection)
            return;

        this._listSection.removeAll();

        const previewLen = this._settings.get_int('clipboard-preview-length');
        const filtered = this._searchQuery
            ? this._history.filter(t => t.toLowerCase().includes(this._searchQuery))
            : this._history;

        if (filtered.length === 0) {
            const empty = new PopupMenu.PopupMenuItem(
                this._searchQuery ? 'Tidak ada kecocokan' : 'Riwayat clipboard kosong',
                {reactive: false}
            );
            empty.label.add_style_class_name('arwi-clipboard-empty');
            this._listSection.addMenuItem(empty);
            return;
        }

        for (let i = 0; i < Math.min(filtered.length, 15); i++) {
            const fullText = filtered[i];
            const item = new PopupMenu.PopupMenuItem(makePreview(fullText, previewLen));
            if (i === 0 && !this._searchQuery)
                item.setOrnament(PopupMenu.Ornament.DOT);

            item.connect('activate', () => {
                try {
                    this._clipboard?.set_text(St.ClipboardType.CLIPBOARD, fullText);
                } catch (e) {
                    console.warn('[Arwi Panel] Gagal menyalin ulang teks:', e.message);
                }
            });

            this._listSection.addMenuItem(item);
        }
    }

    disable() {
        this._destroyed = true;

        if (this._ownerChangedId && this._selection) {
            try {
                this._selection.disconnect(this._ownerChangedId);
            } catch {
                // Abaikan
            }
            this._ownerChangedId = 0;
        }

        if (this._button) {
            this._button.destroy();
            this._button = null;
        }

        this._selection = null;
        this._clipboard = null;
        this._listSection = null;
        this._searchEntry = null;
        this._history = [];
    }
}
