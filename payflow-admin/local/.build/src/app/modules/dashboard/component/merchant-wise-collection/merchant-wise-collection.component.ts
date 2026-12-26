import { Component, effect, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

interface CompareItem {
  _id: string;
}

@Component({
  selector: 'app-merchant-wise-collection',
  standalone: true,
  imports: [
    CommonModule
  ],
  templateUrl: './merchant-wise-collection.component.html',
  styleUrls: ['./merchant-wise-collection.component.scss']
})
export class MerchantWiseCollectionComponent { //NOSONAR
  collection = input<any[]>([]);
  merchantGraph = output<any>();
  merchant_collection: any;

  constructor() {
    effect(() => {
      const collection = this.collection();
      if (collection?.length) {
        this.merchant_collection = collection;
      }
    });
  }

  getMerchantGraph(data: any): void {
    this.merchantGraph.emit(data);
  }

}
