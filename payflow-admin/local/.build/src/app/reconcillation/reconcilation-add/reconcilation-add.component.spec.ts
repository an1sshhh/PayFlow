import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ReconcilationAddComponent } from './reconcilation-add.component';

describe('ReconcilationAddComponent', () => {
  let component: ReconcilationAddComponent;
  let fixture: ComponentFixture<ReconcilationAddComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ReconcilationAddComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ReconcilationAddComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
