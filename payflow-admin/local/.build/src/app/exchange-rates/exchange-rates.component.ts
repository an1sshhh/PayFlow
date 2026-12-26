import { Component, OnInit } from "@angular/core";
import { VmsCardComponent } from "../shared/components/layout-components/vms-card/vms-card.component";
import {
  TableColumn,
  TableRow,
  VmsTableComponent,
} from "../shared/components/data-components/vms-table/vms-table.component";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";

@Component({
  selector: "app-exchange-rates",
  imports: [VmsCardComponent, VmsTableComponent, VmsPaginationComponent],
  templateUrl: "./exchange-rates.component.html",
  styleUrl: "./exchange-rates.component.scss",
})
export class ExchangeRatesComponent implements OnInit {
  title = "Exchange Rates";
  pageSize = 10;
  totalRecords = 0;
  currentPage = 1;
  exchangeratesColumns: TableColumn[] = [
    { key: "baseCurr", label: "Base Currency", width: "80px" },
    { key: "targetCurr", label: "Target Currency", width: "150px" },
    { key: "buyRate", label: "Buy Rate", width: "200px" },
    { key: "saleRate", label: "Sale Rate", width: "120px" },
  ];

  allExchangeRatesData: TableRow[] = [
    {
      id: 1,
      baseCurr: "INR",
      targetCurr: "AED",
      buyRate: "21.9",
      saleRate: "21.9",
    },
    {
      id: 2,
      baseCurr: "INR",
      targetCurr: "USD",
      buyRate: "83.7",
      saleRate: "83.2",
    },

  ];

  exchangeratesData: TableRow[] = [];

  ngOnInit() {
    this.totalRecords = this.allExchangeRatesData.length;
    this.loadPageData();
  }

  loadPageData() {
    const start = (this.currentPage - 1) * this.pageSize;
    const end = start + this.pageSize;
    this.exchangeratesData = this.allExchangeRatesData.slice(start, end);
  }

  onPageChange(event: { page: number; pageSize: number }) {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.loadPageData();
  }
}
