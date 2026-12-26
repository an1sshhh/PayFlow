import { ComponentFixture, TestBed } from '@angular/core/testing';

import { StatusCodingMappingComponent } from './status-coding-mapping.component';

describe('StatusCodingMappingComponent', () => {
  let component: StatusCodingMappingComponent;
  let fixture: ComponentFixture<StatusCodingMappingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [StatusCodingMappingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(StatusCodingMappingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
