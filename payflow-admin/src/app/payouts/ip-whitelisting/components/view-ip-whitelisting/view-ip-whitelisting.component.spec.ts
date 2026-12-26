import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ViewIpWhitelistingComponent } from './view-ip-whitelisting.component';

describe('ViewIpWhitelistingComponent', () => {
  let component: ViewIpWhitelistingComponent;
  let fixture: ComponentFixture<ViewIpWhitelistingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewIpWhitelistingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewIpWhitelistingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
