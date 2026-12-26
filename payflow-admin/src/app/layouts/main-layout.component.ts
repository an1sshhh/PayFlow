import { Component, HostListener, ElementRef, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { DatePipe } from '@angular/common';

import { RouterOutlet, Router } from '@angular/router';
import { SidebarComponent } from './sidebar/sidebar.component';
import { AuthService } from '../shared/services/auth.service';
import { ProfileComponent } from '../profile/profile.component';
import { ApiService } from '../shared/services/api.service';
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

    constructor(
        private readonly authService: AuthService,
        private readonly router: Router,
        private readonly elementRef: ElementRef,
        private readonly apiService: ApiService,
        private readonly cdr: ChangeDetectorRef,
        private readonly activityContext: ActivityContextService,
        private readonly datePipe: DatePipe
    ) { }

    ngOnInit(): void {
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
            return sessionStorage.getItem('payflow-pwd-expiry-dismissed') === '1';
        } catch {
            return false;
        }
    }

    dismissPasswordExpiryBanner(): void {
        this.showPasswordExpiryBanner = false;
        try {
            sessionStorage.setItem('payflow-pwd-expiry-dismissed', '1');
        } catch {
            // storage unavailable: banner just hides for this page view
        }
    }

    openChangePassword(): void {
        this.profileInitialTab = 2;
        this.navigateToProfile();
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
            },
            error: (error) => {
                this.userProfile = {}; // Set empty object instead of null
                // Only hide loading spinner when both sidebar and profile are loaded
                this.checkAndHideLoader();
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
  event.target.src = '/brand/logo.svg';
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