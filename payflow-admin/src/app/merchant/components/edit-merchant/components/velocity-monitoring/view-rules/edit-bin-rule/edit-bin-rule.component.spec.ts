import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditBinRuleComponent } from './edit-bin-rule.component';

describe('EditBinRuleComponent', () => {
  let component: EditBinRuleComponent;
  let fixture: ComponentFixture<EditBinRuleComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditBinRuleComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditBinRuleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
