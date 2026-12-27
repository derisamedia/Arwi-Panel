import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const REGISTRAR_BUS_NAME = 'com.canonical.AppMenu.Registrar';
const REGISTRAR_OBJECT_PATH = '/com/canonical/AppMenu/Registrar';

const REGISTRAR_IFACE_XML = `
<node>
  <interface name="com.canonical.AppMenu.Registrar">
    <method name="RegisterWindow">
      <arg type="u" name="windowId" direction="in"/>
      <arg type="o" name="menuObjectPath" direction="in"/>
    </method>
    <method name="UnregisterWindow">
      <arg type="u" name="windowId" direction="in"/>
    </method>
    <method name="GetMenuForWindow">
      <arg type="u" name="windowId" direction="in"/>
      <arg type="s" name="service" direction="out"/>
      <arg type="o" name="menuObjectPath" direction="out"/>
    </method>
    <method name="GetMenus">
      <arg type="a(uso)" name="menus" direction="out"/>
    </method>
    <signal name="WindowRegistered">
      <arg type="u" name="windowId"/>
      <arg type="s" name="service"/>
      <arg type="o" name="menuObjectPath"/>
    </signal>
    <signal name="WindowUnregistered">
      <arg type="u" name="windowId"/>
    </signal>
  </interface>
</node>`;

/**
 * Ekstrak X11/XWayland Window ID dari Meta.Window.get_description() jika tersedia.
 * Pada Mutter/GNOME Shell, jendela X11/XWayland biasanya memiliki deskripsi berbentuk "0x1234567".
 *
 * @param {import('gi://Meta').default.Window|null} win
 * @returns {number|null}
 */
export function getWindowXid(win) {
    if (!win)
        return null;

    try {
        if (typeof win.get_xwindow === 'function') {
            const xwin = win.get_xwindow();
            if (typeof xwin === 'number' && xwin > 0)
                return xwin >>> 0;
        }
    } catch {
        // Abaikan jika bukan jendela X11/XWayland
    }

    try {
        const desc = win.get_description?.();
        const match = desc?.trim().match(/^0x([0-9a-fA-F]+)\b/);
        if (match)
            return Number.parseInt(match[1], 16) >>> 0;
    } catch {
        // Abaikan jika tidak tersedia
    }

    return null;
}

function getParentPid(pid) {
    if (!pid || pid <= 1)
        return 0;

    try {
        const [ok, bytes] = GLib.file_get_contents(`/proc/${pid}/status`);
        if (!ok || !bytes)
            return 0;
        const text = new TextDecoder().decode(bytes);
        const match = text.match(/^PPid:\s*(\d+)/m);
        return match ? Number.parseInt(match[1], 10) : 0;
    } catch {
        return 0;
    }
}

/**
 * Layanan com.canonical.AppMenu.Registrar di session D-Bus.
 *
 * - Jika belum ada registrar aktif, kelas ini mengekspor registrar sendiri agar
 *   aplikasi Qt, Electron (VS Code), LibreOffice, dan GTK+appmenu-gtk-module
 *   otomatis mendaftarkan menubar mereka.
 * - Jika registrar eksternal sudah berjalan, kelas ini otomatis berperan sebagai
 *   klien yang membaca registrasi dari registrar yang ada tanpa konflik.
 */
export class CanonicalAppMenuRegistrar {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._destroyed = false;

        // windowId -> {windowId, service, objectPath, pid}
        this._byWindowId = new Map();
        // sender -> Set<windowId>
        this._bySender = new Map();
        // sender -> pid
        this._senderPids = new Map();

        this._exported = null;
        this._busNameId = 0;
        this._nameOwnerSignalId = 0;
        this._remoteSignalIds = [];
        this._isHost = false;

        this._start();
    }

    _start() {
        const connection = Gio.DBus.session;

        // Pantau nama D-Bus yang keluar agar entri menu aplikasi mati langsung dibersihkan
        this._nameOwnerSignalId = connection.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed)
                    return;
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (name === REGISTRAR_BUS_NAME && !this._isHost && newOwner) {
                    this._refreshExternalMenus();
                    return;
                }
                if (oldOwner && !newOwner) {
                    this._removeBySender(name);
                    this._removeBySender(oldOwner);
                }
            }
        );

        this._exported = Gio.DBusExportedObject.wrapJSObject(REGISTRAR_IFACE_XML, this);

        this._busNameId = Gio.bus_own_name_on_connection(
            connection,
            REGISTRAR_BUS_NAME,
            Gio.BusNameOwnerFlags.NONE,
            () => {
                if (this._destroyed)
                    return;
                try {
                    this._exported.export(connection, REGISTRAR_OBJECT_PATH);
                    this._isHost = true;
                } catch (e) {
                    console.warn(`[Arwi Panel] Gagal mengekspor AppMenu Registrar: ${e.message}`);
                }
            },
            () => {
                // Registrar lain sudah memiliki bus name; ikuti sebagai klien pasif
                if (this._destroyed)
                    return;
                this._isHost = false;
                this._unexportOwn();
                this._attachToExistingRegistrar();
            }
        );
    }

    _unexportOwn() {
        if (this._exported) {
            try {
                this._exported.unexport();
            } catch {
                // Abaikan jika belum diekspor
            }
        }
    }

    _attachToExistingRegistrar() {
        if (this._remoteSignalIds.length > 0)
            return;

        const conn = Gio.DBus.session;

        this._remoteSignalIds.push(
            conn.signal_subscribe(
                REGISTRAR_BUS_NAME,
                REGISTRAR_BUS_NAME,
                'WindowRegistered',
                REGISTRAR_OBJECT_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                (_c, _s, _p, _i, _sig, params) => {
                    if (this._destroyed)
                        return;
                    const [windowId, service, objectPath] = params.deepUnpack();
                    this._trackRegistration(windowId, service, objectPath);
                }
            )
        );

        this._remoteSignalIds.push(
            conn.signal_subscribe(
                REGISTRAR_BUS_NAME,
                REGISTRAR_BUS_NAME,
                'WindowUnregistered',
                REGISTRAR_OBJECT_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                (_c, _s, _p, _i, _sig, params) => {
                    if (this._destroyed)
                        return;
                    const [windowId] = params.deepUnpack();
                    this._untrackWindow(windowId);
                }
            )
        );

        // Ambil daftar menu yang sudah terdaftar di registrar eksternal
        this._refreshExternalMenus();
    }

    _refreshExternalMenus() {
        if (this._destroyed)
            return;

        Gio.DBus.session.call(
            REGISTRAR_BUS_NAME,
            REGISTRAR_OBJECT_PATH,
            REGISTRAR_BUS_NAME,
            'GetMenus',
            null,
            GLib.VariantType.new('(a(uso))'),
            Gio.DBusCallFlags.NONE,
            1500,
            null,
            (source, res) => {
                if (this._destroyed)
                    return;
                try {
                    const reply = source.call_finish(res);
                    const [menus] = reply.deepUnpack();
                    for (const [windowId, service, objectPath] of menus)
                        this._trackRegistration(windowId, service, objectPath);
                } catch {
                    // Abaikan jika registrar eksternal tidak merespons
                }
            }
        );
    }

    // --- D-Bus Methods (saat bertindak sebagai Host Registrar) ---

    RegisterWindowAsync(params, invocation) {
        const [windowId, menuObjectPath] = params;
        const sender = invocation.get_sender();
        invocation.return_value(null);

        if (!sender || !menuObjectPath)
            return;

        this._trackRegistration(windowId, sender, menuObjectPath);

        if (this._isHost && this._exported) {
            try {
                this._exported.emit_signal(
                    'WindowRegistered',
                    new GLib.Variant('(uso)', [windowId, sender, menuObjectPath])
                );
            } catch {
                // Abaikan jika gagal emit
            }
        }
    }

    UnregisterWindowAsync(params, invocation) {
        const [windowId] = params;
        invocation.return_value(null);

        this._untrackWindow(windowId);

        if (this._isHost && this._exported) {
            try {
                this._exported.emit_signal(
                    'WindowUnregistered',
                    new GLib.Variant('(u)', [windowId])
                );
            } catch {
                // Abaikan jika gagal emit
            }
        }
    }

    GetMenuForWindow(windowId) {
        const entry = this._byWindowId.get(windowId);
        if (entry)
            return [entry.service, entry.objectPath];
        return ['', '/'];
    }

    GetMenusAsync(_params, invocation) {
        const result = [];
        for (const entry of this._byWindowId.values())
            result.push([entry.windowId, entry.service, entry.objectPath]);
        invocation.return_value(new GLib.Variant('(a(uso))', [result]));
    }

    // --- Tracking internal ---

    _trackRegistration(windowId, service, objectPath) {
        const entry = {
            windowId,
            service,
            objectPath,
            pid: this._senderPids.get(service) ?? 0,
        };

        // Hapus referensi sender lama jika windowId sebelumnya dimiliki sender lain
        const prev = this._byWindowId.get(windowId);
        if (prev && prev.service !== service) {
            const prevSet = this._bySender.get(prev.service);
            prevSet?.delete(windowId);
        }

        this._byWindowId.set(windowId, entry);

        let set = this._bySender.get(service);
        if (!set) {
            set = new Set();
            this._bySender.set(service, set);
        }
        set.add(windowId);

        if (!entry.pid)
            this._resolveSenderPid(service);

        this._notifyChanged();
    }

    _untrackWindow(windowId) {
        const entry = this._byWindowId.get(windowId);
        if (!entry)
            return;

        this._byWindowId.delete(windowId);
        const set = this._bySender.get(entry.service);
        if (set) {
            set.delete(windowId);
            if (set.size === 0) {
                this._bySender.delete(entry.service);
                this._senderPids.delete(entry.service);
            }
        }

        this._notifyChanged();
    }

    _removeBySender(sender) {
        const set = this._bySender.get(sender);
        if (!set)
            return;

        for (const windowId of set)
            this._byWindowId.delete(windowId);

        this._bySender.delete(sender);
        this._senderPids.delete(sender);
        this._notifyChanged();
    }

    _resolveSenderPid(sender) {
        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'GetConnectionUnixProcessID',
            new GLib.Variant('(s)', [sender]),
            GLib.VariantType.new('(u)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (source, res) => {
                if (this._destroyed)
                    return;
                try {
                    const reply = source.call_finish(res);
                    const [pid] = reply.deepUnpack();
                    if (!pid)
                        return;

                    this._senderPids.set(sender, pid);
                    const set = this._bySender.get(sender);
                    if (set) {
                        for (const wid of set) {
                            const entry = this._byWindowId.get(wid);
                            if (entry)
                                entry.pid = pid;
                        }
                        this._notifyChanged();
                    }
                } catch {
                    // Sender mungkin sudah keluar sebelum PID sempat diambil
                }
            }
        );
    }

    /**
     * Cari pendaftaran DBusMenu yang cocok untuk Meta.Window aktif.
     * Prioritas:
     * 1. XID (X11/XWayland)
     * 2. Unique D-Bus name milik jendela GTK/Wayland
     * 3. PID proses jendela
     * 4. Parent PID (untuk aplikasi multi-proses seperti Electron/Chromium)
     *
     * @param {import('gi://Meta').default.Window|null} win
     * @returns {{service: string, objectPath: string, windowId: number, pid: number}|null}
     */
    getMenuForMetaWindow(win) {
        if (!win || this._byWindowId.size === 0)
            return null;

        const xid = getWindowXid(win);
        if (xid !== null && this._byWindowId.has(xid))
            return this._byWindowId.get(xid);

        const uniqueBusName = win.get_gtk_unique_bus_name?.();
        if (uniqueBusName) {
            let busMatch = null;
            for (const entry of this._byWindowId.values()) {
                if (entry.service === uniqueBusName)
                    busMatch = entry;
            }
            if (busMatch)
                return busMatch;
        }

        const pid = win.get_pid?.() ?? 0;
        if (pid > 0) {
            let pidMatch = null;
            for (const entry of this._byWindowId.values()) {
                if (entry.pid === pid)
                    pidMatch = entry;
            }
            if (pidMatch)
                return pidMatch;

            const ppid = getParentPid(pid);
            if (ppid > 1) {
                let parentMatch = null;
                for (const entry of this._byWindowId.values()) {
                    if (entry.pid === ppid || getParentPid(entry.pid) === pid)
                        parentMatch = entry;
                }
                if (parentMatch)
                    return parentMatch;
            }
        }

        return null;
    }

    _notifyChanged() {
        if (!this._destroyed && this._onChanged)
            this._onChanged();
    }

    destroy() {
        this._destroyed = true;

        const conn = Gio.DBus.session;

        if (this._nameOwnerSignalId) {
            conn.signal_unsubscribe(this._nameOwnerSignalId);
            this._nameOwnerSignalId = 0;
        }

        for (const id of this._remoteSignalIds)
            conn.signal_unsubscribe(id);
        this._remoteSignalIds = [];

        this._unexportOwn();
        this._exported = null;

        if (this._busNameId) {
            Gio.bus_unown_name(this._busNameId);
            this._busNameId = 0;
        }

        this._byWindowId.clear();
        this._bySender.clear();
        this._senderPids.clear();
        this._onChanged = null;
    }
}
