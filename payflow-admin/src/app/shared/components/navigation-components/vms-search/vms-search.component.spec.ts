import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsSearchComponent } from './vms-search.component';

describe('VmsSearchComponent', () => {
  let component: VmsSearchComponent;
  let fixture: ComponentFixture<VmsSearchComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsSearchComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsSearchComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
