import { Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';
import { delay } from 'rxjs/operators';

export interface User {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  program: string;
  role: string;
  status: 'Invitation Sent' | 'Accepted' | 'Declined';
  accessPermissions: {
    dashboard: string;
    ruleManagement: string;
    fraudManagement: string;
    currencyConversion: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateUserRequest {
  firstName: string;
  lastName: string;
  email: string;
  program: string;
  role: string;
}

interface UserData {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
  status: 'Invitation Sent' | 'Accepted' | 'Declined';
  permissions: {
    dashboard: string;
    ruleManagement: string;
    fraudManagement: string;
    currencyConversion: string;
  };
  date: string;
}

@Injectable({
  providedIn: 'root'
})
export class UserService {
  private readonly DEFAULT_PROGRAM = 'Clubclass Elite';
  private readonly DEFAULT_DELAY_MS = 500;
  private readonly SHORT_DELAY_MS = 300;

  private readonly userData: UserData[] = [];

  private users: User[];

  private readonly programs = [
    { id: 'clubclass-elite', itemName: 'Clubclass Elite' },
    { id: 'clubclass-premium', itemName: 'Clubclass Premium' },
    { id: 'clubclass-basic', itemName: 'Clubclass Basic' }
  ];

  private readonly roles = [
    { id: 1, value: 'admin', itemName: 'Admin' },
    { id: 2, value: 'manager', itemName: 'Manager' },
    { id: 3, value: 'editor', itemName: 'Editor' },
    { id: 4, value: 'viewer', itemName: 'Viewer' }
  ];

  constructor() {
    this.users = this.initializeUsers();
  }

  private initializeUsers(): User[] {
    return this.userData.map(data => this.createUserFromData(data));
  }

  private createUserFromData(data: UserData): User {
    return {
      id: data.id,
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      program: this.DEFAULT_PROGRAM,
      role: data.role,
      status: data.status,
      accessPermissions: data.permissions,
      createdAt: new Date(data.date),
      updatedAt: new Date(data.date)
    };
  }

  private delayedResponse<T>(data: T, delayMs: number = this.DEFAULT_DELAY_MS): Observable<T> {
    return of(data).pipe(delay(delayMs));
  }

  private getDefaultAccessPermissions() {
    return {
      dashboard: 'Full Access',
      ruleManagement: 'Full Access',
      fraudManagement: 'Full Access',
      currencyConversion: 'Full Access'
    };
  }

  private findUserIndex(id: string): number {
    return this.users.findIndex(u => u.id === id);
  }

  getUsers(): Observable<User[]> {
    return this.delayedResponse(this.users);
  }

  getUserById(id: string): Observable<User | undefined> {
    const user = this.users.find(u => u.id === id);
    return this.delayedResponse(user, this.SHORT_DELAY_MS);
  }

  createUser(userData: CreateUserRequest): Observable<User> {
    const newUser: User = {
      id: (this.users.length + 1).toString(),
      ...userData,
      status: 'Invitation Sent',
      accessPermissions: this.getDefaultAccessPermissions(),
      createdAt: new Date(),
      updatedAt: new Date()
    };

    this.users.push(newUser);
    return this.delayedResponse(newUser);
  }

  updateUser(id: string, userData: Partial<User>): Observable<User | null> {
    const index = this.findUserIndex(id);
    if (index !== -1) {
      this.users[index] = { ...this.users[index], ...userData, updatedAt: new Date() };
      return this.delayedResponse(this.users[index]);
    }
    return of(null);
  }

  deleteUser(id: string): Observable<boolean> {
    const index = this.findUserIndex(id);
    if (index !== -1) {
      this.users.splice(index, 1);
      return this.delayedResponse(true, this.SHORT_DELAY_MS);
    }
    return of(false);
  }

  getPrograms(): Observable<{ id: string, itemName: string }[]> {
    return of(this.programs);
  }

  getRoles(): Observable<{ value: string, itemName: string }[]> {
    return of(this.roles);
  }

  getStatusOptions(): Observable<{ id: number, value: string, itemName: string }[]> {
    return of([
      { id: 1, value: 'invitation-sent', itemName: 'Invitation Sent' },
      { id: 2, value: 'accepted', itemName: 'Accepted' },
      { id: 3, value: 'declined', itemName: 'Declined' }
    ]);
  }
}
