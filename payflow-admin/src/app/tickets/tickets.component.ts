import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService } from "../shared/services/api.service";
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { TicketDetailComponent } from './component/ticket-detail.component';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCheckboxComponent } from '../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

interface FilterModel {
  model: string;
  filters: Record<string, any>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

interface SelectOption {
  id: string;
  itemName: string;
}

@Component({
  selector: 'app-tickets',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsModalComponent,
    TicketDetailComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsCheckboxComponent
  ],
  templateUrl: './tickets.component.html',
  styleUrls: ['./tickets.component.scss']
})
export class TicketsComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  isModalOpen = false;
  isLoading = true;
  showDetails = false;
  activeTab: number | null = null;
  selectedType = 'all';
  selectedStatus: string | null = null;

  isAssign = false;
  ischangeSev = false;
  isChangeStatus = false;
  roles: any;

  items: any[] = [];
  assigneeList: any[] = [];
  data: any;
  notesList: any;
  id: any;
  idOpen: any;

  filters = {
    _id: "",
    status: "",
    priority: ""
  };

  filtermodel: FilterModel = {
    model: "tickets",
    filters: {},
    sortby: "createdAt",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: ["title", "ord_id", "updatedAt", "name", "priority", "status", "assignee", "mrt_id"]
  };

  assignee: FilterModel = {
    model: "user_management",
    filters: {},
    sortby: "createdAt",
    page: 0,
    pagesize: 10,
    sortdirection: -1,
    fields: ["name", "email"]
  };

  menu: SelectOption[] = [
    { id: "", itemName: "All Tickets" },
    { id: "B", itemName: "Assigned to me" },
    { id: "C", itemName: "Unassigned" },
    { id: "D", itemName: "Created by me" },
    { id: "E", itemName: "No severty" }
  ];

  priority: SelectOption[] = [
    { id: "sev1", itemName: "Sev1" },
    { id: "sev2", itemName: "Sev2" },
    { id: "sev3", itemName: "Sev3" },
    { id: "sev4", itemName: "Sev4" },
    { id: "sev5", itemName: "Sev5" },
    { id: "sev6", itemName: "Sev6" }
  ];

  status: SelectOption[] = [
    { id: "P", itemName: "Pending" },
    { id: "N", itemName: "New" },
    { id: "O", itemName: "Open" },
    { id: "I", itemName: "In progress" },
    { id: "C", itemName: "Closed" },
    { id: "OH", itemName: "On hold" },
    { id: "RO", itemName: "Re-Open" },
    { id: "R", itemName: "Resolved" }
  ];

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  constructor() { }

  ngOnInit(): void {
    this.fetchRoleAccess();
    this.filterdata("", "");
    this.getAssignee();
    this.simpleAccessService.getData("Tickets", "Tickets").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  fetchRoleAccess(): void {
    try {
      const API_URL = '/auth/get/header/access';
      // Tokens are now in httpOnly cookies - no need to retrieve or set headers manually

      this.apiService.get(API_URL).subscribe({
        next: (result: any) => {
          this.roles = result;
          this.updatePermissions();
        },
        error: (err) => {
          console.error("Error fetching role access:", err);
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        complete: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
    } catch (error) {
      console.error('Error fetching role access:', error);
    }
  }

  private updatePermissions(): void {
    this.roles.forEach((access: { title: string; access: string | string[]; }) => {
      if (access.title === "Tickets") {
        this.isAssign = access.access.includes("Assign");
        this.ischangeSev = access.access.includes("Change Severity");
        this.isChangeStatus = access.access.includes("Change Status");
      }
    });
    this.cdr.detectChanges();
  }

  filterdata(type: string, value: any): void {
    this.selectedType = type;
    this.selectedStatus = value;
    this.filtermodel.filters = {};

    if (this.filters['_id'] !== "") {
      this.filtermodel.filters["_id"] = this.filters['_id'];
    }

    if (type === 'status') {
      this.filtermodel.filters["status"] = value;
    } else if (type === 'priority') {
      this.filtermodel.filters["priority"] = value;
    } else if (type === 'unassignee') {
      this.filtermodel.filters["assignee"] = value;
    } else if (type === 'assigneedtome') {
      this.filtermodel.filters["assignee"] = localStorage.getItem('currentUser');
    }

    this.fetchFilteredData();
  }

  private fetchFilteredData(): void {
    const API_URL = '/base/filter';
    this.isLoading = true;

    this.apiService.post(API_URL, this.filtermodel).subscribe({
      next: (res: any) => {
        this.items = res.data["items"];
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching filtered data:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  getAssignee(): void {
    const API_URL = '/base/filter';
    this.isLoading = true;

    this.apiService.post(API_URL, this.assignee).subscribe({
      next: (res: any) => {

        this.assigneeList = res.data["items"].map((data: any) => ({
          id: data.email,
          itemName: data.name
        }));
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching assignees:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  saveTicketProperty(property: string, value: any, index: number): void {
    const propertyId = value.id !== undefined ? value.id : this.items[index][property.toLowerCase()];
    this.saveTicketChanges(propertyId, index, property);
  }

  saveAssign(res: any, index: any): void {
    this.saveTicketProperty('Assign', res, index);
  }

  saveStatus(res: any, index: any): void {
    this.saveTicketProperty('Status', res, index);
  }

  savePriority(res: any, index: any): void {
    this.saveTicketProperty('Priority', res, index);
  }

  private saveTicketChanges(value: any, index: number, propertyType: string): void {
    const ticket = this.items[index];
    const ticketId = ticket?._id;

    if (!ticketId) {
      console.error('No ticket ID found for the selected item');
      return;
    }

    const getPropertyValue = (prop: string) => {
      const value = ticket[prop.toLowerCase()];
      return value?.id !== undefined ? value.id : value || '';
    };

    const formData = {
      _id: ticketId,
      priority: propertyType === 'Priority' ? value : getPropertyValue('priority'),
      status: propertyType === 'Status' ? value : getPropertyValue('status'),
      assignee: propertyType === 'Assign' ? value : getPropertyValue('assignee')
    };

    this.submitTicketUpdate(formData);
  }

  // Unified method for saving ticket properties in detail view
  saveDetailProperty(value: any, propertyType: string): void {
    this.saveDetailChanges(value, propertyType);
  }

  savePriority1(res: any, type: any): void {
    this.saveDetailProperty(res, 'Priority');
  }

  saveAssign1(res: any, type: any): void {
    this.saveDetailProperty(res, 'Assignee');
  }

  saveStatus1(res: any, type: any): void {
    this.saveDetailProperty(res, 'Status');
  }

  private saveDetailChanges(value: any, propertyType: string): void {
    const ticketId = this.data?._id;
    if (!ticketId) {
      console.error('No ticket ID provided');
      return;
    }

    const getCurrentValue = (data: any, field: string) => {
      return data[field]?.id !== undefined ? data[field].id : data[field] || '';
    };

    const formData = {
      _id: ticketId,
      priority: propertyType === 'Priority' ? value.id : getCurrentValue(this.data, 'priority'),
      status: propertyType === 'Status' ? value.id : getCurrentValue(this.data, 'status'),
      assignee: propertyType === 'Assignee' ? value.id : getCurrentValue(this.data, 'assignee')
    };

    this.submitTicketUpdate(formData);
  }

  private submitTicketUpdate(formData: any): void {
    this.isLoading = true;
    const API_URL = '/base/create/tickets';

    this.apiService.post(API_URL, formData).subscribe({
      next: (response: any) => {

      },
      error: (err) => {
        console.error("Failed to update ticket:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  findData(ticketId: any): void {
    this.id = ticketId;
    this.activeTab = ticketId;
    const API_URL = '/base/find/data/byid';

    const payload = {
      id: this.id,
      model: "tickets",
      fields: ["title", "description", "ord_id", "updatedAt", "name", "priority", "status", "assignee"]
    };

    this.apiService.post(API_URL, payload).subscribe({
      next: (res: any) => {
        this.data = res;
        this.showDetails = !!this.data;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching ticket details:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });

    this.findNotes(this.id);
  }

  findNotes(ticketId: any): void {
    this.id = ticketId;
    const API_URL = '/tickets/find/data/byticket';

    const payload = {
      id: this.id,
      model: "ticket_notes",
      fields: ["note", "createdAt", "name"]
    };



    this.apiService.post(API_URL, payload).subscribe({
      next: (res: any) => {

        this.notesList = res;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error("Error fetching ticket notes:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  back(): void {
    this.showDetails = false;
  }

  open(id: any): void {
    this.isModalOpen = true;
    this.idOpen = id;
  }

  onModalClose(): void {
    this.isModalOpen = false;
  }

  onAddClose(): void {
    this.findData(this.id);
    this.isModalOpen = false;
  }
}
