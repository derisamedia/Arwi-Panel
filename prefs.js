import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function escapeMarkup(text) {
    return text ? GLib.markup_escape_text(text, -1) : '';
}

function createPreferencesGroup(title, description = '') {
    const props = {
        title: escapeMarkup(title),
    };
    if (description)
        props.description = escapeMarkup(description);
    return new Adw.PreferencesGroup(props);
}

function addSwitchRow(group, settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({
        title,
        subtitle,
        use_markup: false,
    });
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
    return row;
}

function addSpinRow(group, settings, key, title, subtitle, lower, upper, step = 1) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        use_markup: false,
        adjustment: new Gtk.Adjustment({
            lower,
            upper,
            step_increment: step,
            page_increment: step * 5,
            value: settings.get_int(key),
        }),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
    return row;
}

function addSliderRow(group, settings, key, title, subtitle, lower, upper, step = 1, suffix = '%') {
    const row = new Adw.ActionRow({
        title,
        subtitle,
        use_markup: false,
    });

    const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
    });

    const valueLabel = new Gtk.Label({
        label: `${settings.get_int(key)}${suffix}`,
        width_chars: 5,
        xalign: 1,
        css_classes: ['dim-label', 'numeric'],
    });

    const scale = new Gtk.Scale({
        orientation: Gtk.Orientation.HORIZONTAL,
        draw_value: false,
        hexpand: false,
        width_request: 160,
        adjustment: new Gtk.Adjustment({
            lower,
            upper,
            step_increment: step,
            page_increment: step * 5,
            value: settings.get_int(key),
        }),
    });

    let syncing = false;
    scale.connect('value-changed', () => {
        if (syncing)
            return;
        const val = Math.round(scale.get_value());
        valueLabel.set_label(`${val}${suffix}`);
        if (settings.get_int(key) !== val) {
            syncing = true;
            settings.set_int(key, val);
            syncing = false;
        }
    });

    const sigId = settings.connect(`changed::${key}`, () => {
        if (syncing)
            return;
        const val = settings.get_int(key);
        syncing = true;
        scale.set_value(val);
        valueLabel.set_label(`${val}${suffix}`);
        syncing = false;
    });

    row.connect('destroy', () => {
        try {
            settings.disconnect(sigId);
        } catch {
            // Abaikan
        }
    });

    box.append(scale);
    box.append(valueLabel);
    row.add_suffix(box);
    group.add(row);
    return row;
}

function addComboRow(group, settings, key, title, subtitle, options) {
    const labels = options.map(o => o.label);
    const values = options.map(o => o.value);

    const row = new Adw.ComboRow({
        title,
        subtitle,
        use_markup: false,
        model: Gtk.StringList.new(labels),
    });

    const syncFromSettings = () => {
        const current = settings.get_string(key);
        const idx = values.indexOf(current);
        row.set_selected(idx >= 0 ? idx : 0);
    };

    syncFromSettings();

    row.connect('notify::selected', () => {
        const idx = row.get_selected();
        if (idx >= 0 && idx < values.length && settings.get_string(key) !== values[idx])
            settings.set_string(key, values[idx]);
    });

    const sigId = settings.connect(`changed::${key}`, syncFromSettings);
    row.connect('destroy', () => {
        try {
            settings.disconnect(sigId);
        } catch {
            // Abaikan
        }
    });

    group.add(row);
    return row;
}

function addEntryRow(group, settings, key, title) {
    const row = new Adw.EntryRow({
        title,
        use_markup: false,
        text: settings.get_string(key),
    });
    settings.bind(key, row, 'text', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
    return row;
}

function rgbaToHex(rgba) {
    const toHex = c => Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, '0')
        .toUpperCase();
    return `#${toHex(rgba.red)}${toHex(rgba.green)}${toHex(rgba.blue)}`;
}

function addColorRow(group, settings, key, title, subtitle) {
    const row = new Adw.ActionRow({
        title,
        subtitle,
        use_markup: false,
    });

    const dialog = new Gtk.ColorDialog({with_alpha: false});
    const btn = new Gtk.ColorDialogButton({
        dialog,
        valign: Gtk.Align.CENTER,
    });

    const syncColor = () => {
        const rgba = new Gdk.RGBA();
        if (rgba.parse(settings.get_string(key)))
            btn.set_rgba(rgba);
    };

    syncColor();

    btn.connect('notify::rgba', () => {
        const hex = rgbaToHex(btn.get_rgba());
        if (settings.get_string(key).toUpperCase() !== hex)
            settings.set_string(key, hex);
    });

    const sigId = settings.connect(`changed::${key}`, syncColor);
    row.connect('destroy', () => {
        try {
            settings.disconnect(sigId);
        } catch {
            // Abaikan
        }
    });

    row.add_suffix(btn);
    row.set_activatable_widget(btn);
    group.add(row);
    return row;
}

export default class ArwiPanelPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(680, 740);
        window.set_search_enabled(true);

        this._buildAppearancePage(window, settings);
        this._buildPanelSizePage(window, settings);
        this._buildLayoutPage(window, settings);
        this._buildGlobalMenuPage(window, settings);
        this._buildWidgetsPage(window, settings);
        this._buildAboutPage(window);
    }

    _buildAppearancePage(window, settings) {
        const _ = str => this.gettext(str);
        const page = new Adw.PreferencesPage({
            title: _('Liquid Glass'),
            icon_name: 'applications-graphics-symbolic',
        });

        const presetGroup = createPreferencesGroup(
            _('Liquid Glass Theme (macOS Tahoe & Golden Gate)'),
            _('Customize the visual style of the top bar, dropdown menus, and Control Center live.')
        );

        addComboRow(presetGroup, settings, 'glass-preset', _('Appearance Preset'),
            _('Adaptive automatically follows GNOME dark/light mode'), [
                {value: 'adaptive', label: _('Adaptive (Tahoe Dark / Golden Gate Light)')},
                {value: 'tahoe-dark', label: _('macOS Tahoe / 27 Dark Liquid Glass')},
                {value: 'golden-gate-light', label: _('macOS Golden Gate Light Glass')},
                {value: 'transparent', label: _('Full Transparent (Blends with Wallpaper)')},
                {value: 'frosted', label: _('Frosted Glass (Soft Blur)')},
                {value: 'custom', label: _('Custom Tint Color')},
            ]);

        addSwitchRow(presetGroup, settings, 'enable-panel-styling',
            _('Enable Liquid Glass Styling on Top Panel'),
            _('Controls transparency, sizing, and capsule effects for panel buttons'));

        addSwitchRow(presetGroup, settings, 'enable-popup-glass',
            _('Enable Liquid Glass Styling on Menus & Calendar'),
            _('Applies a clean transparent glass effect to dropdown menus'));

        addSwitchRow(presetGroup, settings, 'enable-control-center-glass',
            _('Enable Control Center Liquid Glass'),
            _('Transforms Quick Settings into macOS Tahoe/Golden Gate glass capsule tiles'));

        addSwitchRow(presetGroup, settings, 'dynamic-panel-opacity',
            _('Dynamic Panel Opacity when Maximized'),
            _('Automatically increases panel background visibility when a window is maximized'));

        page.add(presetGroup);

        const tuningGroup = createPreferencesGroup(_('Glass Effect & Color Tuning'));

        addSliderRow(tuningGroup, settings, 'panel-opacity',
            _('Top Panel Background Opacity'),
            _('0% for full transparency blending with the wallpaper'), 0, 100, 1, '%');

        addSliderRow(tuningGroup, settings, 'glass-opacity',
            _('Popup & Control Center Glass Opacity'),
            _('Adjusts the translucency of dropdown menus and Quick Settings'), 10, 95, 1, '%');

        addSwitchRow(tuningGroup, settings, 'enable-backdrop-blur',
            _('Top Panel Backdrop Blur (Experimental)'),
            _('Enables Shell.BlurEffect behind the top bar (disable if GPU load feels heavy)'));

        addSliderRow(tuningGroup, settings, 'blur-radius',
            _('Backdrop Blur Radius'),
            _('Glass blur intensity when Backdrop Blur is enabled'), 6, 60, 2, 'px');

        addComboRow(tuningGroup, settings, 'accent-color-mode', _('Accent Color'),
            _('Used for active Control Center tiles & menu item highlights'), [
                {value: 'macos-blue', label: _('macOS Liquid Blue')},
                {value: 'system', label: _('Follow GNOME System Accent Color')},
                {value: 'custom', label: _('Custom Color')},
            ]);

        addColorRow(tuningGroup, settings, 'custom-accent-color',
            _('Custom Accent Color'), _('Applies when Accent Color is set to Custom Color'));

        addColorRow(tuningGroup, settings, 'custom-glass-tint',
            _('Base Glass Color (Custom Tint)'), _('Applies when Appearance Preset is set to Custom Tint'));

        page.add(tuningGroup);

        const overviewGroup = createPreferencesGroup(
            _('Overview & App Grid Background'),
            _('Replace the gray background when pressing Super or opening the app grid with a subtly blurred active wallpaper.')
        );

        addSwitchRow(overviewGroup, settings, 'enable-overview-wallpaper',
            _('Blurred Wallpaper in Overview & App Grid'),
            _('Follows the system wallpaper (including light/dark mode & wallpaper changes)'));

        addSliderRow(overviewGroup, settings, 'overview-blur-radius',
            _('Overview Wallpaper Blur Level'),
            _('0 px for sharp without blur; 18–30 px for a smooth subtle blur'), 0, 90, 2, 'px');

        addSliderRow(overviewGroup, settings, 'overview-blur-brightness',
            _('Overview Wallpaper Brightness'),
            _('Slightly dimmed (65–80%) keeps app icons & text easy to read'), 30, 100, 2, '%');

        page.add(overviewGroup);

        const resetGroup = createPreferencesGroup(_('Recovery'));

        const resetRow = new Adw.ActionRow({
            title: _('Reset All Arwi Panel Settings'),
            subtitle: _('Restore all configuration options to their stable default values'),
            use_markup: false,
        });
        const resetBtn = new Gtk.Button({
            label: _('Reset Defaults'),
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetBtn.connect('clicked', () => {
            const schema = settings.settings_schema;
            for (const key of schema.list_keys())
                settings.reset(key);
        });
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
        page.add(resetGroup);

        window.add(page);
    }

    _buildPanelSizePage(window, settings) {
        const _ = str => this.gettext(str);
        const page = new Adw.PreferencesPage({
            title: _('Panel & Size'),
            icon_name: 'preferences-desktop-display-symbolic',
        });

        const geomGroup = createPreferencesGroup(
            _('Top Panel Size & Shape'),
            _('Adjust height, shape (Full-Width, Floating, Islands), and text/icon proportions.')
        );

        addComboRow(geomGroup, settings, 'panel-style', _('Top Panel Shape'),
            _('Full-Width is closest to native macOS; Floating & Islands use floating capsule styling'), [
                {value: 'full', label: _('Full-Width (Native macOS)')},
                {value: 'floating', label: _('Floating Glass Bar')},
                {value: 'islands', label: _('Floating Glass Islands (Left / Center / Right)')},
            ]);

        addSliderRow(geomGroup, settings, 'panel-height',
            _('Top Panel Height'), _('Slim macOS default is around 28–32 px'), 24, 48, 1, 'px');

        addSliderRow(geomGroup, settings, 'panel-font-size',
            _('Panel Font Size'), _('0 = use system theme default size'), 0, 20, 1, 'px');

        addSliderRow(geomGroup, settings, 'panel-icon-size',
            _('Panel Icon Size'), _('Size of symbolic icons in the top bar'), 12, 22, 1, 'px');

        addSliderRow(geomGroup, settings, 'panel-button-padding',
            _('Panel Button Horizontal Padding'), _('Left-right spacing between menu buttons & indicators'), 2, 16, 1, 'px');

        page.add(geomGroup);

        const menuListGroup = createPreferencesGroup(
            _('Panel Dropdown Menu Size'),
            _('Shrink or adjust the menu list size when clicking the System Logo, File/Edit, or other panel icons.')
        );

        addSliderRow(menuListGroup, settings, 'popup-menu-font-size',
            _('Menu List Font Size'), _('Compact default is 12 px; lower down to 9 px if it feels too large'), 9, 18, 1, 'px');

        addSliderRow(menuListGroup, settings, 'popup-menu-item-padding-y',
            _('Item Vertical Padding / Height'), _('Adjusts top-bottom spacing of each menu row (1–14 px)'), 1, 14, 1, 'px');

        addSliderRow(menuListGroup, settings, 'popup-menu-item-padding-x',
            _('Item Horizontal Padding'), _('Adjusts left-right spacing inside each menu row (4–20 px)'), 4, 20, 1, 'px');

        addSliderRow(menuListGroup, settings, 'popup-menu-padding',
            _('Dropdown Menu Container Padding'), _('Adjusts inner edge spacing of the menu box (2–12 px)'), 2, 12, 1, 'px');

        page.add(menuListGroup);

        const dateMenuGroup = createPreferencesGroup(
            _('Calendar & Notifications Size'),
            _('Shrink or adjust the scale of the date, calendar, weather, and notification popup when clicking the clock.')
        );

        addSliderRow(dateMenuGroup, settings, 'datemenu-scale',
            _('Calendar & Notifications Scale'),
            _('Compact default is 75%; slide left (down to 60%) for smaller or 100% for GNOME standard'),
            60, 110, 1, '%');

        addSliderRow(dateMenuGroup, settings, 'notification-banner-scale',
            _('Notification Popup Scale'),
            _('Adjusts the size of incoming notification banners (default 75% compact)'),
            60, 110, 1, '%');

        page.add(dateMenuGroup);

        const floatGroup = createPreferencesGroup(
            _('Floating / Islands Settings'),
            _('Only applies when Top Panel Shape is set to Floating or Islands.')
        );

        addSliderRow(floatGroup, settings, 'panel-margin-top',
            _('Top Margin'), _('Distance of the panel from the top edge of the screen'), 0, 16, 1, 'px');

        addSliderRow(floatGroup, settings, 'panel-margin-x',
            _('Left & Right Margin'), _('Distance of the panel from the side edges of the screen'), 0, 32, 1, 'px');

        addSliderRow(floatGroup, settings, 'panel-border-radius',
            _('Corner Radius (Border Radius)'), _('Corner curvature of the floating panel'), 0, 24, 1, 'px');

        page.add(floatGroup);
        window.add(page);
    }

    _buildLayoutPage(window, settings) {
        const _ = str => this.gettext(str);
        const page = new Adw.PreferencesPage({
            title: _('macOS Layout'),
            icon_name: 'view-grid-symbolic',
        });

        const leftGroup = createPreferencesGroup(
            _('Left Panel Side (Kiwi Replacement)'),
            _('Replace the Activities button with a macOS-style system logo menu in the top-left corner.')
        );

        addSwitchRow(leftGroup, settings, 'hide-activities-button',
            _('Hide Activities Button'),
            _('Removes the default GNOME Activities pill indicator'));

        addSwitchRow(leftGroup, settings, 'enable-system-logo',
            _('Show System Logo Menu on Left'),
            _('Contains About This System, Settings, Arwi Preferences, Sleep, Restart, Shut Down'));

        addComboRow(leftGroup, settings, 'system-logo-style', _('System Logo Icon Style'),
            _('Choose the symbol shown in the top-left corner'), [
                {value: 'arwi', label: _('Apple / macOS Logo (Arwi Default)')},
                {value: 'distro', label: _('Linux Distro Logo')},
                {value: 'gnome', label: _('GNOME Start Icon')},
                {value: 'custom', label: _('Custom Icon (SVG/PNG Path)')},
            ]);

        addEntryRow(leftGroup, settings, 'system-logo-custom-path',
            _('Custom Icon File Path (optional)'));

        page.add(leftGroup);

        const rightGroup = createPreferencesGroup(
            _('Clock, Calendar & Notifications (Frippery Move Clock Replacement)')
        );

        addComboRow(rightGroup, settings, 'clock-position', _('Clock & Date Position'),
            _('macOS places the clock at the far right of the panel'), [
                {value: 'right', label: _('Right (macOS-style)')},
                {value: 'center', label: _('Center (GNOME Default)')},
                {value: 'left', label: _('Left')},
            ]);

        addComboRow(rightGroup, settings, 'notification-position', _('Notification List Position'),
            _('Choose where the notification panel appears relative to the calendar when clicking the clock'), [
                {value: 'below', label: _('Below Calendar (Vertical)')},
                {value: 'above', label: _('Above Calendar (Vertical)')},
                {value: 'left', label: _('Left of Calendar (GNOME Default)')},
                {value: 'right', label: _('Right of Calendar')},
            ]);

        addComboRow(rightGroup, settings, 'notification-banner-position', _('Notification Popup Position'),
            _('Choose where incoming notification banners appear on screen'), [
                {value: 'right', label: _('Right (macOS-style)')},
                {value: 'center', label: _('Center (GNOME Default)')},
                {value: 'left', label: _('Left')},
            ]);

        addSwitchRow(rightGroup, settings, 'clock-format-macos',
            _('macOS-Style Date & Time Format'),
            _('Example: Sat Jun 13  7:10 PM'));

        addSwitchRow(rightGroup, settings, 'clock-use-24h',
            _('Use 24-Hour Format'),
            _('Example: Sat Jun 13  19:10'));

        addSwitchRow(rightGroup, settings, 'clock-show-seconds',
            _('Show Seconds in Clock'),
            _('Updates the clock every second'));

        addEntryRow(rightGroup, settings, 'clock-custom-format',
            _('Custom strftime Format (leave empty for auto, e.g. %a %d %b %H:%M)'));

        addSwitchRow(rightGroup, settings, 'enable-control-center-icon',
            _('macOS Control Center Icon'),
            _('Shows the macOS-style dual toggle icon on the Quick Settings button'));

        addSwitchRow(rightGroup, settings, 'enable-battery-pill',
            _('Capsule Battery Indicator (Golden Gate)'),
            _('Adds a subtle capsule background to the battery percentage in the top bar'));

        page.add(rightGroup);
        window.add(page);
    }

    _buildGlobalMenuPage(window, settings) {
        const _ = str => this.gettext(str);
        const page = new Adw.PreferencesPage({
            title: _('Global Menu'),
            icon_name: 'open-menu-symbolic',
        });

        const menuGroup = createPreferencesGroup(
            _('3-Layer Global Menu'),
            _('Displays the active application menu (File, Edit, View, Window, etc.) in the top bar with DBusMenu, GTK Native/Actions, and adaptive profile support.')
        );

        addSwitchRow(menuGroup, settings, 'enable-global-menu',
            _('Enable Global Menu'),
            _('Disable if you only want Liquid Glass styling & panel widgets'));

        addSwitchRow(menuGroup, settings, 'show-app-name',
            _('Show Active App Name (Bold)'),
            _('Like the bold "Finder" label on the left of the macOS top bar'));

        addSwitchRow(menuGroup, settings, 'enable-fallback-menus',
            _('Enable Per-App Adaptive Menus'),
            _('Shows smart menus for Wayland/GTK4 apps that do not export a menubar'));

        addSwitchRow(menuGroup, settings, 'show-on-desktop',
            _('Show Desktop Menu When No Window Is Focused'),
            _('Displays a Desktop/Finder menu when on an empty desktop'));

        addSwitchRow(menuGroup, settings, 'hide-menu-in-overview',
            _('Hide Global Menu in Overview'),
            _('Keeps GNOME Overview clean and uncluttered'));

        addSpinRow(menuGroup, settings, 'max-menu-items',
            _('Maximum Top-Level Menu Items'),
            _('Limits menu buttons so they do not overlap the center/right area'), 3, 15, 1);

        addSpinRow(menuGroup, settings, 'max-app-name-length',
            _('Maximum App Name Length'),
            _('Number of characters before truncating with "…"'), 10, 36, 1);

        page.add(menuGroup);
        window.add(page);
    }

    _buildWidgetsPage(window, settings) {
        const _ = str => this.gettext(str);
        const page = new Adw.PreferencesPage({
            title: _('Panel Widgets'),
            icon_name: 'utilities-system-monitor-symbolic',
        });

        const tempGroup = createPreferencesGroup(
            _('Hardware Temperature Sensor (Freon Replacement)'),
            _('Reads directly from sysfs hwmon/thermal without external extensions or processes.')
        );

        addSwitchRow(tempGroup, settings, 'enable-temp-widget',
            _('Enable Temperature Sensor Widget'),
            _('Shows CPU/hardware temperature directly in the top bar with a full sensor list in the dropdown'));

        addComboRow(tempGroup, settings, 'temp-unit', _('Temperature Unit'), '', [
            {value: 'celsius', label: _('Celsius (°C)')},
            {value: 'fahrenheit', label: _('Fahrenheit (°F)')},
        ]);

        addSpinRow(tempGroup, settings, 'temp-poll-interval',
            _('Refresh Interval (Seconds)'),
            _('How often the temperature sensors are polled'), 2, 30, 1);

        addSwitchRow(tempGroup, settings, 'temp-show-icon',
            _('Show Thermometer Icon'),
            _('Displays a small icon next to the temperature readout'));

        page.add(tempGroup);

        const searchGroup = createPreferencesGroup(_('Spotlight Search'));

        addSwitchRow(searchGroup, settings, 'enable-search-widget',
            _('Enable Spotlight Search Button'),
            _('Magnifying glass icon on the right side of the top bar to open GNOME quick search'));

        page.add(searchGroup);

        const clipGroup = createPreferencesGroup(
            _('Clipboard History (Clipboard Indicator Replacement)'),
            _('Saves copied text history with quick search directly from the top bar.')
        );

        addSwitchRow(clipGroup, settings, 'enable-clipboard-widget',
            _('Enable Clipboard History Widget'),
            _('Click an item in the dropdown to copy it back to the clipboard'));

        addSpinRow(clipGroup, settings, 'clipboard-max-items',
            _('Maximum History Entries'), '', 5, 50, 1);

        addSpinRow(clipGroup, settings, 'clipboard-preview-length',
            _('Preview Text Length'), _('Maximum number of characters per history entry'), 20, 80, 2);

        page.add(clipGroup);

        const mediaGroup = createPreferencesGroup(_('Media Now Playing (Optional)'));

        addSwitchRow(mediaGroup, settings, 'enable-media-widget',
            _('Enable MPRIS Media Widget'),
            _('Shows the currently playing media title with Play/Pause/Prev/Next controls'));

        page.add(mediaGroup);

        window.add(page);
    }

    _buildAboutPage(window) {
        const _ = str => this.gettext(str);
        const meta = this.metadata ?? {};
        const appName = meta.name || 'Arwi Panel';
        const version = meta['version-name'] || (meta.version !== undefined ? `${meta.version}` : '3.0');
        const uuid = meta.uuid || 'arwi-panel@arwiyah';
        const shellVersions = Array.isArray(meta['shell-version'])
            ? meta['shell-version'].join(', ')
            : '51';

        const page = new Adw.PreferencesPage({
            title: _('About'),
            icon_name: 'help-about-symbolic',
        });

        const headerGroup = new Adw.PreferencesGroup();
        const headerBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            halign: Gtk.Align.CENTER,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 16,
            margin_end: 16,
        });

        let logoIcon = null;
        if (this.path) {
            const logoPath = GLib.build_filenamev([this.path, 'assets', 'arwi-logo-symbolic.svg']);
            const logoFile = Gio.File.new_for_path(logoPath);
            if (logoFile.query_exists(null))
                logoIcon = Gio.FileIcon.new(logoFile);
        }

        const iconImage = logoIcon
            ? new Gtk.Image({gicon: logoIcon, pixel_size: 64})
            : new Gtk.Image({icon_name: 'help-about-symbolic', pixel_size: 64});
        headerBox.append(iconImage);

        headerBox.append(new Gtk.Label({
            label: appName,
            css_classes: ['title-1'],
        }));

        headerBox.append(new Gtk.Label({
            label: _('All-in-One macOS Liquid Glass Suite for GNOME Shell'),
            css_classes: ['dim-label'],
            wrap: true,
            justify: Gtk.Justification.CENTER,
        }));

        headerBox.append(new Gtk.Label({
            label: _('Version %s').replace('%s', version),
            css_classes: ['caption-heading', 'dim-label'],
        }));

        headerGroup.add(headerBox);
        page.add(headerGroup);

        const infoGroup = createPreferencesGroup(_('Extension Information'));

        const infoItems = [
            {title: _('Author'), value: 'Siti Arwiyah, S.Kom'},
            {title: _('License'), value: 'MIT License'},
            {title: _('Version'), value: version},
            {title: _('GNOME Shell'), value: shellVersions},
            {title: _('UUID'), value: uuid},
        ];

        for (const item of infoItems) {
            infoGroup.add(new Adw.ActionRow({
                title: item.title,
                subtitle: item.value,
                use_markup: false,
                subtitle_selectable: true,
                css_classes: ['property'],
            }));
        }

        page.add(infoGroup);

        const licenseGroup = createPreferencesGroup(_('License'));
        const licenseExpander = new Adw.ExpanderRow({
            title: _('MIT License Text'),
            subtitle: 'Copyright (c) 2026 Siti Arwiyah, S.Kom',
            use_markup: false,
        });

        const mitText = [
            'MIT License',
            '',
            'Copyright (c) 2026 Siti Arwiyah, S.Kom',
            '',
            'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:',
            '',
            'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.',
            '',
            'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.',
        ].join('\n');

        const licenseLabel = new Gtk.Label({
            label: mitText,
            wrap: true,
            xalign: 0,
            selectable: true,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 16,
            margin_end: 16,
            css_classes: ['dim-label', 'caption'],
        });

        const licenseRow = new Gtk.ListBoxRow({
            activatable: false,
            selectable: false,
            child: licenseLabel,
        });

        licenseExpander.add_row(licenseRow);
        licenseGroup.add(licenseExpander);
        page.add(licenseGroup);

        window.add(page);
    }
}
