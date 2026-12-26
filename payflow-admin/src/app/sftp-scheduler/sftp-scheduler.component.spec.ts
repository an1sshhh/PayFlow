import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SftpSchedulerComponent } from './sftp-scheduler.component';

describe('SftpSchedulerComponent', () => {
  let component: SftpSchedulerComponent;
  let fixture: ComponentFixture<SftpSchedulerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SftpSchedulerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SftpSchedulerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
