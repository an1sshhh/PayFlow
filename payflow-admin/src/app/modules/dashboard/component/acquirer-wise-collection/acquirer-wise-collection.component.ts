import { Component, OnInit, Input, SimpleChanges, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';

interface CompareItem {
  _id: string;
}

@Component({
  selector: 'app-acquirer-wise-collection',
  standalone: true,
  imports: [
    CommonModule
  ],
  templateUrl: './acquirer-wise-collection.component.html',
  styleUrls: ['./acquirer-wise-collection.component.scss']
})
export class AcquirerWiseCollectionComponent implements OnInit, OnChanges {
  @Input() collection: any[] = [];
  @Input() currencySymbol: any[] = [];
  currency_code: any;
  acquirer_collection: any;

  ngOnInit(): void { } // NOSONAR

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['collection'] && this.collection?.length) {
      // Handle changes if necessary
      this.acquirer_collection = changes['collection'].currentValue;
      this.currency_code = changes['currencySymbol'].currentValue;
    }
  }


  toTitleCase(str: string | null | undefined): string {
    if (!str || str === null || str === undefined) {
      return '';
    }
    return str?.replace(/\w\S*/g, (txt) => {
      return txt.charAt(0).toUpperCase() + txt.substring(1).toLowerCase();
    });
  }


}
