import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DYNAMIC_CSS_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'arwi-panel']);
const DYNAMIC_CSS_PATH = GLib.build_filenamev([DYNAMIC_CSS_DIR, 'arwi-dynamic.css']);
const BLUR_EFFECT_NAME = 'arwi-liquid-glass-blur';

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function hexToRgb(hex, fallback = {r: 28, g: 30, b: 38}) {
    if (!hex || typeof hex !== 'string')
        return fallback;

    const clean = hex.trim().replace(/^#/, '');
    if (clean.length === 3) {
        const r = Number.parseInt(clean[0] + clean[0], 16);
        const g = Number.parseInt(clean[1] + clean[1], 16);
        const b = Number.parseInt(clean[2] + clean[2], 16);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b))
            return {r, g, b};
    } else if (clean.length >= 6) {
        const r = Number.parseInt(clean.slice(0, 2), 16);
        const g = Number.parseInt(clean.slice(2, 4), 16);
        const b = Number.parseInt(clean.slice(4, 6), 16);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b))
            return {r, g, b};
    }

    return fallback;
}

function rgba({r, g, b}, alpha) {
    return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function darkenRgb({r, g, b}, factor = 0.72) {
    return {
        r: Math.round(clamp(r * factor, 0, 255)),
        g: Math.round(clamp(g * factor, 0, 255)),
        b: Math.round(clamp(b * factor, 0, 255)),
    };
}

/**
 * Mesin tema dinamis Liquid Glass (macOS Tahoe 26 & Golden Gate 27) untuk GNOME Shell 51.
 * Menghasilkan CSS dinamis dan memuatnya lewat St.ThemeContext tanpa memodifikasi
 * file tema sistem, serta membersihkan seluruh perubahan saat disable().
 */
export class ThemeEngine {
    constructor(settings) {
        this._settings = settings;
        this._interfaceSettings = null;
        this._stylesheetFile = null;
        this._loadedFile = null;
        this._attachedTheme = null;
        this._lastCss = null;
        this._applyingStylesheet = false;
        this._themeChangedId = 0;
        this._applyTimerId = 0;
        this._maximizedCheckId = 0;
        this._trackedWindows = new Set();
        this._isMaximized = null;
        this._panelAlive = false;
        this._destroyed = false;
    }

    enable() {
        this._destroyed = false;
        this._panelAlive = Boolean(Main.panel);

        if (Main.panel) {
            Main.panel.connectObject(
                'destroy', () => {
                    this._panelAlive = false;
                },
                this
            );
        }

        try {
            this._interfaceSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.interface',
            });
            this._interfaceSettings.connectObject(
                'changed::color-scheme', () => this._scheduleApply(),
                'changed::accent-color', () => this._scheduleApply(),
                this
            );
        } catch (e) {
            console.warn('[Arwi Panel] Tidak bisa memantau interface color-scheme:', e.message);
        }

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeChangedId = themeContext.connect('changed', () => {
            // Abaikan sinyal 'changed' yang dipicu oleh load/unload stylesheet kita sendiri
            if (this._destroyed || this._applyingStylesheet)
                return;

            const currentTheme = themeContext.get_theme();
            if (currentTheme && currentTheme !== this._attachedTheme) {
                // Re-attach dynamic stylesheet hanya bila instance tema GNOME Shell benar-benar berubah
                this._loadedFile = null;
                this._attachedTheme = null;
                this._lastCss = null;
                this._scheduleApply(50);
            }
        });

        this._connectMaximizeSignals();
        this._applyNow();
    }

    onSettingsChanged(key) {
        if (key === 'dynamic-panel-opacity') {
            this._scheduleMaximizeCheck();
            return;
        }
        if (key === 'enable-backdrop-blur' || key === 'blur-radius') {
            this._updateBackdropBlur();
            return;
        }
        this._scheduleApply(80);
    }

    _connectMaximizeSignals() {
        global.display.connectObject(
            'window-created', (_display, win) => this._trackWindow(win),
            'notify::focus-window', () => this._scheduleMaximizeCheck(),
            this
        );

        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._scheduleMaximizeCheck(),
            this
        );

        Main.overview.connectObject(
            'showing', () => this._updatePanelMaximizedState(false),
            'hiding', () => this._scheduleMaximizeCheck(),
            this
        );

        for (const actor of global.get_window_actors()) {
            if (actor.meta_window)
                this._trackWindow(actor.meta_window);
        }

        this._scheduleMaximizeCheck();
    }

    _trackWindow(win) {
        if (!win || this._trackedWindows.has(win))
            return;

        this._trackedWindows.add(win);
        win.connectObject(
            'notify::maximized-horizontally', () => this._scheduleMaximizeCheck(),
            'notify::maximized-vertically', () => this._scheduleMaximizeCheck(),
            'notify::minimized', () => this._scheduleMaximizeCheck(),
            'unmanaged', () => {
                this._trackedWindows.delete(win);
                this._scheduleMaximizeCheck();
            },
            this
        );
    }

    _scheduleMaximizeCheck() {
        if (this._destroyed || this._maximizedCheckId)
            return;

        this._maximizedCheckId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._maximizedCheckId = 0;
            if (!this._destroyed)
                this._checkMaximized();
            return GLib.SOURCE_REMOVE;
        });
    }

    _checkMaximized() {
        if (Main.overview.visibleTarget || !this._settings.get_boolean('dynamic-panel-opacity')) {
            this._updatePanelMaximizedState(false);
            return;
        }

        const activeWs = global.workspace_manager.get_active_workspace();
        if (!activeWs) {
            this._updatePanelMaximizedState(false);
            return;
        }

        const primaryIndex = Main.layoutManager.primaryIndex;
        const windows = activeWs.list_windows();
        let hasMax = false;

        for (const win of windows) {
            if (
                win.minimized ||
                win.get_monitor() !== primaryIndex ||
                win.window_type === Meta.WindowType.DESKTOP ||
                win.window_type === Meta.WindowType.DOCK
            )
                continue;

            const isMax = Boolean(
                win.maximized_horizontally && win.maximized_vertically
            );
            if (isMax) {
                hasMax = true;
                break;
            }
        }

        this._updatePanelMaximizedState(hasMax);
    }

    _updatePanelMaximizedState(isMaximized) {
        if (this._isMaximized === isMaximized)
            return;

        this._isMaximized = isMaximized;
        if (!this._panelAlive || !Main.panel)
            return;

        try {
            if (isMaximized)
                Main.panel.add_style_class_name('arwi-panel-maximized');
            else
                Main.panel.remove_style_class_name('arwi-panel-maximized');
        } catch {
            this._panelAlive = false;
        }
    }

    _scheduleApply(delayMs = 80) {
        if (this._destroyed)
            return;

        if (this._applyTimerId) {
            GLib.Source.remove(this._applyTimerId);
            this._applyTimerId = 0;
        }

        this._applyTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._applyTimerId = 0;
            if (!this._destroyed)
                this._applyNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isSystemDark() {
        try {
            const scheme = this._interfaceSettings?.get_string('color-scheme') ?? 'prefer-dark';
            return scheme !== 'prefer-light';
        } catch {
            return true;
        }
    }

    _resolvePalette() {
        const preset = this._settings.get_string('glass-preset');
        const panelOpacity = clamp(this._settings.get_int('panel-opacity'), 0, 100) / 100;
        const glassOpacity = clamp(this._settings.get_int('glass-opacity'), 10, 95) / 100;
        const accentMode = this._settings.get_string('accent-color-mode');
        const customAccent = hexToRgb(this._settings.get_string('custom-accent-color'), {
            r: 10, g: 132, b: 255,
        });
        const customTint = hexToRgb(this._settings.get_string('custom-glass-tint'), {
            r: 28, g: 30, b: 38,
        });

        let effectivePreset = preset;
        if (preset === 'adaptive')
            effectivePreset = this._isSystemDark() ? 'tahoe-dark' : 'golden-gate-light';

        let isLight = false;
        let panelBgRgb = {r: 16, g: 18, b: 26};
        let panelAlpha = panelOpacity;
        let panelMaxAlpha = clamp(panelOpacity + 0.38, 0.48, 0.88);
        let glassBgRgb = {r: 18, g: 21, b: 30};
        let glassAlpha = clamp(glassOpacity + 0.12, 0.36, 0.94);
        let popupBgRgb = {r: 13, g: 15, b: 22};
        let popupAlpha = clamp(glassOpacity + 0.20, 0.48, 0.96);
        let tileBgRgb = {r: 255, g: 255, b: 255};
        let tileAlpha = 0.10;
        let tileHoverAlpha = 0.18;
        let fg = '#ffffff';
        let fgMuted = 'rgba(255, 255, 255, 0.72)';
        let panelFg = '#ffffff';
        let panelTextShadow = 'none';
        let shadowAlpha = 0.34;

        switch (effectivePreset) {
        case 'golden-gate-light':
            isLight = true;
            panelBgRgb = {r: 242, g: 247, b: 255};
            panelAlpha = clamp(panelOpacity * 0.85, 0.08, 0.72);
            panelMaxAlpha = clamp(panelAlpha + 0.35, 0.52, 0.88);
            glassBgRgb = {r: 236, g: 244, b: 255};
            glassAlpha = clamp(glassOpacity + 0.08, 0.42, 0.92);
            popupBgRgb = {r: 228, g: 235, b: 246};
            popupAlpha = clamp(glassOpacity + 0.18, 0.58, 0.94);
            tileBgRgb = {r: 255, g: 255, b: 255};
            tileAlpha = 0.36;
            tileHoverAlpha = 0.52;
            fg = '#101828';
            fgMuted = 'rgba(16, 24, 40, 0.70)';
            panelFg = panelAlpha >= 0.42 ? '#101828' : '#ffffff';
            panelTextShadow = 'none';
            shadowAlpha = 0.18;
            break;

        case 'transparent':
            isLight = false;
            panelBgRgb = {r: 12, g: 14, b: 20};
            panelAlpha = 0.0;
            panelMaxAlpha = 0.56;
            glassBgRgb = {r: 16, g: 19, b: 28};
            glassAlpha = clamp(glassOpacity * 0.88, 0.36, 0.82);
            popupBgRgb = {r: 12, g: 14, b: 22};
            popupAlpha = clamp(glassOpacity + 0.14, 0.50, 0.90);
            tileBgRgb = {r: 255, g: 255, b: 255};
            tileAlpha = 0.12;
            tileHoverAlpha = 0.20;
            fg = '#ffffff';
            panelFg = '#ffffff';
            panelTextShadow = 'none';
            shadowAlpha = 0.30;
            break;

        case 'frosted':
            isLight = !this._isSystemDark();
            panelBgRgb = isLight ? {r: 238, g: 242, b: 248} : {r: 32, g: 35, b: 46};
            panelAlpha = clamp(Math.max(panelOpacity, 0.52), 0.52, 0.86);
            panelMaxAlpha = clamp(panelAlpha + 0.18, 0.68, 0.92);
            glassBgRgb = isLight ? {r: 244, g: 247, b: 252} : {r: 22, g: 25, b: 35};
            glassAlpha = clamp(Math.max(glassOpacity, 0.68) + 0.08, 0.74, 0.94);
            popupBgRgb = isLight ? {r: 234, g: 239, b: 247} : {r: 16, g: 18, b: 26};
            popupAlpha = clamp(Math.max(glassOpacity, 0.68) + 0.16, 0.80, 0.96);
            tileBgRgb = {r: 255, g: 255, b: 255};
            tileAlpha = isLight ? 0.50 : 0.13;
            tileHoverAlpha = isLight ? 0.68 : 0.22;
            fg = isLight ? '#121826' : '#ffffff';
            fgMuted = isLight ? 'rgba(18, 24, 38, 0.68)' : 'rgba(255, 255, 255, 0.72)';
            panelFg = fg;
            panelTextShadow = 'none';
            shadowAlpha = isLight ? 0.16 : 0.34;
            break;

        case 'custom': {
            const luminance = (0.299 * customTint.r + 0.587 * customTint.g + 0.114 * customTint.b) / 255;
            isLight = luminance > 0.62;
            panelBgRgb = customTint;
            glassBgRgb = customTint;
            glassAlpha = clamp(glassOpacity + 0.10, 0.36, 0.94);
            popupBgRgb = isLight ? darkenRgb(customTint, 0.95) : darkenRgb(customTint, 0.72);
            popupAlpha = clamp(glassOpacity + 0.18, 0.50, 0.96);
            tileBgRgb = {r: 255, g: 255, b: 255};
            tileAlpha = isLight ? 0.38 : 0.11;
            tileHoverAlpha = isLight ? 0.55 : 0.19;
            fg = isLight ? '#101828' : '#ffffff';
            fgMuted = isLight ? 'rgba(16, 24, 40, 0.70)' : 'rgba(255, 255, 255, 0.72)';
            panelFg = isLight && panelAlpha >= 0.35 ? '#101828' : '#ffffff';
            panelTextShadow = 'none';
            break;
        }

        case 'tahoe-dark':
        default:
            isLight = false;
            panelBgRgb = {r: 14, g: 16, b: 24};
            panelAlpha = panelOpacity;
            panelMaxAlpha = clamp(panelOpacity + 0.42, 0.52, 0.88);
            glassBgRgb = {r: 18, g: 21, b: 30};
            glassAlpha = clamp(glassOpacity + 0.12, 0.36, 0.94);
            popupBgRgb = {r: 13, g: 15, b: 22};
            popupAlpha = clamp(glassOpacity + 0.20, 0.48, 0.96);
            tileBgRgb = {r: 255, g: 255, b: 255};
            tileAlpha = 0.10;
            tileHoverAlpha = 0.18;
            fg = '#f6f8ff';
            fgMuted = 'rgba(246, 248, 255, 0.72)';
            panelFg = '#ffffff';
            panelTextShadow = 'none';
            shadowAlpha = 0.36;
            break;
        }

        let accentCss = '#0A84FF';
        let accentHoverCss = '#3399FF';
        let accentSoftCss = 'rgba(10, 132, 255, 0.76)';
        let accentFg = '#ffffff';

        if (accentMode === 'system') {
            accentCss = '-st-accent-color';
            accentHoverCss = 'st-lighten(-st-accent-color, 6%)';
            accentSoftCss = 'st-transparentize(-st-accent-color, 0.16)';
            accentFg = '-st-accent-fg-color';
        } else if (accentMode === 'custom') {
            accentCss = rgba(customAccent, 0.88);
            accentHoverCss = rgba({
                r: clamp(customAccent.r + 22, 0, 255),
                g: clamp(customAccent.g + 22, 0, 255),
                b: clamp(customAccent.b + 22, 0, 255),
            }, 0.94);
            accentSoftCss = rgba(customAccent, 0.74);
        } else {
            // macos-blue (Liquid Glass Sapphire Blue ala Tahoe/Golden Gate)
            accentCss = isLight ? 'rgba(0, 122, 255, 0.86)' : 'rgba(10, 132, 255, 0.82)';
            accentHoverCss = isLight ? 'rgba(20, 136, 255, 0.92)' : 'rgba(42, 152, 255, 0.90)';
            accentSoftCss = isLight ? 'rgba(0, 122, 255, 0.72)' : 'rgba(10, 132, 255, 0.68)';
        }

        const separatorColor = isLight
            ? 'rgba(16, 24, 40, 0.10)'
            : 'rgba(255, 255, 255, 0.10)';

        const ccSubRgb = isLight
            ? {r: 244, g: 248, b: 255}
            : {r: 24, g: 28, b: 40};

        return {
            isLight,
            panelBg: rgba(panelBgRgb, panelAlpha),
            panelBgMax: rgba(panelBgRgb, panelMaxAlpha),
            glassBg: rgba(glassBgRgb, glassAlpha),
            glassSubBg: rgba(popupBgRgb, clamp(popupAlpha + 0.04, 0.54, 0.96)),
            ccBg: rgba(popupBgRgb, clamp(popupAlpha + 0.04, 0.80, 0.96)),
            ccSubBg: rgba(ccSubRgb, clamp(popupAlpha + 0.08, 0.88, 0.98)),
            popupBg: rgba(popupBgRgb, popupAlpha),
            popupSubBg: isLight ? 'rgba(16, 24, 40, 0.06)' : 'rgba(6, 8, 14, 0.34)',
            tileBg: rgba(tileBgRgb, tileAlpha),
            tileHoverBg: rgba(tileBgRgb, tileHoverAlpha),
            tileActiveBg: accentCss,
            tileActiveHoverBg: accentHoverCss,
            separatorColor,
            panelBtnHover: isLight && panelAlpha >= 0.42
                ? 'rgba(16, 24, 40, 0.10)'
                : 'rgba(255, 255, 255, 0.18)',
            panelBtnActive: isLight && panelAlpha >= 0.42
                ? 'rgba(16, 24, 40, 0.18)'
                : 'rgba(255, 255, 255, 0.28)',
            fg,
            fgMuted,
            panelFg,
            panelTextShadow,
            accentCss,
            accentHoverCss,
            accentSoftCss,
            accentFg,
            shadowAlpha,
        };
    }

    _buildCss() {
        const p = this._resolvePalette();
        const enablePanel = this._settings.get_boolean('enable-panel-styling');
        const enablePopup = this._settings.get_boolean('enable-popup-glass');
        const enableCC = this._settings.get_boolean('enable-control-center-glass');
        const enableOverviewWallpaper = this._settings.get_boolean('enable-overview-wallpaper');
        const enableBatteryPill = this._settings.get_boolean('enable-battery-pill');

        const panelHeight = this._settings.get_int('panel-height');
        const panelStyle = this._settings.get_string('panel-style');
        const marginTop = this._settings.get_int('panel-margin-top');
        const marginX = this._settings.get_int('panel-margin-x');
        const radius = this._settings.get_int('panel-border-radius');
        const fontSize = this._settings.get_int('panel-font-size');
        const iconSize = this._settings.get_int('panel-icon-size');
        const btnPadding = this._settings.get_int('panel-button-padding');

        const menuFontSize = clamp(this._settings.get_int('popup-menu-font-size'), 9, 18);
        const menuPadY = clamp(this._settings.get_int('popup-menu-item-padding-y'), 1, 14);
        const menuPadX = clamp(this._settings.get_int('popup-menu-item-padding-x'), 4, 20);
        const menuPadding = clamp(this._settings.get_int('popup-menu-padding'), 2, 12);
        const menuIconSize = Math.max(10, Math.round(menuFontSize * 1.05));
        const menuItemSpacing = Math.max(3, Math.round(menuPadX * 0.55));
        const menuItemRadius = clamp(Math.round(menuPadY + 5), 6, 12);
        const menuRadius = clamp(menuPadding + 10, 12, 20);
        const sepPadY = Math.max(1, Math.min(3, Math.round(menuPadY * 0.5)));

        // Skala ukuran popup Kalender & Notifikasi (default ringkas 75%)
        const dmScale = clamp(this._settings.get_int('datemenu-scale'), 60, 110);
        const s = dmScale / 100;
        const sc = (base, min = 1) => Math.max(min, Math.round(base * s));

        const dmPopoverPad = sc(6, 2);
        const dmPopoverRadius = sc(20, 12);
        const dmAreaPad = sc(5, 2);
        const dmColSpacing = sc(5, 2);
        const dmSmallGap = sc(4, 2);
        const dmCardMargin = sc(3, 1);
        const dmCardPadY = sc(8, 4);
        const dmCardPadX = sc(11, 6);
        const dmCardRadius = sc(14, 8);

        const dmBaseFont = sc(13.5, 9);
        const dmDayLabelFont = sc(13, 9);
        const dmDateLabelFont = sc(18, 11);
        const dmMonthFont = sc(13.5, 9);
        const dmCalHeadingFont = sc(11.5, 8);
        const dmCalDayFont = sc(13, 9);
        const dmCardTitleFont = sc(13, 9);
        const dmCardBodyFont = sc(13, 9);
        const dmCardSubFont = sc(11.5, 8);

        const dmTodayPadY = sc(6, 2);
        const dmTodayPadX = sc(8, 4);
        const dmMonthPadY = sc(5, 2);
        const dmPagerSize = sc(28, 18);
        const dmPagerIcon = sc(14, 10);
        const dmDaySize = sc(35, 21);
        const dmDayMargin = sc(2, 1);
        const dmHeadingPadY = sc(3, 1);
        const dmHeadingPadX = sc(4, 1);
        const dmCalGridWidth = 7 * (dmDaySize + dmDayMargin * 2);
        const dmMonthLabelWidth = Math.max(84, dmCalGridWidth - dmPagerSize * 2 - 8);

        const dmWeatherColGap = sc(10, 4);
        const dmWeatherTimePadY = sc(4, 1);
        const dmWeatherIcon = sc(25, 14);
        const dmWeatherIconMargin = sc(3, 1);

        const dmNotifWidthVert = Math.max(204, dmCalGridWidth + 16);
        const dmNotifWidthHoriz = Math.max(204, sc(320, 204));
        const dmNotifMinH = sc(68, 42);
        const dmNotifMaxH = sc(240, 130);
        const dmNotifGap = sc(6, 3);
        const dmPlaceholderPadY = sc(8, 4);
        const dmPlaceholderIcon = sc(34, 20);
        const dmVfadeOffset = sc(44, 20);
        const dmMsgPad = sc(5, 3);
        const dmMsgBoxPad = sc(5, 2);
        const dmMsgMarginBottom = sc(8, 4);
        const dmMsgSourceIcon = sc(14, 10);
        const dmMsgHeaderMinH = sc(18, 12);
        const dmMsgCtrlBtnPad = sc(4, 2);
        const dmMsgIcon = sc(38, 24);
        const dmMsgThemedIcon = sc(15, 11);
        const dmMediaThemedIcon = sc(26, 18);
        const dmMediaCtrlPadX = sc(10, 4);
        const dmMediaCtrlIcon = sc(15, 11);
        const dmControlsPadY = sc(5, 2);
        const dmControlsPadX = sc(4, 2);
        const dmClearPadY = sc(3, 1);
        const dmClearPadX = sc(12, 6);

        // Skala & posisi popup notifikasi masuk (.notification-banner) — default ringkas 75% di kanan
        const nbScale = clamp(this._settings.get_int('notification-banner-scale'), 60, 110);
        const nbPos = this._settings.get_string('notification-banner-position');
        const nbS = nbScale / 100;
        const nsc = (base, min = 1) => Math.max(min, Math.round(base * nbS));

        const nbWidth = nsc(380, 230);
        const nbMinHeight = nsc(46, 32);
        const nbPad = nsc(6, 3);
        const nbRadius = nsc(17, 10);
        const nbGap = nsc(5, 2);
        const nbMarginTop = nsc(8, 4);
        const nbMarginX = nsc(12, 6);
        const nbBoxPad = nsc(5, 2);
        const nbHeaderMinH = nsc(18, 12);
        const nbSourceIcon = nsc(15, 10);
        const nbHeaderFont = nsc(13, 9);
        const nbTitleFont = nsc(16, 10);
        const nbBodyFont = nsc(14.5, 9);
        const nbIcon = nsc(38, 22);
        const nbThemedIcon = nsc(17, 11);
        const nbCloseBtnPad = nsc(4, 2);
        const nbCloseIcon = nsc(15, 10);
        const nbActionPad = nsc(4, 2);
        const nbActionBtnPadY = nsc(4, 2);
        const nbActionBtnPadX = nsc(12, 6);
        const nbActionBtnRadius = Math.max(6, Math.round(nbRadius * 0.6));

        let nbMargin = `${nbMarginTop}px ${nbMarginX}px ${nbGap}px ${nbGap}px`;
        if (nbPos === 'left')
            nbMargin = `${nbMarginTop}px ${nbGap}px ${nbGap}px ${nbMarginX}px`;
        else if (nbPos === 'center')
            nbMargin = `${nbMarginTop}px ${nbGap}px ${nbGap}px ${nbGap}px`;

        const chunks = [
            '/* Auto-generated by Arwi Panel ThemeEngine (Liquid Glass Tahoe/Golden Gate) */',
            `
/* Hilangkan seluruh efek shadow di belakang font & ikon agar teks bersih */
StLabel,
#panel,
#panel StLabel,
#panel .panel-button,
#panel .panel-button StLabel,
#panel .panel-button.clock-display,
#panel .panel-button.clock-display .clock,
.popup-menu,
.popup-menu StLabel,
.popup-menu-item,
.popup-menu-item StLabel,
.quick-settings,
.quick-settings StLabel,
.datemenu-popover,
.datemenu-popover StLabel,
.notification-banner,
.notification-banner StLabel,
.calendar StLabel,
#overviewGroup StLabel,
.overview-tile StLabel,
.overview-icon StLabel {
    text-shadow: none !important;
}

#panel StIcon,
.popup-menu StIcon,
.quick-settings StIcon,
.datemenu-popover StIcon,
.notification-banner StIcon {
    icon-shadow: none !important;
}
`,
        ];

        if (enableOverviewWallpaper) {
            chunks.push(`
#overviewGroup {
    background-color: transparent;
}
`);
        }

        if (enablePanel) {
            const fontRule = fontSize > 0 ? `font-size: ${fontSize}px;` : '';
            const panelHeightCss = `height: ${panelHeight}px;`;

            if (panelStyle === 'floating') {
                chunks.push(`
#panel {
    ${panelHeightCss}
    ${fontRule}
    margin-top: ${marginTop}px;
    margin-left: ${marginX}px;
    margin-right: ${marginX}px;
    border-radius: ${radius}px;
    background-color: ${p.panelBg};
    color: ${p.panelFg};
    border: none;
    box-shadow: 0 4px 16px 0 rgba(0, 0, 0, ${(p.shadowAlpha * 0.65).toFixed(2)});
    transition-duration: 180ms;
}
#panel.arwi-panel-maximized {
    margin: 0;
    border-radius: 0;
    border: none;
    box-shadow: none;
    background-color: ${p.panelBgMax};
}
`);
            } else if (panelStyle === 'islands') {
                chunks.push(`
#panel {
    ${panelHeightCss}
    ${fontRule}
    margin-top: ${marginTop}px;
    margin-left: ${marginX}px;
    margin-right: ${marginX}px;
    background-color: transparent;
    border: none;
    box-shadow: none;
    color: ${p.panelFg};
    transition-duration: 180ms;
}
#panel #panelLeft,
#panel #panelCenter,
#panel #panelRight {
    background-color: ${p.panelBg};
    border-radius: ${radius}px;
    border: none;
    box-shadow: 0 4px 14px 0 rgba(0, 0, 0, ${(p.shadowAlpha * 0.55).toFixed(2)});
    padding: 0 4px;
}
#panel.arwi-panel-maximized #panelLeft,
#panel.arwi-panel-maximized #panelCenter,
#panel.arwi-panel-maximized #panelRight {
    background-color: ${p.panelBgMax};
}
`);
            } else {
                // Full-width macOS Tahoe / Golden Gate top bar (bersih tanpa border)
                chunks.push(`
#panel {
    ${panelHeightCss}
    ${fontRule}
    background-color: ${p.panelBg};
    color: ${p.panelFg};
    border: none;
    box-shadow: none;
    transition-duration: 180ms;
}
#panel.arwi-panel-maximized {
    background-color: ${p.panelBgMax};
    border: none;
    box-shadow: none;
}
`);
            }

            chunks.push(`
#panel:overview {
    background-color: transparent;
    border: none;
    box-shadow: none;
}

#panel .panel-button {
    color: ${p.panelFg};
    text-shadow: none;
    icon-shadow: none;
    border-radius: 999px;
    border: none;
    -natural-hpadding: ${btnPadding}px;
    -minimum-hpadding: ${Math.max(2, btnPadding - 3)}px;
    margin: 1px 0;
    transition-duration: 140ms;
}

#panel .panel-button StLabel,
#panel .panel-button.clock-display,
#panel .panel-button.clock-display .clock {
    text-shadow: none;
    border: none;
}

#panel .panel-button:hover,
#panel .panel-button:focus {
    box-shadow: inset 0 0 0 100px ${p.panelBtnHover};
    border: none;
}

#panel .panel-button:active,
#panel .panel-button:checked {
    box-shadow: inset 0 0 0 100px ${p.panelBtnActive};
    border: none;
}

#panel .panel-button .system-status-icon,
#panel .panel-button StIcon,
#panel .arwi-cc-icon {
    icon-size: ${iconSize}px;
    icon-shadow: none;
    border: none;
    box-shadow: none;
}

#panel .clock-display {
    font-weight: 600;
    font-feature-settings: "tnum";
}
`);
        }

        if (enableBatteryPill) {
            chunks.push(`
#panel .power-status {
    background-color: ${p.panelBtnHover};
    border: none;
    border-radius: 999px;
    padding: 0 7px;
    margin: 2px 3px;
}
#panel .power-status StLabel {
    font-size: 0.88em;
    font-weight: 700;
    font-feature-settings: "tnum";
    text-shadow: none;
}
`);
        }

        // Ukuran List Menu Panel (Dropdown Global Menu, Logo Sistem, Widget) — selalu aktif
        chunks.push(`
.popup-menu-boxpointer,
.candidate-popup-boxpointer,
.popup-menu,
.popup-menu-content,
.candidate-popup-content,
.popup-sub-menu,
.datemenu-popover,
.quick-settings,
.quick-toggle-menu,
.quick-toggle-menu:focus {
    box-shadow: none !important;
}

.popup-menu-content,
.candidate-popup-content {
    padding: ${menuPadding}px;
    border-radius: ${menuRadius}px;
    box-shadow: none !important;
}

.popup-menu StLabel {
    text-shadow: none;
}

.popup-menu-item,
.popup-sub-menu .popup-menu-item {
    font-size: ${menuFontSize}px;
    padding-top: ${menuPadY}px;
    padding-bottom: ${menuPadY}px;
    padding-left: ${menuPadX}px;
    padding-right: ${menuPadX}px;
    spacing: ${menuItemSpacing}px;
    border-radius: ${menuItemRadius}px;
    border: none;
    text-shadow: none;
}

.popup-ornamented-menu-item:ltr {
    padding-left: ${Math.max(4, menuPadX - 2)}px;
}

.popup-ornamented-menu-item:rtl {
    padding-right: ${Math.max(4, menuPadX - 2)}px;
}

.popup-separator-menu-item {
    padding-top: ${sepPadY}px;
    padding-bottom: ${sepPadY}px;
    padding-left: ${menuPadX}px;
    padding-right: ${menuPadX}px;
}

.popup-menu-icon,
.popup-menu-arrow {
    icon-size: ${menuIconSize}px;
    icon-shadow: none;
}

.popup-menu-ornament {
    icon-size: ${menuIconSize}px !important;
    width: ${menuIconSize}px;
}

.arwi-menu-shortcut {
    font-size: ${Math.max(8, menuFontSize - 1)}px;
    padding-left: ${Math.max(12, menuPadX + 8)}px;
}

.arwi-system-header-title {
    font-size: ${menuFontSize + 1}px;
}

.arwi-system-header-subtitle {
    font-size: ${Math.max(8, menuFontSize - 2)}px;
}

/* Pertahankan padding nyaman untuk Quick Settings agar tidak ikut mengecil */
.quick-settings {
    padding: 16px;
    border-radius: 28px;
}

/* Tata Letak & Ukuran Ringkas Kalender & Daftar Notifikasi */
.popup-menu-content.datemenu-popover,
.datemenu-popover {
    padding: ${dmPopoverPad}px;
    border-radius: ${dmPopoverRadius}px;
}

#calendarArea {
    padding: ${dmAreaPad}px;
    font-size: ${dmBaseFont}px;
}

#calendarArea .datemenu-calendar-column {
    spacing: ${dmColSpacing}px;
}

#calendarArea .datemenu-calendar-column .datemenu-displays-box {
    spacing: ${dmColSpacing}px;
}

#calendarArea .datemenu-today-button {
    padding: ${dmTodayPadY}px ${dmTodayPadX}px;
    margin: ${dmCardMargin}px;
    border-radius: ${dmCardRadius}px;
}

#calendarArea .datemenu-today-button .day-label {
    font-size: ${dmDayLabelFont}px;
}

#calendarArea .datemenu-today-button .date-label {
    font-size: ${dmDateLabelFont}px;
}

#calendarArea .calendar {
    margin: ${dmCardMargin}px;
    padding: 0;
}

#calendarArea .calendar .calendar-month-header .calendar-change-month-back StIcon,
#calendarArea .calendar .calendar-month-header .calendar-change-month-forward StIcon {
    icon-size: ${dmPagerIcon}px;
}

#calendarArea .calendar .calendar-month-header .calendar-month-label {
    font-size: ${dmMonthFont}px;
    padding: ${dmMonthPadY}px 0;
    width: ${dmMonthLabelWidth}px;
}

#calendarArea .calendar .calendar-month-header .pager-button {
    height: ${dmPagerSize}px;
    width: ${dmPagerSize}px;
    min-height: 0;
    padding: 0;
}

#calendarArea .calendar .calendar-day-heading {
    font-size: ${dmCalHeadingFont}px;
    margin: ${dmDayMargin}px;
    padding: ${dmHeadingPadY}px ${dmHeadingPadX}px;
}

#calendarArea .calendar .calendar-day {
    font-size: ${dmCalDayFont}px;
    width: ${dmDaySize}px;
    height: ${dmDaySize}px;
    margin: ${dmDayMargin}px;
    padding: 0;
}

#calendarArea .calendar .calendar-week-number {
    font-size: ${dmCalHeadingFont}px;
    margin: ${dmDayMargin}px;
    padding: 0 ${dmHeadingPadX}px;
}

#calendarArea .events-button,
#calendarArea .world-clocks-button,
#calendarArea .weather-button {
    padding: ${dmCardPadY}px ${dmCardPadX}px;
    margin: ${dmCardMargin}px;
    border-radius: ${dmCardRadius}px;
}

#calendarArea .events-button .events-box .events-title,
#calendarArea .world-clocks-button .world-clocks-header,
#calendarArea .weather-button .weather-box .weather-header-box .weather-header {
    font-size: ${dmCardTitleFont}px;
}

#calendarArea .events-button .events-box .events-title {
    padding-bottom: ${dmSmallGap}px;
}

#calendarArea .events-button .events-box .events-list,
#calendarArea .events-button .events-box .events-list .event-box {
    spacing: ${dmSmallGap}px;
}

#calendarArea .events-button .events-box .events-list .event-box .event-summary,
#calendarArea .events-button .events-box .events-list .event-placeholder,
#calendarArea .world-clocks-button .world-clocks-grid .world-clocks-time,
#calendarArea .weather-button .weather-box .weather-grid .weather-forecast-temp {
    font-size: ${dmCardBodyFont}px;
}

#calendarArea .events-button .events-box .events-list .event-box .event-time,
#calendarArea .world-clocks-button .world-clocks-grid .world-clocks-timezone,
#calendarArea .weather-button .weather-box .weather-grid .weather-forecast-time {
    font-size: ${dmCardSubFont}px;
}

#calendarArea .world-clocks-button .world-clocks-grid {
    spacing-rows: ${dmSmallGap}px;
    spacing-columns: ${dmWeatherColGap}px;
}

#calendarArea .weather-button .weather-box,
#calendarArea .weather-button .weather-box .weather-header-box {
    spacing: ${dmSmallGap}px;
}

#calendarArea .weather-button .weather-box .weather-grid {
    spacing-rows: ${dmSmallGap}px;
    spacing-columns: ${dmWeatherColGap}px;
}

#calendarArea .weather-button .weather-box .weather-grid .weather-forecast-time {
    padding-top: ${dmWeatherTimePadY}px;
    padding-bottom: ${dmWeatherTimePadY}px;
}

#calendarArea .weather-button .weather-box .weather-grid .weather-forecast-icon {
    icon-size: ${dmWeatherIcon}px;
    margin-bottom: ${dmWeatherIconMargin}px;
}

.message-list,
.message-list:ltr,
.message-list:rtl {
    border: none;
}

#calendarArea .message-list {
    width: ${dmNotifWidthHoriz}px;
}

#calendarArea.arwi-notif-below .datemenu-calendar-column,
#calendarArea.arwi-notif-above .datemenu-calendar-column {
    margin-left: 0;
    margin-right: 0;
}

#calendarArea.arwi-notif-below .message-list,
#calendarArea.arwi-notif-above .message-list {
    width: ${dmNotifWidthVert}px;
    min-height: ${dmNotifMinH}px;
    max-height: ${dmNotifMaxH}px;
    margin-left: 0;
    margin-right: 0;
    padding-left: 0;
    padding-right: 0;
    border: none;
}

#calendarArea.arwi-notif-below .message-list {
    margin-top: ${dmNotifGap}px;
    padding-top: ${dmSmallGap}px;
}

#calendarArea.arwi-notif-above .message-list {
    margin-bottom: ${dmNotifGap}px;
    padding-bottom: ${dmSmallGap}px;
}

#calendarArea .message-list .message-list-placeholder {
    padding: ${dmPlaceholderPadY}px 0;
    font-size: ${dmCardTitleFont}px;
}

#calendarArea .message-list .message-list-placeholder > StIcon {
    icon-size: ${dmPlaceholderIcon}px;
    margin-bottom: ${dmSmallGap}px;
}

#calendarArea .message-view {
    -st-vfade-offset: ${dmVfadeOffset}px;
}

#calendarArea .message-view .message {
    margin-bottom: ${dmMsgMarginBottom}px !important;
    border-radius: ${dmCardRadius}px;
}

#calendarArea.arwi-notif-below .message-view:ltr,
#calendarArea.arwi-notif-above .message-view:ltr {
    margin-right: 0;
}

#calendarArea.arwi-notif-below .message-view:rtl,
#calendarArea.arwi-notif-above .message-view:rtl {
    margin-left: 0;
}

#calendarArea .message-list-controls {
    padding: ${dmControlsPadY}px ${dmControlsPadX}px ${Math.max(1, dmControlsPadY - 2)}px ${dmControlsPadX}px;
    spacing: ${dmSmallGap}px;
    font-size: ${dmCardTitleFont}px;
}

#calendarArea .message-list-controls .message-list-clear-button {
    font-size: ${dmCardBodyFont}px;
    min-height: 0;
    padding: ${dmClearPadY}px ${dmClearPadX}px;
}

#calendarArea .message-notification-group {
    spacing: ${dmMsgMarginBottom}px;
}

#calendarArea .message-notification-group .message-group-header {
    padding: ${dmSmallGap}px;
}

#calendarArea .message-notification-group .message-group-header .message-group-title {
    font-size: ${dmCardTitleFont}px;
}

#calendarArea .message-notification-group .message-collapse-button {
    padding: ${dmMsgCtrlBtnPad}px !important;
    min-height: 0;
}

#calendarArea .message {
    padding: ${dmMsgPad}px;
    border-radius: ${dmCardRadius}px;
}

#calendarArea .message .message-header {
    spacing: ${dmSmallGap}px;
    padding: 0 ${dmSmallGap}px;
}

#calendarArea .message .message-header .message-source-icon {
    icon-size: ${dmMsgSourceIcon}px;
}

#calendarArea .message .message-header .message-header-content {
    spacing: ${dmSmallGap}px;
    min-height: ${dmMsgHeaderMinH}px;
    padding-bottom: ${dmSmallGap}px;
    font-size: ${dmCardSubFont}px;
}

#calendarArea .message .message-header .message-header-content .message-source-title,
#calendarArea .message .message-header .message-header-content .event-time {
    font-size: ${dmCardSubFont}px;
}

#calendarArea .message .message-header .message-expand-button,
#calendarArea .message .message-header .message-close-button {
    padding: ${dmMsgCtrlBtnPad}px;
    min-height: 0;
    margin: 1px;
}

#calendarArea .message .message-header .message-expand-button StIcon,
#calendarArea .message .message-header .message-close-button StIcon {
    icon-size: ${dmMsgSourceIcon}px;
}

#calendarArea .message .message-box {
    padding: ${dmMsgBoxPad}px;
    spacing: ${dmSmallGap}px;
}

#calendarArea .message .message-box:first-child {
    margin-top: ${dmMsgBoxPad}px;
}

#calendarArea .message .message-box .message-icon {
    icon-size: ${dmMsgIcon}px;
}

#calendarArea .message .message-box .message-icon:ltr {
    margin-right: ${dmSmallGap}px;
}

#calendarArea .message .message-box .message-icon:rtl {
    margin-left: ${dmSmallGap}px;
}

#calendarArea .message .message-box .message-icon.message-themed-icon {
    icon-size: ${dmMsgThemedIcon}px;
    min-width: ${dmMsgIcon}px;
    min-height: ${dmMsgIcon}px;
}

#calendarArea .media-message .message-icon.message-themed-icon {
    icon-size: ${dmMediaThemedIcon}px !important;
}

#calendarArea .message .message-box .message-content {
    spacing: ${Math.max(1, dmSmallGap - 1)}px;
}

#calendarArea .message .message-box .message-content .message-title {
    font-size: ${dmCardTitleFont}px;
}

#calendarArea .message .message-box .message-content .message-body {
    font-size: ${dmCardBodyFont}px;
}

#calendarArea .message .message-action-bin {
    padding: ${dmSmallGap}px;
    spacing: ${dmSmallGap}px;
}

#calendarArea .message-media-control {
    padding: 0 ${dmMediaCtrlPadX}px;
    border-radius: ${Math.max(5, Math.round(dmCardRadius * 0.65))}px;
}

#calendarArea .message-media-control StIcon {
    icon-size: ${dmMediaCtrlIcon}px;
}

#calendarArea.arwi-notif-right .datemenu-calendar-column:ltr {
    margin-left: 0;
    margin-right: ${dmColSpacing}px;
}

#calendarArea.arwi-notif-right .message-list:ltr {
    margin-left: ${dmSmallGap}px;
    margin-right: 0;
    padding-left: ${dmColSpacing}px;
    padding-right: 0;
}

/* Ukuran Ringkas Popup Notifikasi Masuk (.notification-banner) */
.message.notification-banner {
    width: ${nbWidth}px;
    min-height: ${nbMinHeight}px;
    padding: ${nbPad}px;
    margin: ${nbMargin};
    border-radius: ${nbRadius}px;
    font-size: ${nbBodyFont}px;
}

.message.notification-banner .message-header {
    spacing: ${nbGap}px;
    padding: 0 ${nbGap}px;
}

.message.notification-banner .message-header .message-source-icon {
    icon-size: ${nbSourceIcon}px;
}

.message.notification-banner .message-header .message-header-content {
    spacing: ${nbGap}px;
    min-height: ${nbHeaderMinH}px;
    padding-bottom: ${Math.max(1, nbGap - 1)}px;
    font-size: ${nbHeaderFont}px;
}

.message.notification-banner .message-header .message-header-content .message-source-title,
.message.notification-banner .message-header .message-header-content .event-time {
    font-size: ${nbHeaderFont}px;
}

.message.notification-banner .message-header .message-expand-button,
.message.notification-banner .message-header .message-close-button {
    padding: ${nbCloseBtnPad}px;
    margin: 1px;
    min-height: 0;
    min-width: 0;
}

.message.notification-banner .message-header .message-expand-button StIcon,
.message.notification-banner .message-header .message-close-button StIcon {
    icon-size: ${nbCloseIcon}px;
}

.message.notification-banner .message-box {
    padding: ${nbBoxPad}px;
    spacing: ${nbGap}px;
}

.message.notification-banner .message-box:first-child {
    margin-top: ${nbBoxPad}px;
}

.message.notification-banner .message-box .message-icon {
    icon-size: ${nbIcon}px;
}

.message.notification-banner .message-box .message-icon:ltr {
    margin-right: ${nbGap}px;
}

.message.notification-banner .message-box .message-icon:rtl {
    margin-left: ${nbGap}px;
}

.message.notification-banner .message-box .message-icon.message-themed-icon {
    icon-size: ${nbThemedIcon}px;
    min-width: ${nbIcon}px;
    min-height: ${nbIcon}px;
}

.message.notification-banner .message-box .message-content {
    spacing: ${Math.max(1, nbGap - 2)}px;
}

.message.notification-banner .message-box .message-content .message-title {
    font-size: ${nbTitleFont}px;
}

.message.notification-banner .message-box .message-content .message-body {
    font-size: ${nbBodyFont}px;
}

.message.notification-banner .message-action-bin {
    padding: ${nbActionPad}px;
    spacing: ${nbGap}px;
}

.message.notification-banner .message-action-bin .notification-button {
    font-size: ${nbBodyFont}px;
    padding: ${nbActionBtnPadY}px ${nbActionBtnPadX}px;
    border-radius: ${nbActionBtnRadius}px;
    min-height: 0;
}
`);

        if (enablePopup) {
            chunks.push(`
.popup-menu-boxpointer,
.candidate-popup-boxpointer {
    -arrow-rise: 6px;
    -arrow-border-radius: ${menuRadius}px;
    box-shadow: none !important;
}

.popup-menu {
    color: ${p.fg};
    text-shadow: none;
    box-shadow: none !important;
}

.popup-menu-content,
.candidate-popup-content {
    background-color: ${p.popupBg};
    color: ${p.fg};
    border: none;
    box-shadow: none !important;
}

.popup-menu-item,
.popup-sub-menu .popup-menu-item {
    color: ${p.fg};
    border: none;
    box-shadow: none;
    text-shadow: none;
    transition-duration: 100ms;
}

.popup-menu-item:hover,
.popup-menu-item:selected,
.popup-menu-item:focus,
.popup-sub-menu .popup-menu-item:hover,
.popup-sub-menu .popup-menu-item:selected,
.popup-sub-menu .popup-menu-item:focus {
    color: ${p.accentFg};
    background-color: ${p.accentSoftCss};
    box-shadow: none;
    border: none;
}

.popup-menu-item:active,
.popup-sub-menu .popup-menu-item:active {
    color: ${p.accentFg};
    background-color: ${p.accentCss};
    box-shadow: none;
    border: none;
}

.popup-menu-item:insensitive,
.popup-sub-menu .popup-menu-item:insensitive {
    color: ${p.fgMuted};
}

.popup-sub-menu {
    background-color: ${p.popupSubBg};
    border-radius: 0 0 ${menuItemRadius}px ${menuItemRadius}px;
    border: none;
    box-shadow: none;
}

.popup-separator-menu-item .popup-separator-menu-item-separator {
    background-color: ${p.separatorColor};
    height: 1px;
    margin: 2px 6px;
}

/* Calendar / Notification popover Liquid Glass (tanpa border & tanpa text-shadow) */
.datemenu-popover,
.datemenu-popover StLabel,
.calendar,
.calendar StLabel,
.datemenu-today-button,
.datemenu-today-button StLabel {
    text-shadow: none;
}

.popup-menu-content.datemenu-popover,
.datemenu-popover {
    background-color: ${p.popupBg};
    color: ${p.fg};
    border: none;
    border-radius: ${dmPopoverRadius}px;
    box-shadow: none;
}

.message,
.world-clocks-button,
.weather-button,
.events-button {
    background-color: ${p.tileBg};
    color: ${p.fg};
    border: none;
    border-radius: ${dmCardRadius}px;
    box-shadow: none;
}

.calendar,
.datemenu-today-button {
    border: none !important;
    box-shadow: none;
}

.message:hover,
.world-clocks-button:hover,
.weather-button:hover,
.events-button:hover {
    background-color: ${p.tileHoverBg};
    border: none;
}

/* Popup Notifikasi Masuk (.notification-banner) Liquid Glass */
.message.notification-banner {
    background-color: ${p.popupBg};
    color: ${p.fg};
    border: none;
    border-radius: ${nbRadius}px;
    box-shadow: 0 4px 16px 0 rgba(0, 0, 0, ${(p.shadowAlpha * 0.55).toFixed(2)});
}

.message.notification-banner:hover {
    background-color: ${p.glassSubBg};
    border: none;
}

.message.notification-banner .message-header,
.message.notification-banner .message-header .message-header-content .event-time {
    color: ${p.fgMuted};
}

.message.notification-banner .message-header .message-close-button,
.message.notification-banner .message-header .message-expand-button,
.message.notification-banner .message-action-bin .notification-button {
    background-color: ${p.tileBg};
    color: ${p.fg};
    border: none;
    box-shadow: none;
}

.message.notification-banner .message-header .message-close-button:hover,
.message.notification-banner .message-header .message-expand-button:hover,
.message.notification-banner .message-action-bin .notification-button:hover {
    background-color: ${p.tileHoverBg};
    color: ${p.fg};
}
`);
        }

        if (enableCC) {
            chunks.push(`
/* Liquid Glass Control Center (bersih tanpa border & tanpa bayangan) */
.popup-menu-content.quick-settings,
.quick-settings {
    background-color: ${p.ccBg} !important;
    background-image: none !important;
    background-gradient-direction: none !important;
    border-image: none !important;
    color: ${p.fg};
    border-radius: 28px !important;
    padding: 16px !important;
    border: none !important;
    text-shadow: none;
    box-shadow: none !important;
}

.quick-settings StLabel {
    text-shadow: none;
}

.quick-settings StIcon {
    icon-shadow: none;
}

.quick-settings-grid {
    spacing-rows: 10px;
    spacing-columns: 10px;
}

.quick-toggle,
.quick-toggle-has-menu {
    border-radius: 999px;
    border: none;
    background-color: ${p.tileBg};
    color: ${p.fg};
    box-shadow: none;
    transition-duration: 140ms;
}

.quick-toggle:focus,
.quick-toggle-has-menu .quick-toggle:focus,
.quick-toggle-has-menu .quick-toggle-menu-button:focus,
.quick-settings .icon-button:focus,
.quick-settings .button:focus {
    box-shadow: none !important;
    border: none;
}

.quick-toggle-has-menu .quick-toggle,
.quick-toggle-has-menu .quick-toggle-menu-button {
    background-color: transparent;
    border: none;
    box-shadow: none;
    color: ${p.fg};
}

.quick-toggle:hover,
.quick-toggle-has-menu .quick-toggle:hover,
.quick-toggle-has-menu .quick-toggle-menu-button:hover {
    background-color: ${p.tileHoverBg};
}

.quick-toggle:checked,
.quick-toggle-has-menu .quick-toggle:checked,
.quick-toggle-has-menu .quick-toggle-menu-button:checked {
    background-color: ${p.tileActiveBg};
    color: ${p.accentFg};
    box-shadow: none;
}

.quick-toggle:checked:hover,
.quick-toggle-has-menu .quick-toggle:checked:hover,
.quick-toggle-has-menu .quick-toggle-menu-button:checked:hover {
    background-color: ${p.tileActiveHoverBg};
}

.quick-toggle-has-menu .quick-toggle-separator {
    background-color: ${p.separatorColor};
}

/* Display & Sound Liquid Glass Sliders */
.quick-slider {
    background-color: ${p.tileBg};
    border: none;
    border-radius: 999px;
    padding: 4px 10px;
    box-shadow: none;
}

.quick-slider .icon-button {
    color: ${p.fg};
    background-color: transparent;
    border: none;
    border-radius: 999px;
}

.quick-slider .icon-button:hover {
    background-color: ${p.tileHoverBg};
}

.quick-slider .slider {
    -barlevel-height: 6px;
    -barlevel-background-color: ${p.isLight ? 'rgba(16, 24, 40, 0.16)' : 'rgba(255, 255, 255, 0.22)'};
    -barlevel-active-background-color: ${p.isLight ? p.accentCss : '#ffffff'};
    -barlevel-border-width: 0px;
    -slider-handle-radius: 8px;
}

/* System action circular glass buttons */
.quick-settings-system-item .icon-button,
.quick-settings-system-item .power-item {
    background-color: ${p.tileBg};
    color: ${p.fg};
    border: none;
    border-radius: 999px;
    box-shadow: none;
}

.quick-settings-system-item .icon-button:hover,
.quick-settings-system-item .power-item:hover {
    background-color: ${p.tileHoverBg};
}

/* Quick Toggle Expanded Submenu */
.quick-toggle-menu {
    background-color: ${p.ccSubBg} !important;
    background-image: none !important;
    background-gradient-direction: none !important;
    border-image: none !important;
    color: ${p.fg} !important;
    border-radius: 22px;
    border: none !important;
    box-shadow: none !important;
}

.quick-toggle-menu .header .icon.active {
    background-color: ${p.accentCss};
    color: ${p.accentFg};
}

.arwi-clipboard-search-entry {
    background-color: ${p.tileBg};
    color: ${p.fg};
    border: none;
    box-shadow: none;
}
`);
        }

        return chunks.join('\n');
    }

    _updateBackdropBlur() {
        const enableBlur = this._settings.get_boolean('enable-backdrop-blur') &&
            this._settings.get_boolean('enable-panel-styling');
        const radius = clamp(this._settings.get_int('blur-radius'), 6, 60);

        if (!this._panelAlive || !Main.panel)
            return;

        try {
            const existing = Main.panel.get_effect(BLUR_EFFECT_NAME);
            if (!enableBlur) {
                if (existing)
                    Main.panel.remove_effect_by_name(BLUR_EFFECT_NAME);
                return;
            }

            if (existing) {
                existing.radius = radius;
            } else {
                const blurEffect = new Shell.BlurEffect({
                    mode: Shell.BlurMode.BACKGROUND,
                    radius,
                    brightness: 1.0,
                });
                Main.panel.add_effect_with_name(BLUR_EFFECT_NAME, blurEffect);
            }
        } catch (e) {
            console.warn('[Arwi Panel] Backdrop blur tidak didukung/dilewati:', e.message);
        }
    }

    _unloadAllDynamicStylesheets(theme) {
        if (!theme)
            return;

        if (this._loadedFile) {
            try {
                theme.unload_stylesheet(this._loadedFile);
            } catch {
                // Abaikan jika sudah dilepas
            }
        }

        // Pengaman ekstra: bersihkan semua salinan arwi-dynamic.css yang mungkin masih menempel di St.Theme
        try {
            const customSheets = theme.get_custom_stylesheets?.() ?? [];
            for (const file of customSheets) {
                if (file?.get_path?.() === DYNAMIC_CSS_PATH) {
                    try {
                        theme.unload_stylesheet(file);
                    } catch {
                        // Abaikan
                    }
                }
            }
        } catch {
            // Abaikan
        }
    }

    _unloadStylesheet() {
        this._applyingStylesheet = true;
        try {
            const currentTheme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            if (this._attachedTheme)
                this._unloadAllDynamicStylesheets(this._attachedTheme);
            if (currentTheme && currentTheme !== this._attachedTheme)
                this._unloadAllDynamicStylesheets(currentTheme);
        } catch (e) {
            console.warn('[Arwi Panel] Gagal melepas dynamic stylesheet:', e.message);
        } finally {
            this._loadedFile = null;
            this._attachedTheme = null;
            this._lastCss = null;
            this._applyingStylesheet = false;
        }
    }

    _applyNow() {
        if (this._destroyed)
            return;

        try {
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            const css = this._buildCss();

            // Hindari menulis ulang file dan memicu restyle penuh bila CSS & tema tidak berubah
            if (theme && (css !== this._lastCss || theme !== this._attachedTheme || !this._loadedFile)) {
                this._applyingStylesheet = true;
                try {
                    if (this._attachedTheme)
                        this._unloadAllDynamicStylesheets(this._attachedTheme);
                    if (theme !== this._attachedTheme)
                        this._unloadAllDynamicStylesheets(theme);

                    GLib.mkdir_with_parents(DYNAMIC_CSS_DIR, 0o755);
                    GLib.file_set_contents(DYNAMIC_CSS_PATH, css);
                    const file = Gio.File.new_for_path(DYNAMIC_CSS_PATH);
                    theme.load_stylesheet(file);

                    this._stylesheetFile = file;
                    this._loadedFile = file;
                    this._attachedTheme = theme;
                    this._lastCss = css;
                } finally {
                    this._applyingStylesheet = false;
                }
            }
        } catch (e) {
            console.error('[Arwi Panel] Gagal menerapkan tema Liquid Glass:', e);
        }

        this._updateBackdropBlur();
        this._checkMaximized();
    }

    disable() {
        this._destroyed = true;

        if (this._applyTimerId) {
            GLib.Source.remove(this._applyTimerId);
            this._applyTimerId = 0;
        }
        if (this._maximizedCheckId) {
            GLib.Source.remove(this._maximizedCheckId);
            this._maximizedCheckId = 0;
        }

        if (this._themeChangedId) {
            try {
                St.ThemeContext.get_for_stage(global.stage).disconnect(this._themeChangedId);
            } catch {
                // Abaikan
            }
            this._themeChangedId = 0;
        }

        if (this._interfaceSettings) {
            this._interfaceSettings.disconnectObject(this);
            this._interfaceSettings = null;
        }

        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);

        for (const win of this._trackedWindows) {
            try {
                win.disconnectObject(this);
            } catch {
                // Abaikan
            }
        }
        this._trackedWindows.clear();

        if (this._panelAlive && Main.panel) {
            try {
                Main.panel.disconnectObject(this);
                Main.panel.remove_style_class_name('arwi-panel-maximized');
                if (Main.panel.get_effect(BLUR_EFFECT_NAME))
                    Main.panel.remove_effect_by_name(BLUR_EFFECT_NAME);
            } catch {
                // Abaikan jika Main.panel sudah di-dispose saat shutdown
            }
        }
        this._panelAlive = false;

        this._unloadStylesheet();
    }
}
