import { ComponentFixture, TestBed } from '@angular/core/testing';

import { IpWhitelistingComponent } from './ip-whitelisting.component';

describe('IpWhitelistingComponent', () => {
  let component: IpWhitelistingComponent;
  let fixture: ComponentFixture<IpWhitelistingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IpWhitelistingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(IpWhitelistingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
