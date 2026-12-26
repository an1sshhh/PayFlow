import { ComponentFixture, TestBed } from '@angular/core/testing';

import { NewsettlementComponent } from './newsettlement.component';

describe('NewsettlementComponent', () => {
  let component: NewsettlementComponent;
  let fixture: ComponentFixture<NewsettlementComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [NewsettlementComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(NewsettlementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
