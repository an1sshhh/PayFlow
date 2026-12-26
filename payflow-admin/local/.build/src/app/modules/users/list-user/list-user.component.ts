import { VmsSearchComponent } from './../../../shared/components/navigation-components/vms-search/vms-search.component';
import { VmsFiltersComponent } from './../../../shared/components/navigation-components/vms-filters/vms-filters.component';
import { Component, OnInit, HostListener } from '@angular/core';

import { RouterModule, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { UserService, User } from '../../../shared/services/user.service';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../../shared/components/data-components/vms-table/vms-table.component';

@Component({
  selector: 'app-list-user',
  standalone: true,
  imports: [RouterModule, FormsModule, VmsButtonComponent, VmsTableComponent, VmsFiltersComponent, VmsSearchComponent],
  templateUrl: './list-user.component.html',
  styleUrls: ['./list-user.component.scss']
})
export class ListUserComponent implements OnInit {
  users: User[] = [];
  filteredUsers: User[] = [];
  isLoading = false;
  openDropdownId: string | null = null;

  private readonly SAMPLE_EXPANDED_DATA = {
    accountNumber: 'ACC-456789012',
    phone: '+1 (555) 987-6543',
    email: 'jane.smith@email.com',
    address: '456 Oak Ave, Los Angeles, CA 90210',
    memberSince: '2021-07-22',
    totalTransactions: 189,
    lastPurchase: '2024-01-14T15:45:00',
    preferredStore: 'Westside Mall'
  };

  columns1: TableColumn[] = [
    { key: 'id', label: 'Customer ID' },
    { key: 'name', descp_key: 'expandedData.email', label: 'Customer Name' },
    { key: 'cardNumber', label: 'Card Number' },
    { key: 'cardNumber1', label: 'Card Number' },
    { key: 'points', label: 'Points', width: '100px', type: 'number' },
    { key: 'status', label: 'Status', width: '120px', type: 'badge' },
    { key: 'updated_by', descp_key: 'lastActivity', label: 'Updated By', descp_type: 'date' }
  ];

  expanded_columns1: TableColumn[] = [
    { key: 'accountNumber', label: 'Account Number' },
    { key: 'phone', label: 'Phone' },
    { key: 'email', label: 'Email' },
    { key: 'address', label: 'Address' },
    { key: 'memberSince', label: 'Member Since', type: 'date' },
    { key: 'totalTransactions', label: 'Total Transactions', type: 'number' },
    { key: 'lastPurchase', label: 'Last Purchase', type: 'date' },
    { key: 'preferredStore', label: 'Preferred Store' }
  ];

  tableData1: any[] = [
    {
      id: 'Card Acquired',
      name: 'John Doe',
      cardNumber: '**** **** **** 1234',
      cardNumber1: '**** **** **** 1234',
      points: 15420,
      status: 'Active',
      updated_by: 'Jane Smith',
      lastActivity: '2024-01-15T10:30:00',
      expandedData: {
        accountNumber: 'ACC-789012345',
        phone: '+1 (555) 123-4567',
        email: 'john.doe@email.com',
        address: '123 Main St, New York, NY 10001',
        memberSince: '2020-03-15',
        totalTransactions: 245,
        lastPurchase: '2024-01-15T10:30:00',
        preferredStore: 'Downtown Branch'
      }
    },
    {
      id: 'CUST002',
      name: 'Jane Smith',
      cardNumber: '**** **** **** 5678',
      cardNumber1: '**** **** **** 1234',
      points: 8950,
      status: 'Inactive',
      updated_by: 'John Doe',
      lastActivity: '2024-01-14T15:45:00',
      expandedData: this.SAMPLE_EXPANDED_DATA
    }
  ];

  // Filter options
  statusOptions: any[] = [];
  roleOptions: any[] = [];
  filterList: any = [];
  // Filter values
  private _selectedStatus = 'all';
  private _selectedRole = 'all';
  searchQuery = '';
  userData: any[] = []
  get selectedStatus() {
    return this._selectedStatus;
  }

  set selectedStatus(value: string) {
    this._selectedStatus = value;
    this.applyFilters();
  }

  get selectedRole() {
    return this._selectedRole;
  }

  set selectedRole(value: string) {
    this._selectedRole = value;
    this.applyFilters();
  }

  // VMS Table configuration
  tableColumns: TableColumn[] = [
    {
      key: 'name',
      label: 'Member Name',
      width: '200px',
      descp_key: 'memberInfo',
      descp_type: 'text'
    },
    { key: 'email', label: 'Email Id', width: '250px' },
    { key: 'role', label: 'Role', width: '120px' },
    { key: 'status', label: 'Status', width: '150px', type: 'badge' }
  ];

  tableOptions: ActionOption[] = [
    { label: 'View', route: '/users/view/:id', binding: ['id'], icon: 'view' },
    { label: 'Edit', route: '/users/edit/:id', binding: ['id'], icon: 'edit' },
    { label: 'Delete', route: '/users/delete/:id', binding: ['id'], icon: 'trash' }
  ];

  constructor(private readonly userService: UserService, private readonly router: Router) { }

  ngOnInit(): void {
    this.userData = [...this.tableData]
    this.loadUsers();
    this.loadFilterOptions();
    this.userData = this.tableData;
  }

  navigateToCreate(): void {
    this.router.navigate(['/users/create']);
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: Event): void {
    this.openDropdownId = null;
  }

  loadUsers(): void {
    this.isLoading = true;
    this.userService.getUsers().subscribe({
      next: (users) => {
        this.users = users;
        this.applyFilters();
        this.isLoading = false;
      },
      error: (error) => {
        console.error('Error loading users:', error);
        this.isLoading = false;
      }
    });
  }

  private createFilterConfig(label: string, key: string, icon: string, data: any[], type: string = 'select'): any {
    const baseConfig = { label, key, icon };
    if (type === 'select') {
      return {
        ...baseConfig,
        config: { type: 'select', get: 'itemName', enableSearch: true, isMulti: true },
        data: data.map(item => ({ id: item.id, itemName: item.itemName, value: item.value }))
      };
    }
    return { ...baseConfig, config: { type }, data };
  }

  loadFilterOptions(): void {
    this.userService.getStatusOptions().subscribe(options => {
      this.statusOptions = options;
      this.filterList.push(this.createFilterConfig('Status', 'status', 'info_black.svg', this.statusOptions));
    });

    this.userService.getRoles().subscribe(roles => {
      this.roleOptions = [...roles];
      this.filterList.push(
        this.createFilterConfig('Role', 'role', 'friends_nav.svg', this.roleOptions),
        this.createFilterConfig('Date', 'date', 'calendaricon.svg', [], 'date')
      );
    });
  }

  applyFilters(): void {
    this.filteredUsers = this.users.filter(user => {
      const matchesStatus = this.selectedStatus === 'all' ||
        user.status.toLowerCase().replace(' ', '-') === this.selectedStatus;

      const matchesRole = this.selectedRole === 'all' ||
        user.role.toLowerCase() === this.selectedRole;

      const matchesSearch = !this.searchQuery ||
        user.firstName.toLowerCase().includes(this.searchQuery.toLowerCase()) ||
        user.lastName.toLowerCase().includes(this.searchQuery.toLowerCase()) ||
        user.email.toLowerCase().includes(this.searchQuery.toLowerCase());

      return matchesStatus && matchesRole && matchesSearch;
    });
    this.userData = [...this.filteredUsers]

  }

  onStatusChange(status: string): void {
    this.selectedStatus = status;
  }

  onRoleChange(role: string): void {
    this.selectedRole = role;
  }

  onSearchChange(): void {
    this.applyFilters();
  }

  toggleActionMenu(userId: string): void {
    this.openDropdownId = this.openDropdownId === userId ? null : userId;
  }

  private navigateToUser(userId: string): void {
    this.router.navigate(['/users/view', userId]);
  }

  onViewUser(user: User): void {
    this.openDropdownId = null;
    this.navigateToUser(user.id);
  }

  onRowClick(user: User): void {
    this.navigateToUser(user.id);
  }

  onEditUser(user: User): void {
    this.openDropdownId = null;
  }

  onDeleteUser(user: User): void {
    this.openDropdownId = null;
    if (confirm(`Are you sure you want to delete ${user.firstName} ${user.lastName}?`)) {
      this.userService.deleteUser(user.id).subscribe({
        next: (success) => {
          if (success) {
            this.loadUsers();
          }
        },
        error: (error) => {
          console.error('Error deleting user:', error);
        }
      });
    }
  }

  getStatusClass(status: string): string {
    switch (status) {
      case 'Accepted':
        return 'status-accepted';
      case 'Invitation Sent':
        return 'status-invitation-sent';
      case 'Declined':
        return 'status-declined';
      default:
        return 'status-default';
    }
  }

  get tableData(): any[] {
    return this.filteredUsers.map(user => ({
      id: user.id,
      name: `${user.firstName} ${user.lastName}`,
      memberInfo: `ID: ${user.id}`,
      email: user.email,
      role: user.role,
      status: user.status,
      originalUser: user,
      avatar: `${user.firstName?.charAt(0)}${user.lastName?.charAt(0)}`.toUpperCase(),
      expandedData: this.SAMPLE_EXPANDED_DATA
    }));
  }

  onApplyFilter(event: any) {
    const data = this.userData;
    const filterForm = event;
    const filteredData = data.filter(item => {
      return Object.entries(filterForm).every(([field, filterValues]) => {
        const values = filterValues as any[];
        if (!Array.isArray(values) || values.length === 0) return true;
        return values.some(filterItem => {
          return item[field] === filterItem.value || item[field] === filterItem.itemName;
        });
      });
    });
    this.filteredUsers = filteredData;
  }
}
