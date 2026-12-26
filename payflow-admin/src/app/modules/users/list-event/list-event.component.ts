import { VmsSearchComponent } from './../../../shared/components/navigation-components/vms-search/vms-search.component';
import { VmsFiltersComponent } from './../../../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';

import { VmsTableComponent, ActionOption } from './../../../shared/components/data-components/vms-table/vms-table.component';
import { Component, OnInit } from '@angular/core';

@Component({
  selector: 'app-list-event',
  imports: [VmsTableComponent, VmsFiltersComponent, VmsSearchComponent, VmsButtonComponent],
  templateUrl: './list-event.component.html',
  styleUrls: ['./list-event.component.css']
})
export class ListEventComponent implements OnInit {
  columns: any = [];
  tableData: any = [];
  tableOptions: ActionOption[] = [
    { label: 'View', route: '/users/view/:id', binding: ['id'], icon: 'view' },
    { label: 'Edit', route: '/users/edit/:id', binding: ['id'], icon: 'edit' },
    { label: 'Delete', icon: 'trash' }
  ];
  expanded_columns: any = [];
  filterList: any = [{
    label: 'Event Type', key: 'event_type', icon: 'info_black.svg', config: { type: 'select', get: 'itemName', enableSearch: true, isMulti: true },
    data: []
  }];

  ngOnInit(): void {
    this.initializeData();
  }

  initializeData() {
    this.columns = [
      { key: 'event', label: 'Event' },
      { key: 'event_type', label: 'Event Type' },
      { key: 'data_type', label: 'Data Type' },
      { key: 'is_pii', label: 'IS PII' },
      { key: 'updated_by', descp_key: 'lastActivity', label: 'Updated By', descp_type: 'date' }
    ]
    this.expanded_columns = [
      { key: 'name', label: 'ID', type: 'img' },
      { key: 'code', label: 'Code' },
      { key: 'type', label: 'Type' },
      { key: 'is_pii', label: 'IS PII' },
    ];

    this.tableData = this.eventData.map(event => {
      return {
        id: event.id,
        event: event.name,
        event_type: event.code,
        data_type: 'Sample Text',
        is_pii: 'Sample Text',
        status: event.status ? 'Active' : 'Inactive',
        updated_by: 'System',
        lastActivity: new Date().toISOString(),
        expandedList: event.attributes.map(k => { return { ...k, status: event.status ? 'Active' : 'Inactive' } })
      };
    });
  }

  addAttribute(event: any) { // NOSONAR

  }

  optionSelected(event: any) { // NOSONAR
    
  }

  allRowsSelected(event: any) { // NOSONAR


  }

  rowSelected(event: any) { // NOSONAR
     
  }

  get eventData() {
    return [
      {
        "id": 7,
        "name": "maxo",
        "code": "min",
        "status": 1,
        "type": null,
        "product_name": "",
        "attributes": [
          {
            "id": 120,
            "name": "Default Attribute",
            "code": "default",
            "type": "String",
            "is_pii": 1
          },
          {
            "id": 119,
            "name": "Program ",
            "code": "product_program",
            "type": "Boolean",
            "is_pii": 1
          }
        ],
        "programs": [
          1,
          2
        ],
        "is_selected": false
      },
      {
        "id": 8,
        "name": "def",
        "code": "on",
        "status": 1,
        "type": null,
        "product_name": "",
        "attributes": [],
        "programs": [
          1
        ],
        "is_selected": false
      },
      {
        "id": 9,
        "name": "Gpay Transaction Done",
        "code": "TestEvent",
        "status": 1,
        "type": null,
        "product_name": "",
        "attributes": [],
        "programs": [
          1
        ],
        "is_selected": false
      },
    ]
  }
}
