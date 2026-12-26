import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ServicesMappingComponent } from './services-mapping.component';

describe('ServicesMappingComponent', () => {
  let component: ServicesMappingComponent;
  let fixture: ComponentFixture<ServicesMappingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ServicesMappingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ServicesMappingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
