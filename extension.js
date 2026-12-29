import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {GlobalMenuBar} from './menuBar.js';
import {ClipboardWidget} from './modules/clipboardWidget.js';
import {MediaWidget} from './modules/mediaWidget.js';
import {ModuleManager} from './modules/moduleManager.js';
import {OverviewWallpaper} from './modules/overviewWallpaper.js';
import {PanelLayoutManager} from './modules/panelLayout.js';
import {SearchWidget} from './modules/searchWidget.js';
import {TempWidget} from './modules/tempWidget.js';
import {ThemeEngine} from './modules/themeEngine.js';

function readGlobalMenuConfig(settings) {
    return {
        // Saat System Logo aktif di index 0, tempatkan Global Menu tepat di sebelahnya
        positionInLeftBox: settings.get_boolean('enable-system-logo') ? 1 : -1,
        showAppName: settings.get_boolean('show-app-name'),
        enableFallbackMenus: settings.get_boolean('enable-fallback-menus'),
        showOnDesktop: settings.get_boolean('show-on-desktop'),
        hideInOverview: settings.get_boolean('hide-menu-in-overview'),
        maxMenuItems: settings.get_int('max-menu-items'),
        maxAppNameLength: settings.get_int('max-app-name-length'),
    };
}

class GlobalMenuModule {
    constructor(settings) {
        this._settings = settings;
        this._menuBar = null;
    }

    enable() {
        this._menuBar = new GlobalMenuBar(readGlobalMenuConfig(this._settings));
    }

    onSettingsChanged() {
        this._menuBar?.updateConfig(readGlobalMenuConfig(this._settings));
    }

    disable() {
        this._menuBar?.destroy();
        this._menuBar = null;
    }
}

export default class ArwiPanelExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._modules = new ModuleManager(this._settings, this);

        // 1. Mesin Tema Liquid Glass (macOS Tahoe & Golden Gate)
        this._modules.register('theme-engine', {
            factory: settings => new ThemeEngine(settings),
            watchKeys: [
                'glass-preset',
                'enable-panel-styling',
                'enable-popup-glass',
                'enable-control-center-glass',
                'enable-backdrop-blur',
                'blur-radius',
                'enable-overview-wallpaper',
                'panel-opacity',
                'glass-opacity',
                'dynamic-panel-opacity',
                'accent-color-mode',
                'custom-accent-color',
                'custom-glass-tint',
                'panel-height',
                'panel-style',
                'panel-margin-top',
                'panel-margin-x',
                'panel-border-radius',
                'panel-font-size',
                'panel-icon-size',
                'panel-button-padding',
                'popup-menu-font-size',
                'popup-menu-item-padding-y',
                'popup-menu-item-padding-x',
                'popup-menu-padding',
                'datemenu-scale',
                'notification-position',
                'notification-banner-position',
                'notification-banner-scale',
                'enable-battery-pill',
            ],
        });

        // 1b. Wallpaper Blur pada Overview (Super) & Menu Aplikasi (App Grid)
        this._modules.register('overview-wallpaper', {
            enableKey: 'enable-overview-wallpaper',
            factory: settings => new OverviewWallpaper(settings),
            watchKeys: [
                'overview-blur-radius',
                'overview-blur-brightness',
            ],
        });

        // 2. Tata Letak Top Panel ala macOS (Logo Menu, Hide Activities, Pindah Jam, CC Icon)
        this._modules.register('panel-layout', {
            factory: (settings, ext) => new PanelLayoutManager(settings, ext),
            watchKeys: [
                'hide-activities-button',
                'enable-system-logo',
                'system-logo-style',
                'system-logo-custom-path',
                'clock-position',
                'clock-format-macos',
                'clock-use-24h',
                'clock-show-seconds',
                'clock-custom-format',
                'notification-position',
                'notification-banner-position',
                'enable-control-center-icon',
            ],
        });

        const ensureClockAtEnd = () => {
            this._modules?.get('panel-layout')?.ensureClockAtEnd();
        };

        // 3. Global Menu 3-Lapis (DBusMenu + GTK Native/Actions + Profil Adaptif)
        this._modules.register('global-menu', {
            enableKey: 'enable-global-menu',
            factory: settings => new GlobalMenuModule(settings),
            watchKeys: [
                'enable-system-logo',
                'show-app-name',
                'enable-fallback-menus',
                'show-on-desktop',
                'hide-menu-in-overview',
                'max-menu-items',
                'max-app-name-length',
            ],
        });

        // 4. Widget Panel Terintegrasi (Suhu, Clipboard, Media, Spotlight Search)
        this._modules.register('temp-widget', {
            enableKey: 'enable-temp-widget',
            factory: settings => new TempWidget(settings, ensureClockAtEnd),
            watchKeys: [
                'temp-unit',
                'temp-poll-interval',
                'temp-show-icon',
                'temp-selected-sensor',
            ],
        });

        this._modules.register('clipboard-widget', {
            enableKey: 'enable-clipboard-widget',
            factory: settings => new ClipboardWidget(settings, ensureClockAtEnd),
            watchKeys: [
                'clipboard-max-items',
                'clipboard-preview-length',
            ],
        });

        this._modules.register('media-widget', {
            enableKey: 'enable-media-widget',
            factory: settings => new MediaWidget(settings, ensureClockAtEnd),
        });

        this._modules.register('search-widget', {
            enableKey: 'enable-search-widget',
            factory: settings => new SearchWidget(settings, ensureClockAtEnd),
        });

        ensureClockAtEnd();
    }

    disable() {
        this._modules?.destroy();
        this._modules = null;
        this._settings = null;
    }
}
