import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const PRIORITY_DRIVERS = ['coretemp', 'k10temp', 'zenpower', 'amdgpu', 'nouveau', 'x86_pkg_temp', 'acpitz'];

function readTrimmedFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes)
            return null;
        return new TextDecoder().decode(bytes).trim();
    } catch {
        return null;
    }
}

function readTempCelsius(path) {
    const raw = readTrimmedFile(path);
    if (!raw)
        return null;
    const num = Number.parseInt(raw, 10);
    if (Number.isNaN(num))
        return null;
    const celsius = num > 1000 ? num / 1000 : num;
    if (celsius <= -40 || celsius >= 150)
        return null;
    return celsius;
}

function formatTemp(celsius, unit) {
    if (celsius === null || celsius === undefined)
        return '--°';
    if (unit === 'fahrenheit')
        return `${Math.round((celsius * 9) / 5 + 32)}°F`;
    return `${Math.round(celsius)}°C`;
}

function scanTemperatureSensors() {
    const sensors = [];

    // 1. Scan /sys/class/hwmon/hwmon*
    try {
        const hwmonDir = Gio.File.new_for_path('/sys/class/hwmon');
        if (hwmonDir.query_exists(null)) {
            const enumerator = hwmonDir.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null
            );

            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (!name.startsWith('hwmon'))
                    continue;

                const dirPath = `/sys/class/hwmon/${name}`;
                const driver = readTrimmedFile(`${dirPath}/name`) || name;

                try {
                    const subDir = Gio.File.new_for_path(dirPath);
                    const subEnum = subDir.enumerate_children(
                        'standard::name',
                        Gio.FileQueryInfoFlags.NONE,
                        null
                    );
                    let subInfo;
                    while ((subInfo = subEnum.next_file(null)) !== null) {
                        const fileName = subInfo.get_name();
                        if (!/^temp\d+_input$/.test(fileName))
                            continue;

                        const inputPath = `${dirPath}/${fileName}`;
                        const value = readTempCelsius(inputPath);
                        if (value === null)
                            continue;

                        const labelPath = `${dirPath}/${fileName.replace('_input', '_label')}`;
                        const label = readTrimmedFile(labelPath);
                        const displayName = label ? `${driver} · ${label}` : driver;

                        let priority = 50;
                        const driverIdx = PRIORITY_DRIVERS.indexOf(driver);
                        if (driverIdx >= 0)
                            priority = driverIdx * 10;
                        if (label && /package|tctl|tdie|composite/i.test(label))
                            priority -= 5;
                        else if (label && /core\s+\d+/i.test(label))
                            priority += 15;

                        sensors.push({
                            path: inputPath,
                            driver,
                            label: displayName,
                            celsius: value,
                            priority,
                        });
                    }
                    subEnum.close(null);
                } catch {
                    // Abaikan hwmon yang tidak bisa dibaca
                }
            }
            enumerator.close(null);
        }
    } catch {
        // Abaikan jika hwmon tidak tersedia
    }

    // 2. Fallback ke /sys/class/thermal jika hwmon kosong
    if (sensors.length === 0) {
        try {
            const thermalDir = Gio.File.new_for_path('/sys/class/thermal');
            if (thermalDir.query_exists(null)) {
                const enumerator = thermalDir.enumerate_children(
                    'standard::name',
                    Gio.FileQueryInfoFlags.NONE,
                    null
                );
                let info;
                while ((info = enumerator.next_file(null)) !== null) {
                    const name = info.get_name();
                    if (!name.startsWith('thermal_zone'))
                        continue;

                    const inputPath = `/sys/class/thermal/${name}/temp`;
                    const value = readTempCelsius(inputPath);
                    if (value === null)
                        continue;

                    const typeName = readTrimmedFile(`/sys/class/thermal/${name}/type`) || name;
                    let priority = 60;
                    if (/x86_pkg_temp|tcpu|cpu/i.test(typeName))
                        priority = 5;

                    sensors.push({
                        path: inputPath,
                        driver: typeName,
                        label: typeName,
                        celsius: value,
                        priority,
                    });
                }
                enumerator.close(null);
            }
        } catch {
            // Abaikan
        }
    }

    sensors.sort((a, b) => a.priority - b.priority || a.label.localeCompare(b.label));
    return sensors;
}

/**
 * Widget Sensor Suhu CPU/Hardware terintegrasi (pengganti Freon).
 * Membaca langsung dari sysfs hwmon/thermal tanpa subprocess eksternal.
 */
export class TempWidget {
    constructor(settings, onPanelUpdated) {
        this._settings = settings;
        this._onPanelUpdated = onPanelUpdated;
        this._button = null;
        this._icon = null;
        this._label = null;
        this._timerId = 0;
        this._sensors = [];
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;

        this._button = new PanelMenu.Button(0.5, 'Arwi Temperature', false);
        this._button.add_style_class_name('arwi-temp-button');

        const box = new St.BoxLayout({
            style_class: 'arwi-widget-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._icon = new St.Icon({
            icon_name: 'sensors-temperature-symbolic',
            fallback_icon_name: 'weather-clear-symbolic',
            style_class: 'system-status-icon arwi-temp-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._label = new St.Label({
            text: '--°',
            style_class: 'arwi-temp-label',
            y_align: Clutter.ActorAlign.CENTER,
        });

        box.add_child(this._icon);
        box.add_child(this._label);
        this._button.add_child(box);

        this._button.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._refresh(true);
                this._populateMenu();
            }
        });

        // Tambahkan item awal agar PopupMenu tidak dianggap kosong
        this._button.menu.addMenuItem(new PopupMenu.PopupMenuItem('Reading sensors…', {reactive: false}));

        Main.panel.addToStatusArea('arwi-temp-widget', this._button, 0, 'right');
        this._onPanelUpdated?.();

        this._applyVisualSettings();
        this._refresh(true);
        this._restartTimer();
    }

    onSettingsChanged(key) {
        if (this._destroyed)
            return;

        if (key === 'temp-poll-interval') {
            this._restartTimer();
        } else {
            this._applyVisualSettings();
            this._refresh(false);
        }
    }

    _applyVisualSettings() {
        if (!this._icon)
            return;
        const showIcon = this._settings.get_boolean('temp-show-icon');
        this._icon.visible = showIcon;
    }

    _restartTimer() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }

        const interval = Math.max(2, this._settings.get_int('temp-poll-interval'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            const menuOpen = Boolean(this._button?.menu?.isOpen);
            this._refresh(menuOpen);
            if (menuOpen)
                this._populateMenu();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _refresh(rescanAll = false) {
        if (this._destroyed || !this._label)
            return;

        const unit = this._settings.get_string('temp-unit');
        const selectedPath = this._settings.get_string('temp-selected-sensor');

        if (rescanAll || this._sensors.length === 0) {
            this._sensors = scanTemperatureSensors();
        } else {
            // Jalur cepat saat menu tertutup: baca 1 file sensor aktif saja tanpa scan direktori hwmon
            let active = null;
            if (selectedPath && selectedPath !== 'auto')
                active = this._sensors.find(s => s.path === selectedPath) ?? null;
            if (!active)
                active = this._sensors[0] ?? null;

            if (active) {
                const value = readTempCelsius(active.path);
                if (value !== null) {
                    active.celsius = value;
                    this._label.set_text(formatTemp(value, unit));
                    return;
                }
            }
            // Jika sensor gagal dibaca (mis. berubah), lakukan scan ulang
            this._sensors = scanTemperatureSensors();
        }

        let active = null;
        if (selectedPath && selectedPath !== 'auto')
            active = this._sensors.find(s => s.path === selectedPath) ?? null;
        if (!active)
            active = this._sensors[0] ?? null;

        this._label.set_text(active ? formatTemp(active.celsius, unit) : '--°');
    }

    _populateMenu() {
        if (!this._button?.menu)
            return;

        const menu = this._button.menu;
        menu.removeAll();

        const unit = this._settings.get_string('temp-unit');
        const selectedPath = this._settings.get_string('temp-selected-sensor');

        const header = new PopupMenu.PopupMenuItem('Hardware Sensors', {reactive: false});
        header.label.add_style_class_name('arwi-system-header-title');
        menu.addMenuItem(header);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        if (this._sensors.length === 0) {
            menu.addMenuItem(new PopupMenu.PopupMenuItem('Tidak ada sensor suhu terdeteksi', {
                reactive: false,
            }));
        } else {
            const autoItem = new PopupMenu.PopupMenuItem('Auto (CPU Package)');
            autoItem.setOrnament(
                selectedPath === 'auto' ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE
            );
            autoItem.connect('activate', () => {
                this._settings.set_string('temp-selected-sensor', 'auto');
                this._refresh();
            });
            menu.addMenuItem(autoItem);
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            for (const sensor of this._sensors.slice(0, 14)) {
                const item = new PopupMenu.PopupMenuItem(sensor.label);
                item.setOrnament(
                    selectedPath === sensor.path ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE
                );

                const valLabel = new St.Label({
                    text: formatTemp(sensor.celsius, unit),
                    style_class: 'arwi-sensor-value',
                    x_expand: true,
                    x_align: Clutter.ActorAlign.END,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                item.add_child(valLabel);

                item.connect('activate', () => {
                    this._settings.set_string('temp-selected-sensor', sensor.path);
                    this._refresh();
                });
                menu.addMenuItem(item);
            }
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const toggleUnitItem = new PopupMenu.PopupMenuItem(
            unit === 'celsius' ? 'Switch to Fahrenheit (°F)' : 'Switch to Celsius (°C)'
        );
        toggleUnitItem.connect('activate', () => {
            this._settings.set_string('temp-unit', unit === 'celsius' ? 'fahrenheit' : 'celsius');
            this._refresh();
        });
        menu.addMenuItem(toggleUnitItem);
    }

    disable() {
        this._destroyed = true;

        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }

        if (this._button) {
            this._button.destroy();
            this._button = null;
        }
        this._icon = null;
        this._label = null;
        this._sensors = [];
    }
}
