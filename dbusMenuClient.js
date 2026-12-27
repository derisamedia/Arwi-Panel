import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DBUSMENU_IFACE = 'com.canonical.dbusmenu';

const REQUESTED_PROPERTIES = [
    'label',
    'enabled',
    'visible',
    'type',
    'children-display',
    'toggle-type',
    'toggle-state',
    'shortcut',
];

function unpackValue(val) {
    while (val instanceof GLib.Variant)
        val = val.deepUnpack();
    return val;
}

/**
 * Bersihkan penanda mnemonic underscore ("_File" -> "File", "__" -> "_").
 *
 * @param {string} label
 * @returns {string}
 */
export function cleanMnemonic(label) {
    if (typeof label !== 'string')
        return '';
    return label
        .replace(/__/g, '\u0000')
        .replace(/_/g, '')
        .replace(/\u0000/g, '_')
        .trim();
}

/**
 * Format shortcut DBusMenu (array of key arrays, mis. [['Control', 'Shift', 'S']])
 * menjadi string yang rapi seperti "Ctrl+Shift+S".
 *
 * @param {Array<Array<string>>|undefined} shortcut
 * @returns {string}
 */
function formatDBusShortcut(shortcut) {
    if (!Array.isArray(shortcut) || shortcut.length === 0)
        return '';

    const combo = shortcut[0];
    if (!Array.isArray(combo) || combo.length === 0)
        return '';

    const map = {
        Control: 'Ctrl',
        control: 'Ctrl',
        Control_L: 'Ctrl',
        Control_R: 'Ctrl',
        Super: 'Super',
        Super_L: 'Super',
        Meta: 'Super',
        Alt: 'Alt',
        Alt_L: 'Alt',
        Shift: 'Shift',
        Shift_L: 'Shift',
        Return: 'Enter',
        KP_Enter: 'Enter',
        Escape: 'Esc',
        BackSpace: 'Backspace',
        Delete: 'Del',
        Tab: 'Tab',
        ISO_Left_Tab: 'Tab',
        space: 'Space',
        plus: '+',
        KP_Add: '+',
        minus: '-',
        KP_Subtract: '-',
        equal: '=',
        comma: ',',
        period: '.',
        slash: '/',
        grave: '`',
        bracketleft: '[',
        bracketright: ']',
        Page_Up: 'PgUp',
        Page_Down: 'PgDn',
        Left: '←',
        Right: '→',
        Up: '↑',
        Down: '↓',
    };

    return combo
        .map(part => {
            const s = String(part);
            if (map[s])
                return map[s];
            return s.length === 1 ? s.toUpperCase() : s;
        })
        .join('+');
}

function parseLayoutNode(rawNode) {
    const unpacked = unpackValue(rawNode);
    if (!Array.isArray(unpacked) || unpacked.length < 3)
        return null;

    const [id, rawProps, rawChildren] = unpacked;
    const props = {};

    if (rawProps && typeof rawProps === 'object') {
        for (const [k, v] of Object.entries(rawProps))
            props[k] = unpackValue(v);
    }

    const children = [];
    if (Array.isArray(rawChildren)) {
        for (const rawChild of rawChildren) {
            const child = parseLayoutNode(rawChild);
            if (child)
                children.push(child);
        }
    }

    return {
        id,
        label: cleanMnemonic(props.label ?? ''),
        enabled: props.enabled !== false,
        visible: props.visible !== false,
        type: props.type ?? 'standard',
        childrenDisplay: props['children-display'] ?? '',
        toggleType: props['toggle-type'] ?? '',
        toggleState: props['toggle-state'] ?? -1,
        shortcut: formatDBusShortcut(props.shortcut),
        children,
    };
}

/**
 * Klien untuk membaca dan memicu aksi pada objek com.canonical.dbusmenu milik aplikasi.
 */
export class DBusMenuClient {
    constructor(service, objectPath, onLayoutUpdated) {
        this._service = service;
        this._objectPath = objectPath;
        this._onLayoutUpdated = onLayoutUpdated;
        this._destroyed = false;
        this._signalIds = [];

        this._subscribeSignals();
    }

    get service() {
        return this._service;
    }

    get objectPath() {
        return this._objectPath;
    }

    _subscribeSignals() {
        const conn = Gio.DBus.session;

        this._signalIds.push(
            conn.signal_subscribe(
                this._service,
                DBUSMENU_IFACE,
                'LayoutUpdated',
                this._objectPath,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed)
                        return;
                    const [, parentId] = params.deepUnpack();
                    if (this._onLayoutUpdated)
                        this._onLayoutUpdated(parentId);
                }
            )
        );

        this._signalIds.push(
            conn.signal_subscribe(
                this._service,
                DBUSMENU_IFACE,
                'ItemsPropertiesUpdated',
                this._objectPath,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed || !this._onLayoutUpdated)
                        return;
                    const [updated, removed] = params.deepUnpack();
                    if ((updated && updated.length > 0) || (removed && removed.length > 0))
                        this._onLayoutUpdated(-1);
                }
            )
        );
    }

    /**
     * Ambil layout menu dari DBusMenu secara asinkron.
     *
     * @param {number} parentId
     * @param {number} recursionDepth
     * @returns {Promise<object|null>}
     */
    getLayout(parentId = 0, recursionDepth = 1) {
        return new Promise(resolve => {
            if (this._destroyed) {
                resolve(null);
                return;
            }

            Gio.DBus.session.call(
                this._service,
                this._objectPath,
                DBUSMENU_IFACE,
                'GetLayout',
                new GLib.Variant('(iias)', [parentId, recursionDepth, REQUESTED_PROPERTIES]),
                GLib.VariantType.new('(u(ia{sv}av))'),
                Gio.DBusCallFlags.NONE,
                2000,
                null,
                (source, res) => {
                    if (this._destroyed) {
                        resolve(null);
                        return;
                    }
                    try {
                        const reply = source.call_finish(res);
                        const [, layout] = reply.deepUnpack();
                        resolve(parseLayoutNode(layout));
                    } catch {
                        resolve(null);
                    }
                }
            );
        });
    }

    /**
     * Beri tahu aplikasi bahwa submenu akan ditampilkan agar isinya diperbarui.
     *
     * @param {number} itemId
     * @returns {Promise<boolean>}
     */
    aboutToShow(itemId) {
        return new Promise(resolve => {
            if (this._destroyed) {
                resolve(false);
                return;
            }

            Gio.DBus.session.call(
                this._service,
                this._objectPath,
                DBUSMENU_IFACE,
                'AboutToShow',
                new GLib.Variant('(i)', [itemId]),
                GLib.VariantType.new('(b)'),
                Gio.DBusCallFlags.NONE,
                400,
                null,
                (source, res) => {
                    if (this._destroyed) {
                        resolve(false);
                        return;
                    }
                    try {
                        const reply = source.call_finish(res);
                        const [needUpdate] = reply.deepUnpack();
                        resolve(Boolean(needUpdate));
                    } catch {
                        resolve(false);
                    }
                }
            );
        });
    }

    /**
     * Kirim event klik/buka/tutup ke item menu aplikasi.
     *
     * @param {number} itemId
     * @param {'clicked'|'opened'|'closed'} eventId
     */
    sendEvent(itemId, eventId = 'clicked') {
        if (this._destroyed)
            return;

        const timestamp = Math.floor(GLib.get_monotonic_time() / 1000) >>> 0;

        Gio.DBus.session.call(
            this._service,
            this._objectPath,
            DBUSMENU_IFACE,
            'Event',
            new GLib.Variant('(isvu)', [
                itemId,
                eventId,
                GLib.Variant.new_int32(0),
                timestamp,
            ]),
            null,
            Gio.DBusCallFlags.NO_AUTO_START,
            1000,
            null,
            () => {
                // Fire-and-forget
            }
        );
    }

    destroy() {
        this._destroyed = true;
        const conn = Gio.DBus.session;
        for (const id of this._signalIds)
            conn.signal_unsubscribe(id);
        this._signalIds = [];
        this._onLayoutUpdated = null;
    }
}
