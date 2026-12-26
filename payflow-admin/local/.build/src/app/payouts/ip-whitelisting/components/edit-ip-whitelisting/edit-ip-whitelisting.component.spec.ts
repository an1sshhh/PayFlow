import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditIpWhitelistingComponent } from './edit-ip-whitelisting.component';

describe('EditIpWhitelistingComponent', () => {
  let component: EditIpWhitelistingComponent;
  let fixture: ComponentFixture<EditIpWhitelistingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditIpWhitelistingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditIpWhitelistingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
