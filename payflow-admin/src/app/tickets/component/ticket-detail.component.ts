import {
  Component,
  OnInit,
  ChangeDetectorRef,
  Input,
  inject,
  output
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../shared/services/api.service';
import { VmsSelectComponent } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTextAreaComponent } from '../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

@Component({
  selector: 'app-ticket-detail',
  standalone: true,
  imports: [
    FormsModule,
    VmsSelectComponent,
    VmsTextAreaComponent,
    VmsButtonComponent
],
  templateUrl: './ticket-detail.component.html',
  styleUrls: ['./ticket-detail.component.scss'],
})

export class TicketDetailComponent implements OnInit {
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() id: any;
  model: any;
  UserEmail: any;
  UserName: any;
  type: any;
  paginator = {
    page: 0,
    pageSize: 10,
    total: 100
  };
  items: any;
  customer: any = {
    note: "",
    type: "",
    ticket: "",
    name: ""
  };
  isLoading = true;
  showDetails: boolean = false;
  name: any;
  readonly onClose = output<void>(); //NOSONAR
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  constructor() {
    this.name = localStorage.getItem('user');

  }
  ngOnInit(): void {
    this.loadUser();
  }

  ngOnChanges(changes: any): void { // NOSONAR

    if (changes.id && changes.id.currentValue) { // NOSONAR
      this.id = changes.id.currentValue;
      this.loadCustomer();
    }
    this.simpleAccessService.getData("Tickets", "Tickets").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  loadCustomer() {
    this.customer = {
      note: "",
      type: "",
      ticket: this.id,
      name: this.UserName || ''
    }
  }

  private loadUser(): void {
    this.ApiService.get('/user_management/get_profile').subscribe({
      next: (res: any) => {

        const data = res.data || {};
        this.UserEmail = data.email || '';
        this.UserName = data.name || '';
        this.cdr.detectChanges();
        this.isLoading = false;
      },
      error: (err) => {
        console.error("Error fetching user profile:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }


  save() {
    let type = "ticket_notes";
    const formData: FormData = new FormData();
    formData.append('ticket_num', this.customer.ticket);
    formData.append('note', this.customer.note);
    formData.append('name', this.customer.name);
    formData.append('type', this.customer.type.id);

    const API_URL = "/base/create/" + type;

    this.ApiService.post(API_URL, formData).subscribe({
      next: (res: any) => {

        this.isLoading = false;
        this.loadCustomer();
        // TODO: The 'emit' function requires a mandatory void argument
        this.onClose.emit();
        this.cdr.detectChanges();
      }, error: (err) => {
        console.error("Error saving ticket notes:", err);
        this.isLoading = false;
      }
    });

  }


}
