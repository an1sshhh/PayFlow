import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsFiltersComponent } from './vms-filters.component';

describe('VmsFiltersComponent', () => {
  let component: VmsFiltersComponent;
  let fixture: ComponentFixture<VmsFiltersComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsFiltersComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsFiltersComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
