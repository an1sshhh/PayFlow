import { Component, HostListener, ElementRef, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { DatePipe } from '@angular/common';

import { RouterOutlet, Router } from '@angular/router';
import { SidebarComponent } from './sidebar/sidebar.component';
import { AuthService } from '../shared/services/auth.service';
import { ProfileComponent } from '../profile/profile.component';
import { ApiService } from '../shared/services/api.service';
import { ThemePreferenceService, ACCENT_COLORS, UserThemePreferences } from '../shared/services/theme-preferences.service';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { ActivityContextService } from '../shared/services/activity-context.service';

import { environment } from '../../environments/environment';
import * as  data from   "../../version.json";
@Component({
    selector: 'app-main-layout',
    standalone: true,
    imports: [RouterOutlet, SidebarComponent, ProfileComponent, VmsModalComponent],
    providers: [DatePipe],
    templateUrl: './main-layout.component.html',
    styleUrls: ['./main-layout.component.scss']
})

export class MainLayoutComponent implements OnInit, OnDestroy {
    isProfileDropdownOpen = false;
    isMobileSidebarOpen = false;
    isDarkTheme = false;
    isThemePanelOpen = false;
    darkVariant: 'slate' | 'dim' | 'midnight' | 'oled' = 'slate';
    accent = '#1A5FBE';
    // Standard accent presets; ids are what get persisted in the database.
    accentPresets = ACCENT_COLORS;
    // Coalesces rapid preference changes (e.g. dragging the custom color
    // picker) into a single database save.
    private persistTimer: ReturnType<typeof setTimeout> | null = null;
    showProfileModal = false;
    // Tab the Profile modal opens on (2 = Change Password).
    profileInitialTab = 0;
    // Password-expiry warning ("your password expires in N days").
    passwordDaysLeft: number | null = null;
    showPasswordExpiryBanner = false;
    userProfile: any = null;
    isLoading = true;
    isSidebarLoaded = false; // Changed to false initially
    API_URL = environment.apiUrl;
    version = (data as any).default ?? data;
    // Page label the user was on before opening the Profile modal, so it can be
    // restored on close. The modal doesn't trigger router navigation, so
    // AppComponent's NavigationEnd-driven label tracking never fires for it —
    // without this, mutating requests made from the modal (e.g. save_profile)
    // would be attributed to whatever page the admin was last on.
    private previousPageLabel = '';

    /**
     * Extract a stable user identifier used to namespace the temporary
     * localStorage theme cache (read by the no-flash script in index.html).
     * Prefers the email from the profile API; falls back to AuthService.
     */
    private getUserId(): string {
        const email = this.userProfile?.email
            || this.authService.getCurrentUser()?.email
            || '';
        return email;
    }

    constructor(
        private readonly authService: AuthService,
        private readonly router: Router,
        private readonly elementRef: ElementRef,
        private readonly apiService: ApiService,
        private readonly cdr: ChangeDetectorRef,
        private readonly activityContext: ActivityContextService,
        private readonly datePipe: DatePipe,
        private readonly themeService: ThemePreferenceService
    ) { }

    ngOnInit(): void {
        // Fetch user profile first so we can namespace the theme cache
        this.fetchUserProfile();
        this.fetchPasswordStatus();
    }

    /** Ask the server how long the current password has left. */
    private fetchPasswordStatus(): void {
        this.apiService.get('auth/password-status').subscribe({
            next: (response: any) => {
                const status = response?.data ?? response;
                this.passwordDaysLeft = typeof status?.daysLeft === 'number' ? status.daysLeft : null;
                this.showPasswordExpiryBanner = !!status?.warn && !this.isPasswordBannerDismissed();
                this.cdr.detectChanges();
            },
            error: () => {
                this.showPasswordExpiryBanner = false;
            }
        });
    }

    /** Dismissal lasts for the browser session only, so the warning returns next login. */
    private isPasswordBannerDismissed(): boolean {
        try {
            return sessionStorage.getItem('vepay-pwd-expiry-dismissed') === '1';
        } catch {
            return false;
        }
    }

    dismissPasswordExpiryBanner(): void {
        this.showPasswordExpiryBanner = false;
        try {
            sessionStorage.setItem('vepay-pwd-expiry-dismissed', '1');
        } catch {
            // storage unavailable: banner just hides for this page view
        }
    }

    openChangePassword(): void {
        this.profileInitialTab = 2;
        this.navigateToProfile();
    }

    /**
     * Applies the user's saved preferences (from the database, or the temporary
     * localStorage cache as an immediate fallback) to the document and syncs
     * the Appearance UI state. The database is the source of truth.
     */
    private applyPreferences(prefs: UserThemePreferences): void {
        this.isDarkTheme = prefs.theme_mode === 'dark';
        this.darkVariant = prefs.dark_variant;
        this.accent = this.themeService.resolveAccentHex(prefs);
        if (typeof document === 'undefined') { return; }
        const cl = document.documentElement.classList;
        cl.toggle('theme-dark', this.isDarkTheme);
        cl.toggle('theme-oled', this.darkVariant === 'oled');
        cl.toggle('theme-midnight', this.darkVariant === 'midnight');
        cl.toggle('theme-dim', this.darkVariant === 'dim');
        this.applyAccentVars(this.accent);
    }

    /**
     * Loads the logged-in user's saved theme preferences from the backend and
     * applies them automatically. The temporary localStorage cache is applied
     * first (the no-flash script already used it before first paint), then the
     * database values overwrite it once the API responds.
     */
    private loadThemePreferences(): void {
        const cached = this.themeService.readCachedPreferences();
        if (cached) { this.applyPreferences(cached); }
        this.themeService.loadPreferences().subscribe({
            next: (prefs) => {
                this.applyPreferences(prefs);
                this.themeService.cachePreferences(prefs);
            },
            error: () => {
                /* keep cached/default values — non-critical */
            }
        });
    }

    /** Current preference identifiers derived from the component's UI state. */
    private currentPreferences(): UserThemePreferences {
        const ids = this.themeService.toIdentifiers(this.accent);
        return {
            theme_mode: this.isDarkTheme ? 'dark' : 'light',
            dark_variant: this.darkVariant,
            accent_color: ids.accent_color,
            custom_color_id: ids.custom_color_id
        };
    }

    /**
     * Persists the current appearance to the database (the source of truth)
     * and refreshes the temporary localStorage cache for the no-flash script.
     */
    private persistPreferences(): void {
        const prefs = this.currentPreferences();
        this.themeService.cachePreferences(prefs);
        if (this.persistTimer) { clearTimeout(this.persistTimer); }
        this.persistTimer = setTimeout(() => {
            this.themeService.savePreferences(prefs).subscribe({
                error: () => {
                    /* non-critical — the next change retries */
                }
            });
        }, 400);
    }

    toggleThemePanel(): void {
        this.isThemePanelOpen = !this.isThemePanelOpen;
        // Close the profile dropdown so the two header panels don't overlap.
        if (this.isThemePanelOpen) {
            this.closeProfileDropdown();
        }
    }

    closeThemePanel(): void {
        this.isThemePanelOpen = false;
    }

    setMode(mode: 'light' | 'dark'): void {
        if (typeof document === 'undefined') { return; }
        this.isDarkTheme = mode === 'dark';
        document.documentElement.classList.toggle('theme-dark', this.isDarkTheme);
        try {
            // Persist the active user id so the no-flash script can namespace
            // its temporary theme cache on the next page load.
            const userId = this.getUserId();
            if (userId) { localStorage.setItem('vepay-active-user', userId); }
        } catch (e) { //NOSONAR
            /* storage unavailable */
        }
        this.persistPreferences();
    }

    setDarkVariant(variant: 'slate' | 'dim' | 'midnight' | 'oled'): void {
        if (typeof document === 'undefined') { return; }
        this.darkVariant = variant;
        const cl = document.documentElement.classList;
        cl.toggle('theme-oled', variant === 'oled');
        cl.toggle('theme-midnight', variant === 'midnight');
        cl.toggle('theme-dim', variant === 'dim');
        this.persistPreferences();
    }

    setAccent(hex: string): void {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex)) { return; }
        this.accent = hex;
        this.applyAccentVars(hex);
        this.persistPreferences();
    }

    onCustomAccent(event: Event): void {
        const value = (event.target as HTMLInputElement)?.value;
        if (value) {
            // Snap to the nearest predefined custom accent so only an
            // identifier (custom_1, custom_2, …) is stored in the database.
            this.setAccent(this.themeService.snapToCustomAccent(value));
        }
    }

    resetTheme(): void {
        const defaultAccent = '#1A5FBE';
        // Reset to light mode
        this.setMode('light');
        // Reset dark variant
        this.darkVariant = 'slate';
        if (typeof document !== 'undefined') {
            const cl = document.documentElement.classList;
            cl.remove('theme-oled', 'theme-midnight', 'theme-dim');
        }
        // Reset accent to default
        this.setAccent(defaultAccent);
        // The database now stores the default identifiers; clear the temporary
        // localStorage cache (and legacy generic keys) so they don't linger.
        this.themeService.clearCachedPreferences();
    }

    private applyAccentVars(hex: string): void {
        if (typeof document === 'undefined') { return; }
        const root = document.documentElement.style;
        const dark = this.shade(hex, -0.22);
        const darker = this.shade(hex, -0.35);
        const light = this.shade(hex, 0.6);
        const lighter = this.shade(hex, 0.85);
        const rgb = this.hexToRgb(hex);
        root.setProperty('--color_primary', hex);
        root.setProperty('--primary-color', hex);
        root.setProperty('--color_border_primary', hex);
        root.setProperty('--color_radio_colour', hex);
        root.setProperty('--color_primary_dark', dark);
        root.setProperty('--primary-color-dark', dark);
        root.setProperty('--vms-primary-color', hex);
        root.setProperty('--vms-color-primary', hex);
        root.setProperty('--vms-color-primary-dark', dark);
        root.setProperty('--vms-color-primary-light', light);
        root.setProperty('--color_primary_darker', darker);
        root.setProperty('--color_primary_light', light);
        root.setProperty('--color_primary_lighter', lighter);
        root.setProperty('--font_color_primary', hex);
        if (rgb) {
            root.setProperty('--color_primary_rgb', `${rgb.r}, ${rgb.g}, ${rgb.b}`);
            root.setProperty('--techno-glow', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.42)`);
            root.setProperty('--color_primary_hover_bg', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.10)`);
            root.setProperty('--color_primary_ghost', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.06)`);
        }
    }

    private hexToRgb(hex: string): { r: number; g: number; b: number } | null {
        const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
        if (!m) { return null; }
        const n = parseInt(m[1], 16);
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    }

    private shade(hex: string, percent: number): string {
        const rgb = this.hexToRgb(hex);
        if (!rgb) { return hex; }
        const adj = (c: number) => {
            const v = Math.round(c + (percent < 0 ? c * percent : (255 - c) * percent));
            return Math.max(0, Math.min(255, v));
        };
        const toHex = (c: number) => ('0' + c.toString(16)).slice(-2);
        return `#${toHex(adj(rgb.r))}${toHex(adj(rgb.g))}${toHex(adj(rgb.b))}`;
    }

    onSidebarLoaded(loaded: boolean): void {
        this.isSidebarLoaded = loaded;
        // Only hide loading spinner when both sidebar and profile are loaded
        this.checkAndHideLoader();
    }

    private checkAndHideLoader(): void {
        if (!this.isSidebarLoaded && this.userProfile !== null) {
            this.isLoading = false;
        }
        this.cdr.detectChanges();
    }

    private fetchUserProfile(): void {
        this.apiService.get('user_management/get_profile').subscribe({
            next: (response) => {
                if (response?.data) {
                    this.userProfile = response.data;
                } else {
                    this.userProfile = {}; // Set empty object instead of null
                }
                // Persist user id so the no-flash script in index.html can
                // apply user-scoped theme on next page load.
                try {
                    const userId = this.getUserId();
                    if (userId) {
                        localStorage.setItem('vepay-active-user', userId);
                    }
                } catch (_e) { /* storage unavailable */ }
                // Now that we know the user, load their saved theme from the
                // database and apply it automatically.
                this.loadThemePreferences();
            },
            error: (error) => {
                this.userProfile = {}; // Set empty object instead of null
                // Only hide loading spinner when both sidebar and profile are loaded
                this.checkAndHideLoader();
                this.loadThemePreferences();
            },
            complete: () => {
                // Only hide loading spinner when both sidebar and profile are loaded
                this.checkAndHideLoader();
                this.cdr.detectChanges();
            }
        });
    }

    // Public method to refresh profile data - can be called from profile component
    refreshProfile(): void {
        this.fetchUserProfile();
    }

    ngOnDestroy(): void {
        if (this.persistTimer) { clearTimeout(this.persistTimer); }
        // Reset body overflow when component is destroyed
        document.body.style.overflow = 'auto';
    }

    @HostListener('document:click', ['$event'])
    onDocumentClick(event: Event): void {
        const target = event.target as HTMLElement;
        // Close the profile dropdown unless the click landed inside its container.
        if (!target.closest('.profile-dropdown-container')) {
            this.closeProfileDropdown();
        }
        // Close (and revert) the theme panel unless the click landed inside it.
        if (!target.closest('.theme-menu-container')) {
            this.closeThemePanel();
        }
    }

    @HostListener('document:keydown.escape', ['$event'])
    onEscapeKey(event: Event): void {
        if (this.showProfileModal) {
            this.closeProfileModal();
        }
    }

    getCurrentUserName(): string {
        // First try to get from API profile data
        if (this.userProfile) {
            return `${this.userProfile?.name ?? ''} ${this.userProfile?.lastName ?? ''}`.trim() || 'User';
        }

        // Fallback to AuthService data
        const user = this.authService.getCurrentUser();
        return user ? `${user.firstName} ${user.lastName}` : 'User';
    }

      onLogoError(event: any) {
  event.target.src = '/assets/images/vepaylogo.svg';
}

    getCurrentUserInitials(): string {
        // First try to get from API profile data
        if (this.userProfile) {
            const firstInitial = this.userProfile.name?.charAt(0)?.toUpperCase() || '';
            const lastInitial = this.userProfile.name?.split(' ').slice(1).join(' ')?.charAt(0)?.toUpperCase() || '';
            return `${firstInitial}${lastInitial}` || 'U';
        }

        // Fallback to AuthService data
        const user = this.authService.getCurrentUser();
        if (user) {
            const firstInitial = user.firstName?.charAt(0)?.toUpperCase() || '';
            const lastInitial = user.lastName?.charAt(0)?.toUpperCase() || '';
            return `${firstInitial}${lastInitial}`;
        }
        return 'U';
    }

    getCurrentUserEmail(): string {
        // First try to get from API profile data
        if (this.userProfile?.email) {
            return this.userProfile.email;
        }

        // Fallback to AuthService data
        const user = this.authService.getCurrentUser();
        return user?.email || 'user@example.com'; // NOSONAR
    }

    /**
     * Displays the login before the current one (never the current session's
     * own login time — that would defeat the intrusion-detection purpose of
     * showing this at all).
     */
    getLastLoginDisplay(): string {
        if (!this.userProfile) {
            return '—';
        }
        if (!this.userProfile.previousLoginAt) {
            return 'First login';
        }
        return this.datePipe.transform(this.userProfile.previousLoginAt, 'dd MMM yyyy, hh:mm a') || '—';
    }

    onImageError(event: Event): void {
        const img = event.target as HTMLImageElement;
        img.style.display = 'none';
    }

    toggleProfileDropdown(): void {
        this.isProfileDropdownOpen = !this.isProfileDropdownOpen;
        // Avoid two header panels being open at once (overlap fix, VP-2867).
        if (this.isProfileDropdownOpen) {
            this.closeThemePanel();
        }
    }

    toggleMobileSidebar(): void {
        this.isMobileSidebarOpen = !this.isMobileSidebarOpen;
        // Lock background scroll while the drawer is open on mobile.
        document.body.style.overflow = this.isMobileSidebarOpen ? 'hidden' : 'auto';
    }

    closeMobileSidebar(): void {
        if (this.isMobileSidebarOpen) {
            this.isMobileSidebarOpen = false;
            document.body.style.overflow = 'auto';
        }
    }

    // When a navigation link inside the sidebar is tapped on mobile, close the drawer.
    onSidebarNavClick(event: Event): void {
        const target = event.target as HTMLElement;
        if (target?.closest('a')) {
            this.closeMobileSidebar();
        }
    }

    closeProfileDropdown(): void {
        this.isProfileDropdownOpen = false;
    }

    navigateToProfile(): void {
        this.showProfileModal = true;
        this.closeProfileDropdown();
        // Attribute mutating requests made from the modal (e.g. save_profile) to
        // "Profile" instead of whatever page was last navigated to, remembering
        // the prior label so it can be restored once the modal closes.
        this.previousPageLabel = this.activityContext.getPageLabel();
        this.activityContext.setPageLabel('Profile');
        // Refresh profile data when opening modal to ensure latest data
        this.fetchUserProfile();
    }

    closeProfileModal(): void {
        this.showProfileModal = false;
        this.profileInitialTab = 0;
        // Re-check expiry: a password changed in the modal clears the warning.
        this.fetchPasswordStatus();
        this.activityContext.setPageLabel(this.previousPageLabel);
        // Refresh profile data when closing modal in case changes were made
        this.fetchUserProfile();
    }

    onProfileModalClose(): void {
        this.closeProfileModal();
    }

    logout(): void {
        this.authService.logout();
        this.router.navigate(['/auth/login']);
        this.closeProfileDropdown();
        this.closeProfileModal();
    }
}