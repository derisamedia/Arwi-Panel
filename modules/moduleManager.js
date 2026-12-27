/**
 * Orkestrator modul Arwi Panel.
 * Setiap fitur berjalan terisolasi dalam try/catch sehingga error di satu modul
 * tidak akan membuat GNOME Shell atau modul lainnya ikut crash.
 */
export class ModuleManager {
    constructor(settings, extension) {
        this._settings = settings;
        this._extension = extension;
        this._entries = new Map();
        this._destroyed = false;
    }

    /**
     * Daftarkan modul baru dengan key toggle GSettings opsional.
     *
     * @param {string} id Nama unik modul
     * @param {object} spec
     * @param {string|null} [spec.enableKey] GSettings boolean key untuk aktif/nonaktif otomatis
     * @param {() => object} spec.factory Fungsi pembuat instance modul
     * @param {string[]} [spec.watchKeys] Daftar GSettings key yang memicu onSettingsChanged()
     */
    register(id, {enableKey = null, factory, watchKeys = []}) {
        const entry = {
            id,
            enableKey,
            factory,
            watchKeys,
            instance: null,
            signalIds: [],
        };

        this._entries.set(id, entry);

        if (enableKey) {
            const sigId = this._settings.connect(`changed::${enableKey}`, () => {
                if (!this._destroyed)
                    this._syncModule(entry);
            });
            entry.signalIds.push(sigId);
        }

        for (const key of watchKeys) {
            const sigId = this._settings.connect(`changed::${key}`, () => {
                if (this._destroyed || !entry.instance)
                    return;
                try {
                    entry.instance.onSettingsChanged?.(key);
                } catch (e) {
                    console.error(`[Arwi Panel] Modul '${id}' gagal menerapkan perubahan '${key}':`, e);
                }
            });
            entry.signalIds.push(sigId);
        }

        this._syncModule(entry);
    }

    _shouldBeEnabled(entry) {
        if (!entry.enableKey)
            return true;
        try {
            return this._settings.get_boolean(entry.enableKey);
        } catch (e) {
            console.warn(`[Arwi Panel] Gagal membaca key '${entry.enableKey}':`, e);
            return false;
        }
    }

    _syncModule(entry) {
        const wantEnabled = this._shouldBeEnabled(entry);

        if (wantEnabled && !entry.instance) {
            try {
                const instance = entry.factory(this._settings, this._extension);
                instance.enable?.();
                entry.instance = instance;
            } catch (e) {
                console.error(`[Arwi Panel] Gagal mengaktifkan modul '${entry.id}':`, e);
                entry.instance = null;
            }
        } else if (!wantEnabled && entry.instance) {
            this._disableEntry(entry);
        }
    }

    _disableEntry(entry) {
        if (!entry.instance)
            return;

        try {
            entry.instance.disable?.();
        } catch (e) {
            console.error(`[Arwi Panel] Gagal menonaktifkan modul '${entry.id}':`, e);
        } finally {
            entry.instance = null;
        }
    }

    get(id) {
        return this._entries.get(id)?.instance ?? null;
    }

    destroy() {
        this._destroyed = true;

        // Matikan dalam urutan terbalik dari pendaftaran agar dependensi bersih
        const entries = [...this._entries.values()].reverse();
        for (const entry of entries) {
            for (const sigId of entry.signalIds) {
                try {
                    this._settings.disconnect(sigId);
                } catch {
                    // Abaikan
                }
            }
            entry.signalIds = [];
            this._disableEntry(entry);
        }

        this._entries.clear();
    }
}
