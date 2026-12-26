import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { map, catchError } from 'rxjs/operators';
import { ApiService } from './api.service';
import { Router } from "@angular/router";

export interface SimpleComponentAccess {
    label: string;
    title: string;
    access: string[];
    expanded?: boolean;
    route?: string;
    children?: SimpleComponentAccess[];
}

export interface SimpleUserAccess {
    componentAccess: SimpleComponentAccess[];
}

@Injectable({
    providedIn: 'root'
})
export class SimpleAccessService {
    private readonly userAccessSubject = new BehaviorSubject<SimpleUserAccess | null>(null);
    public userAccess$ = this.userAccessSubject.asObservable();

    private readonly ApiService = inject(ApiService);
    private readonly router = inject(Router);

    constructor() {
        this.loadUserAccess();
    }

    /**
     * Load user access permissions from the server
     */
    loadUserAccess(): Observable<SimpleUserAccess | null> {

        // Tokens are now in httpOnly cookies - no need to manually retrieve
        // The API service automatically sends cookies with credentials: true
        return this.ApiService.get('/auth/get/side/access').pipe(
            map((response: any) => {

                if (response && Array.isArray(response)) {

                    if (response.length > 0) {
                        const currentRoute = this.router.url;

                        let foundMatch = false;

                        // Reset all expanded states first
                        response.forEach(parent => {

                            parent.expanded = false;
                            if (parent.children) {
                                parent.children.forEach((child: SimpleComponentAccess) => {
                                    child.expanded = false;
                                });
                            }
                        });

                        // Find matching route and expand appropriately
                        response.forEach(parent => {
                            if (parent.children) {
                                parent.children.forEach((child: SimpleComponentAccess) => {
                                    if (child.route === currentRoute) {
                                        parent.expanded = true; // Expand parent
                                        child.expanded = true;  // Expand matching child
                                        foundMatch = true;
                                    }
                                });
                            }
                        });

                        // If no match found, expand first menu item as fallback
                        if (!foundMatch && response[0].children && response[0].children.length > 0) {
                            response[0].expanded = true;
                        }
                    }

                    const userAccess: SimpleUserAccess = { componentAccess: response };

                    this.userAccessSubject.next(userAccess);

                    return userAccess;
                } else {

                    this.userAccessSubject.next(null);
                    return null;
                }
            }),
            catchError((error) => {
                console.error('❌ Error loading access:', error);
                console.error('❌ Error details:', {
                    status: error.status,
                    statusText: error.statusText,
                    message: error.message,
                    url: error.url
                });

                // Special handling for 401 Unauthorized
                if (error.status === 401) {
                    console.error('🔒 AUTHENTICATION ERROR: Token is invalid or expired. User needs to login again.');
                }

                this.userAccessSubject.next(null);
                return of(null);
            })
        );
    }

    // For components to access cached data
    getData(labelParentKey?: string, labelChildrenKey?: string): Observable<any> {

        if (labelParentKey) {
            return this.userAccessSubject.asObservable().pipe(
                map(userAccess => {
                    if (!userAccess) return null;

                    // First check parent level
                    const parentAccess = userAccess.componentAccess.find(
                        access => access.label === labelParentKey
                    );

                    if (parentAccess) {
                        // If labelChildrenKey is provided, search within this parent's children
                        if (labelChildrenKey && parentAccess.children) {
                            const childAccess = parentAccess.children.find(
                                child => child.label === labelChildrenKey
                            );
                            return childAccess || null;
                        }
                        // If no child key provided, return parent
                        return parentAccess;
                    }

                    return null;
                })
            );
        }
        return this.userAccessSubject.asObservable();
    }
    /**
     * Check if user has access to a specific component
     */
    hasAccess(componentTitle: string): boolean {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return false;

        const componentAccess = userAccess.componentAccess.find(
            access => access.title === componentTitle
        );

        if (!componentAccess) return false;

        // Check if user has any valid access (View, read, write, etc.) - case-insensitive
        const hasValidAccess = componentAccess.access &&
            componentAccess.access.length > 0 &&
            componentAccess.access.some((permission: string) =>
                permission && permission.trim().length > 0 &&
                ['view', 'read', 'write', 'edit', 'create', 'delete'].includes(permission.toLowerCase().trim())
            );

        return hasValidAccess;
    }

    /**
     * Check if user has View access to a specific component
     */
    hasViewAccess(componentTitle: string): boolean {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return false;

        const componentAccess = userAccess.componentAccess.find(
            access => access.title === componentTitle
        );

        if (!componentAccess) return false;

        return componentAccess.access.some(permission =>
            ['view', 'read', 'write'].includes(permission.toLowerCase())
        ); // Write access implies View access
    }

    /**
     * Check if user has edit access to a specific component
     */
    hasEditAccess(componentTitle: string): boolean {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return false;

        const componentAccess = userAccess.componentAccess.find(
            access => access.title === componentTitle
        );

        if (!componentAccess) return false;

        return componentAccess.access.some(permission =>
            ['write', 'edit'].includes(permission.toLowerCase())
        );
    }

    /**
     * Check if user has create access to a specific component
     */
    hasCreateAccess(componentTitle: string): boolean {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return false;

        const componentAccess = userAccess.componentAccess.find(
            access => access.title === componentTitle
        );

        if (!componentAccess) return false;

        return componentAccess.access.some(permission =>
            ['write', 'create', 'add'].includes(permission.toLowerCase())
        );
    }

    /**
     * Check if user has delete access to a specific component
     */
    hasDeleteAccess(componentTitle: string): boolean {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return false;

        const componentAccess = userAccess.componentAccess.find(
            access => access.title === componentTitle
        );

        if (!componentAccess) return false;

        return componentAccess.access.some(permission =>
            ['write', 'delete', 'remove'].includes(permission.toLowerCase())
        );
    }

    /**
     * Check if user has a specific action access for a component
     */
    hasActionAccess(componentTitle: string, action: string): boolean {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return false;

        const componentAccess = userAccess.componentAccess.find(
            access => access.title === componentTitle
        );

        if (!componentAccess) return false;

        return componentAccess.access.includes(action);
    }

    /**
     * Get current user access data
     */
    getCurrentUserAccess(): SimpleUserAccess | null {
        return this.userAccessSubject.value;
    }

    /**
     * Get detailed access information for a component
     */
    getComponentAccess(componentTitle: string): SimpleComponentAccess | null {
        const userAccess = this.userAccessSubject.value;
        if (!userAccess) return null;

        return userAccess.componentAccess.find(
            access => access.title === componentTitle
        ) || null;
    }


}